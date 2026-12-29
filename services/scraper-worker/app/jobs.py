"""Pipeline do scraper-worker: collect → validate → audit → (BFF analisa com IA) → /approvals."""

import hashlib
import logging
from typing import Any
from urllib.parse import urlparse

import httpx
from psycopg import AsyncConnection
from psycopg.errors import UniqueViolation

from .audit.broken_funnel import detect
from .audit.card import card_html
from .audit.screenshot import Screenshotter
from .collectors import cnpj as cnpj_mod
from .collectors.google_maps import city_of, search_places
from .collectors.instagram import fetch_profile
from .collectors.learning import read_all
from .collectors.website import SiteFacts, parse_site, valid_cnpj
from .config import settings
from .db import jsonb, service_tx
from .filters import judge_phone, observe_phone
from .http import check_link, public
from .phone import is_br_landline, normalize_br_phone, phone_from_wa_link
from .validation.email import verify_email
from .validation.whatsapp import check_numbers, workspace_checker_creds

log = logging.getLogger("scraper.jobs")

GENERIC_EMAIL_PREFIXES = ("noreply", "no-reply", "naoresponda", "privacy", "lgpd", "dpo", "abuse", "postmaster")


class Skip(Exception):
    """Lead descartado por regra de negócio (não é erro)."""


# -----------------------------------------------------------------------------
# collect
# -----------------------------------------------------------------------------
async def handle_collect(job: dict[str, Any], http: httpx.AsyncClient) -> dict[str, Any]:
    inp = job["input"] or {}
    icp = inp.get("icp") or {}
    want_audit = bool(inp.get("trojan") or inp.get("gap_detector"))
    want_learning = bool(icp.get("learning_score", True))
    max_leads = int(icp.get("max_leads") or 100)
    stats: dict[str, Any] = {"places": 0, "leads": 0, "skipped": {}, "errors": 0}
    seen: set[str] = set()
    for city in icp.get("cities") or []:
        for term in icp.get("search_terms") or []:
            query = f"{term} em {city}" + (f" {icp['state']}" if icp.get("state") else "")
            async for place in search_places(http, query, max_results=min(60, max_leads * 2)):
                if stats["leads"] >= max_leads:
                    return stats
                if place.get("id") in seen:
                    continue
                seen.add(place["id"])
                stats["places"] += 1
                try:
                    lead_id = await ingest_place(job, place, icp, http)
                except Skip as s:
                    key = str(s).split(":")[0]
                    stats["skipped"][key] = stats["skipped"].get(key, 0) + 1
                    continue
                except Exception:  # um lugar ruim não derruba a captação
                    log.exception("falha ao ingerir %s", place.get("id"))
                    stats["errors"] += 1
                    continue
                stats["leads"] += 1
                await enqueue(job["workspace_id"], "validate", lead_id=lead_id, campaign_id=job["campaign_id"],
                              input={"audit": want_audit, "learning": want_learning})
    return stats


def _good_email(e: str | None) -> bool:
    return bool(e) and not e.split("@")[0].startswith(GENERIC_EMAIL_PREFIXES)  # type: ignore[union-attr]


