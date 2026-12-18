"""Detector de Furo Operacional: testa wa.me, link da bio e agendamento e registra o erro exato."""

import asyncio
import re
from typing import Any

import httpx

from ..collectors.website import SiteFacts
from ..http import check_link, public
from ..phone import is_br_landline, phone_from_wa_link

WA_INVALID_HINTS = re.compile(
    r"(phone number shared via url is invalid|número de telefone compartilhado.*inválido|link inválido|invalid link)", re.I
)
EXPIRED_HINTS = re.compile(
    r"(page not found|página não encontrada|this page isn.t available|link expirado|expired|"
    r"esta página não está disponível|não existe mais|evento não encontrado|no longer available)",
    re.I,
)


def _soft_404(result: dict[str, Any]) -> str | None:
    """Páginas que respondem 200 mas dizem que o link morreu (Calendly, Linktree, Doctoralia...)."""
    body = result.get("_body") or ""
    if result.get("http_status") == 200 and EXPIRED_HINTS.search(body[:60_000]):
        return "HTTP 200 mas a página diz que o link não existe/expirou"
    return None


async def check_wa_link(http: httpx.AsyncClient, url: str, wa_exists: dict[str, bool | None]) -> dict[str, Any]:
    res = await check_link(http, url)
    phone = phone_from_wa_link(url)
    res["phone_e164"] = phone
    problems: list[str] = []
    if not phone:
        problems.append("wa.me sem número válido")
    else:
        if is_br_landline(phone):
            problems.append("número fixo (1º dígito após o DDD é 2-5)")
        exists = wa_exists.get(phone)
        res["whatsapp_check"] = exists
        if exists is False:
            problems.append("número não tem WhatsApp (checkNumberStatus)")
    if res.get("ok") and WA_INVALID_HINTS.search(res.get("_body") or ""):
        problems.append("WhatsApp informa link inválido")
    if not res.get("ok") and res.get("error"):
        problems.append(res["error"])
    res["ok"] = not problems
    res["error"] = "; ".join(problems) or None
    return public(res)


async def check_generic(http: httpx.AsyncClient, url: str, label: str | None = None) -> dict[str, Any]:
    res = await check_link(http, url)
    if soft := _soft_404(res):
        res["ok"], res["error"] = False, soft
    if label:
        res["label"] = label
    return public(res)


async def detect(
    http: httpx.AsyncClient,
    *,
    site: SiteFacts | None,
    site_check: dict[str, Any] | None,
    instagram: dict[str, Any] | None,
    wa_exists: dict[str, bool | None],
) -> dict[str, Any]:
    """raw_evidence do lead: cada chave é referenciável pela IA (evidence_ref)."""
    evidence: dict[str, Any] = {"website": site_check}
    tasks: dict[str, Any] = {}
    if site:
        for i, url in enumerate(site.wa_links[:3]):
            tasks[f"wa_me_links[{i}]"] = check_wa_link(http, url, wa_exists)
        for i, b in enumerate(site.booking_links[:3]):
            tasks[f"booking_links[{i}]"] = check_generic(http, b.href, b.text)
    if instagram and instagram.get("bio_link"):
        link = instagram["bio_link"]
        tasks["instagram.bio_link"] = check_wa_link(http, link, wa_exists) if "wa.me" in link or "whatsapp" in link else check_generic(http, link)
    results = await asyncio.gather(*tasks.values())
    wa: list[Any] = []
    booking: list[Any] = []
    for key, value in zip(tasks.keys(), results, strict=True):
        if key.startswith("wa_me_links"):
            wa.append(value)
        elif key.startswith("booking_links"):
            booking.append(value)
        else:
            evidence["instagram_bio_link"] = value
    evidence["wa_me_links"] = wa
    evidence["booking_links"] = booking
    if site:
        evidence["site_signals"] = {
            "has_whatsapp_button": bool(site.wa_links),
            "has_booking_link": bool(site.booking_links),
            "has_booking_form": site.has_booking_form,
            "forms": site.forms,
            "instagram_handles": site.instagram_handles,
        }
    if instagram:
        evidence["instagram"] = {k: instagram.get(k) for k in ("handle", "url", "bio", "bio_link", "error", "http_status")}
    evidence["findings"] = summarize_findings(evidence)
    return evidence


def summarize_findings(ev: dict[str, Any]) -> list[dict[str, str]]:
    """Fatos objetivos (não são as 'dores' finais: a IA escolhe as 2 mais caras)."""
    out: list[dict[str, str]] = []
    w = ev.get("website") or {}
    if w and not w.get("ok"):
        out.append({"ref": "website", "fact": f"site fora do ar: {w.get('error')}"})
    for i, x in enumerate(ev.get("wa_me_links") or []):
        if not x.get("ok"):
            out.append({"ref": f"wa_me_links[{i}]", "fact": f"botão de WhatsApp com problema: {x.get('error')}"})
    for i, x in enumerate(ev.get("booking_links") or []):
        if not x.get("ok"):
            out.append({"ref": f"booking_links[{i}]", "fact": f"link de agendamento quebrado: {x.get('error')}"})
    b = ev.get("instagram_bio_link")
    if b and not b.get("ok"):
        out.append({"ref": "instagram_bio_link", "fact": f"link da bio do Instagram quebrado: {b.get('error')}"})
    sig = ev.get("site_signals") or {}
    if w.get("ok") and sig and not sig.get("has_whatsapp_button"):
        out.append({"ref": "site_signals.has_whatsapp_button", "fact": "site sem botão de WhatsApp"})
    if w.get("ok") and sig and not (sig.get("has_booking_link") or sig.get("has_booking_form")):
        out.append({"ref": "site_signals.has_booking_link", "fact": "site sem agendamento online"})
    return out