async def ingest_place(job: dict[str, Any], place: dict[str, Any], icp: dict[str, Any], http: httpx.AsyncClient) -> str:
    s = settings()
    ws = job["workspace_id"]
    rating = place.get("rating")
    if icp.get("min_rating") and rating is not None and rating < float(icp["min_rating"]):
        raise Skip("nota_baixa")
    website = place.get("websiteUri")
    if icp.get("require_website") and not website:
        raise Skip("sem_site")

    site: SiteFacts | None = None
    if website:
        res = await check_link(http, website)
        if res.get("ok"):
            site = parse_site(res.get("_body") or "", res.get("final_url") or website)

    # CNPJ: o primeiro válido do rodapé do site
    company = (place.get("displayName") or {}).get("text") or "Sem nome"
    cnpj = next((c for c in (site.cnpjs if site else []) if valid_cnpj(c)), None)
    cnpj_info: dict[str, Any] | None = None
    if cnpj:
        raw = await cnpj_mod.lookup_cnpj(http, cnpj)
        cnpj_info = cnpj_mod.summarize(raw) if raw else None
        if cnpj_info and cnpj_info.get("situacao") and cnpj_info["situacao"].upper() != "ATIVA":
            raise Skip("cnpj_inativo")
        cnaes = [c.replace("-", "").replace("/", "").replace(".", "") for c in icp.get("cnaes") or []]
        if cnaes and cnpj_info and not any(cnpj_info.get("cnae", "").startswith(c) for c in cnaes):
            raise Skip("cnae_fora_do_icp")

    ig_handle = (site.instagram_handles[0] if site and site.instagram_handles else None)
    ig: dict[str, Any] | None = None
    if ig_handle and icp.get("instagram_lookup", True):
        ig = await fetch_profile(http, ig_handle)

    # Telefones candidatos, na ordem de preferência para a trilha de WhatsApp
    candidates: list[tuple[str, str, bool]] = []  # (e164, phone_source, veio de wa.me)
    for url in site.wa_links if site else []:
        if p := phone_from_wa_link(url):
            candidates.append((p, "website", True))
    if p := normalize_br_phone(place.get("internationalPhoneNumber") or place.get("nationalPhoneNumber")):
        candidates.append((p, "google_maps", False))
    for p in (ig or {}).get("phones") or []:
        candidates.append((p, "instagram_bio", False))
    for p in (site.phones if site else []):
        candidates.append((p, "website", False))
    for p in (cnpj_info or {}).get("phones") or []:
        candidates.append((p, "cnpj_filtered", False))

    city, state = city_of(place)
    emails = [e for e in ([*(site.emails if site else []), (cnpj_info or {}).get("email")]) if _good_email(e)]
    decisor = (cnpj_info or {}).get("decisor") or {}

    async with service_tx() as conn:
        rejected: list[dict[str, Any]] = []
        chosen: tuple[str, str, bool] | None = None
        for phone, source, from_wa in candidates:
            await observe_phone(conn, ws, phone, cnpj, source)
        for phone, source, from_wa in candidates:
            v = await judge_phone(conn, ws, phone, max_cnpjs=s.anti_contador_max_cnpjs)
            if v.whatsapp_ok:
                chosen = (phone, source, from_wa)
                break
            # fixo divulgado como WhatsApp (wa.me) pode ser WhatsApp Business: a validação decide
            if from_wa and is_br_landline(phone) and "anti-contador" not in (v.reason or ""):
                chosen = chosen or (phone, source, True)
            rejected.append({"phone": phone, "source": source, "reason": v.reason})
        if not chosen and not emails:
            raise Skip("sem_contato_valido")

        enrichment = {
            "google_maps": {k: place.get(k) for k in ("id", "rating", "userRatingCount", "googleMapsUri", "formattedAddress", "primaryType")},
            "cnpj": cnpj_info,
            "site": {"url": site.url, "wa_links": site.wa_links, "booking_links": [b.href for b in site.booking_links],
                     "instagram_handles": site.instagram_handles} if site else None,
            "instagram": {k: (ig or {}).get(k) for k in ("handle", "bio", "bio_link", "error")} if ig else None,
            "phones_rejected": rejected,
            "needs_business_check": bool(chosen and is_br_landline(chosen[0])),
        }
        row = {
            "cnpj": cnpj,
            "company_name": (cnpj_info or {}).get("razao_social") or company,
            "trade_name": company,
            "decision_maker_name": cnpj_mod.title_name(decisor.get("nome")),
            "role": decisor.get("qualificacao"),
            "email": emails[0] if emails else None,
            "whatsapp_e164": chosen[0] if chosen else None,
            "phone_source": chosen[1] if chosen else None,
            "website_url": site.url if site else website,
            "instagram_handle": ig_handle,
            "city": city or (cnpj_info or {}).get("municipio"),
            "state": state or (cnpj_info or {}).get("uf"),
        }
        return await upsert_lead(conn, ws, row, enrichment)


async def upsert_lead(conn: AsyncConnection, ws: str, row: dict[str, Any], enrichment: dict[str, Any]) -> str:
    cur = await conn.execute(
        """select id, opt_out from outbound_engine.leads where workspace_id = %s and (
             (%s::text is not null and whatsapp_e164 = %s) or (%s::text is not null and email = %s) or
             (%s::text is not null and cnpj = %s)) order by created_at limit 1""",
        (ws, row["whatsapp_e164"], row["whatsapp_e164"], row["email"], row["email"], row["cnpj"], row["cnpj"]),
    )
    found = await cur.fetchone()
    if found:
        if found["opt_out"]:  # LGPD: quem pediu para sair não tem os dados atualizados
            raise Skip("descadastrado")
        lead_id = str(found["id"])
        # só preenche o que estava vazio: nunca sobrescreve opt-out nem dados editados à mão
        await conn.execute(
            """update outbound_engine.leads set
                 cnpj = coalesce(cnpj, %(cnpj)s), decision_maker_name = coalesce(decision_maker_name, %(decision_maker_name)s),
                 role = coalesce(role, %(role)s), website_url = coalesce(website_url, %(website_url)s),
                 instagram_handle = coalesce(instagram_handle, %(instagram_handle)s),
                 city = coalesce(city, %(city)s), state = coalesce(state, %(state)s),
                 enrichment_data = enrichment_data || %(enrichment)s
               where id = %(id)s""",
            {**row, "enrichment": jsonb(enrichment), "id": lead_id},
        )
        return lead_id
    async with conn.transaction():  # savepoint: corrida com outra instância
        try:
            cur = await conn.execute(
                """insert into outbound_engine.leads (workspace_id, cnpj, company_name, trade_name, decision_maker_name, role,
                     email, whatsapp_e164, phone_source, website_url, instagram_handle, city, state, enrichment_data)
                   values (%(ws)s, %(cnpj)s, %(company_name)s, %(trade_name)s, %(decision_maker_name)s, %(role)s, %(email)s,
                     %(whatsapp_e164)s, %(phone_source)s, %(website_url)s, %(instagram_handle)s, %(city)s, %(state)s, %(enrichment)s)
                   returning id""",
                {**row, "ws": ws, "enrichment": jsonb(enrichment)},
            )
        except UniqueViolation:
            raise Skip("duplicado") from None
        new = await cur.fetchone()
        # o banco marca opt_out quando o e-mail ou telefone está na lista de descadastro: desfaz o cadastro
        cur = await conn.execute("select opt_out from outbound_engine.leads where id = %s", (new["id"],))  # type: ignore[index]
        if (await cur.fetchone())["opt_out"]:  # type: ignore[index]
            raise Skip("descadastrado")
    return str(new["id"])  # type: ignore[index]


# -----------------------------------------------------------------------------
# validate (pré-disparo: MX + SMTP e checkNumberStatus)
# -----------------------------------------------------------------------------
async def handle_validate(job: dict[str, Any], http: httpx.AsyncClient) -> dict[str, Any]:
    lead = await load_lead(job["lead_id"])
    if lead is None or lead["opt_out"]:
        return {"skipped": "lead inexistente ou opt-out"}
    result: dict[str, Any] = {}
    email_status = lead["email_status"]
    if lead["email"]:
        check = await verify_email(lead["email"])
        email_status = check.status
        result["email"] = check.dict()
    wa_valid = lead["whatsapp_valid"]
    wa = lead["whatsapp_e164"]
    if wa:
        creds = await workspace_checker_creds(job["workspace_id"])
        wa_valid = (await check_numbers(http, creds, [wa]))[wa]
        result["whatsapp"] = {"number": wa, "exists": wa_valid, "checked_with": creds["provider"] if creds else None}
    needs_business = bool((lead["enrichment_data"] or {}).get("needs_business_check"))
    drop_wa = wa is not None and (wa_valid is False or (needs_business and wa_valid is not True))
    async with service_tx() as conn:
        await conn.execute(
            """update outbound_engine.leads set email_status = %s, whatsapp_valid = %s,
                 whatsapp_checked_at = case when %s::boolean is null then whatsapp_checked_at else now() end,
                 whatsapp_e164 = case when %s then null else whatsapp_e164 end,
                 phone_source = case when %s then null else phone_source end,
                 enrichment_data = enrichment_data || %s
               where id = %s""",
            (email_status, None if drop_wa else wa_valid, wa_valid, drop_wa, drop_wa,
             jsonb({"validation": result}), lead["id"]),
        )
    reachable = (wa and not drop_wa) or (lead["email"] and email_status in ("valid", "catch_all", "unverified"))
    if not reachable:
        result["discarded"] = "sem canal entregável"
        return result
    if (job["input"] or {}).get("learning"):
        await enqueue(job["workspace_id"], "profile", lead_id=lead["id"], campaign_id=job["campaign_id"])
    if job["campaign_id"]:
        if (job["input"] or {}).get("audit"):
            await enqueue(job["workspace_id"], "audit", lead_id=lead["id"], campaign_id=job["campaign_id"])
            result["next"] = "audit"
        else:
            await to_approval(job["workspace_id"], job["campaign_id"], lead["id"])
            result["next"] = "pending_approval"
    return result


# -----------------------------------------------------------------------------
# audit (Detector de Furo Operacional + screenshot mobile)
# -----------------------------------------------------------------------------
async def handle_audit(job: dict[str, Any], http: httpx.AsyncClient, shots: Screenshotter) -> dict[str, Any]:
    lead = await load_lead(job["lead_id"])
    if lead is None or lead["opt_out"]:
        return {"skipped": "lead inexistente ou opt-out"}
    site: SiteFacts | None = None
    site_check: dict[str, Any] | None = None
    url = (job["input"] or {}).get("url") or lead["website_url"]
    if url:
        site_check = await check_link(http, url)
        if site_check.get("ok"):
            site = parse_site(site_check.get("_body") or "", site_check.get("final_url") or url)
        site_check = public(site_check)
    handle = lead["instagram_handle"] or (site.instagram_handles[0] if site and site.instagram_handles else None)
    ig = await fetch_profile(http, handle) if handle else None

    numbers = sorted({p for u in ([*(site.wa_links if site else []), (ig or {}).get("bio_link") or ""]) if (p := phone_from_wa_link(u))})
    creds = await workspace_checker_creds(job["workspace_id"]) if numbers else None
    wa_exists = await check_numbers(http, creds, numbers)
    evidence = await detect(http, site=site, site_check=site_check, instagram=ig, wa_exists=wa_exists)

    shot_target = (site_check or {}).get("final_url") or url or (ig or {}).get("url")
    png, shot_meta = (await shots.capture(shot_target)) if shot_target else (None, {"error": "sem site nem Instagram"})
    evidence["mobile_screenshot"] = shot_meta

    findings = evidence["findings"]
    funnel = any(f["ref"].startswith(("wa_me", "booking", "instagram_bio")) for f in findings)
    audit_type = "broken_funnel" if funnel else ("website_conversion" if site else "local_presence")
    if any(f["ref"].startswith("booking") or f["ref"] == "site_signals.has_booking_link" for f in findings) and not funnel:
        audit_type = "booking_gap"

    async with service_tx() as conn:
        asset_id = None
        if png:
            cur = await conn.execute(
                """insert into outbound_engine.assets (workspace_id, lead_id, bucket, kind, mime_type, byte_size, sha256, content)
                   values (%s, %s, 'outbound-audit-raw', 'mobile_screenshot', 'image/png', %s, %s, %s) returning id""",
                (job["workspace_id"], lead["id"], len(png), hashlib.sha256(png).hexdigest(), png),
            )
            asset_id = str((await cur.fetchone())["id"])  # type: ignore[index]
        cur = await conn.execute(
            """insert into outbound_engine.trojan_audits (workspace_id, lead_id, campaign_id, audit_type, raw_evidence, screenshot_path)
               values (%s, %s, %s, %s, %s, %s) returning id""",
            (job["workspace_id"], lead["id"], job["campaign_id"], audit_type, jsonb(evidence),
             f"outbound-audit-raw/{asset_id}" if asset_id else None),
        )
        audit_id = str((await cur.fetchone())["id"])  # type: ignore[index]
        if handle and not lead["instagram_handle"]:
            await conn.execute("update outbound_engine.leads set instagram_handle = %s where id = %s", (handle, lead["id"]))

    callback = await request_analysis(http, f"audits/{audit_id}/analyze")
    return {"audit_id": audit_id, "audit_type": audit_type, "findings": len(findings), "screenshot": bool(png), "analysis": callback}


async def request_analysis(http: httpx.AsyncClient, path: str) -> dict[str, Any]:
    """Avisa o BFF (Next.js) para rodar a IA (trojan-analyzer ou nota de cursos)."""
    s = settings()
    if not s.internal_api_token:
        return {"status": "not_sent", "reason": "OE_INTERNAL_API_TOKEN ausente"}
    try:
        r = await http.post(
            f"{s.app_url.rstrip('/')}/api/internal/{path}",
            headers={"Authorization": f"Bearer {s.internal_api_token}"},
        )
        return {"status": r.status_code}
    except httpx.HTTPError as exc:
        return {"status": "error", "reason": f"{type(exc).__name__}: {exc}"[:200]}


# -----------------------------------------------------------------------------
# profile (Instagram + LinkedIn + Google → o app calcula a nota de interesse em cursos)
# -----------------------------------------------------------------------------
async def handle_profile(job: dict[str, Any], http: httpx.AsyncClient) -> dict[str, Any]:
    lead = await load_lead(job["lead_id"])
    if lead is None or lead["opt_out"]:
        return {"skipped": "lead inexistente ou opt-out"}
    async with service_tx() as conn:
        cur = await conn.execute(
            "select linkedin_url, linkedin_text from outbound_engine.lead_learning_scores where lead_id = %s", (lead["id"],))
        given = await cur.fetchone() or {}
    sources = await read_all(http, lead, linkedin_url=given.get("linkedin_url"), linkedin_text=given.get("linkedin_text"))
    async with service_tx() as conn:
        # o opt-out pode ter chegado durante a leitura: só grava se o lead continua ativo
        cur = await conn.execute(
            """insert into outbound_engine.lead_learning_scores (lead_id, workspace_id, status, sources, collected_at)
               select id, workspace_id, 'collected', %s, now() from outbound_engine.leads where id = %s and not opt_out for update
               on conflict (lead_id) do update set status = 'collected', sources = excluded.sources, collected_at = now(), error = null
               returning lead_id""", (jsonb(sources), lead["id"]))
        if not await cur.fetchone():
            return {"skipped": "opt-out durante a leitura"}
    callback = await request_analysis(http, f"leads/{lead['id']}/learning-score")
    return {"sources": {k: {"status": v["status"], "items": len(v["items"]), "note": v["note"]} for k, v in sources.items()},
            "analysis": callback}


# -----------------------------------------------------------------------------
# card (PNG 1080x1350 do Cavalo de Troia, pedido pelo app depois da análise da IA)
# -----------------------------------------------------------------------------
async def handle_card(job: dict[str, Any], shots: Screenshotter) -> dict[str, Any]:
    audit_id = (job["input"] or {}).get("audit_id")
    async with service_tx() as conn:
        cur = await conn.execute(
            """select a.id, a.workspace_id, a.lead_id, a.detected_gaps, a.created_at,
                      coalesce(l.trade_name, l.company_name) as company, l.city
                 from outbound_engine.trojan_audits a join outbound_engine.leads l on l.id = a.lead_id
                where a.id = %s""", (audit_id,))
        audit = await cur.fetchone()
        if not audit:
            return {"skipped": "auditoria não encontrada"}
        cur = await conn.execute(
            """select content from outbound_engine.assets where workspace_id = %s and lead_id = %s
                 and kind = 'mobile_screenshot' order by created_at desc limit 1""", (audit["workspace_id"], audit["lead_id"]))
        shot = await cur.fetchone()
    gaps = audit["detected_gaps"] or []
    if not gaps:
        return {"skipped": "auditoria sem gargalos"}
    png = await shots.render_html(card_html(
        company=audit["company"], city=audit["city"], gaps=gaps,
        screenshot_png=bytes(shot["content"]) if shot else None, checked_at=audit["created_at"]))
    async with service_tx() as conn:
        cur = await conn.execute(
            """insert into outbound_engine.assets (workspace_id, lead_id, bucket, kind, mime_type, byte_size, sha256, content)
               values (%s, %s, 'outbound-audit-assets', 'trojan_card', 'image/png', %s, %s, %s) returning id""",
            (audit["workspace_id"], audit["lead_id"], len(png), hashlib.sha256(png).hexdigest(), png))
        asset_id = str((await cur.fetchone())["id"])  # type: ignore[index]
        await conn.execute("update outbound_engine.trojan_audits set asset_image_url = %s where id = %s",
                           (f"asset:{asset_id}", audit["id"]))
    return {"asset_id": asset_id, "bytes": len(png)}


# -----------------------------------------------------------------------------
# helpers
# -----------------------------------------------------------------------------
async def load_lead(lead_id: str | None) -> dict[str, Any] | None:
    if not lead_id:
        return None
    async with service_tx() as conn:
        cur = await conn.execute("select * from outbound_engine.leads where id = %s", (lead_id,))
        return await cur.fetchone()


async def enqueue(workspace_id: str, kind: str, *, lead_id: str | None = None, campaign_id: str | None = None,
                  input: dict[str, Any] | None = None) -> str:
    async with service_tx() as conn:
        cur = await conn.execute(
            """insert into outbound_engine.scrape_jobs (workspace_id, campaign_id, lead_id, kind, input)
               values (%s, %s, %s, %s, %s) returning id""",
            (workspace_id, campaign_id, lead_id, kind, jsonb(input or {})),
        )
        return str((await cur.fetchone())["id"])  # type: ignore[index]


async def to_approval(workspace_id: str, campaign_id: str, lead_id: str) -> None:
    async with service_tx() as conn:
        await conn.execute(
            """insert into outbound_engine.campaign_leads (workspace_id, campaign_id, lead_id, state)
               values (%s, %s, %s, 'pending_approval') on conflict (campaign_id, lead_id) do nothing""",
            (workspace_id, campaign_id, lead_id),
        )


def host_of(url: str | None) -> str:
    return urlparse(url or "").netloc.removeprefix("www.")
