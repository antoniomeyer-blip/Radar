"""Texto público das redes do lead para a nota de interesse em cursos.

- Instagram: Business Discovery (API oficial da Meta) com bio e até 50 posts; sem token, só a bio pública.
- LinkedIn: não abrimos o site (os termos proíbem coleta automática e há risco de bloqueio). Usa o texto
  colado pelo vendedor e, com chave, o resumo que o buscador Brave já publica do perfil.
- Google Meu Negócio: descrição e avaliações pela Places API (New).

Cada rede devolve {"status", "note", "items"}; item = {"ref", "source", "text", "date", "url"}.
"""

import asyncio
import html
import re
import unicodedata
from typing import Any
from urllib.parse import quote

import httpx

from ..config import settings
from .instagram import fetch_profile

GRAPH = "https://graph.facebook.com/v26.0"
BRAVE = "https://api.search.brave.com/res/v1/web/search"
MAX_POSTS = 50
MAX_TEXT = 1500
HANDLE_RE = re.compile(r"^[A-Za-z0-9_.]{1,30}$")
LINKEDIN_RE = re.compile(r"^https://(?:[a-z]{2,3}\.)?linkedin\.com/in/([^/?#\s]+)/?")
# palavras que não identificam ninguém ao conferir se o perfil é do lead
STOP = {"de", "da", "do", "das", "dos", "e", "em", "ltda", "me", "eireli", "sa", "epp", "clinica", "loja", "empresa", "servicos", "comercio"}


def _item(ref: str, source: str, text: str | None, *, date: str | None = None, url: str | None = None) -> list[dict[str, Any]]:
    clean = re.sub(r"[ \t]+", " ", html.unescape(text or "")).strip()[:MAX_TEXT]
    return [{"ref": ref, "source": source, "text": clean, "date": date, "url": url}] if clean else []


def _result(status: str, items: list[dict[str, Any]] | None = None, note: str | None = None) -> dict[str, Any]:
    return {"status": status, "items": items or [], "note": note}


def _tokens(s: str | None) -> set[str]:
    plain = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return {t for t in re.findall(r"[a-z0-9]+", plain) if len(t) > 2 and t not in STOP}


# -----------------------------------------------------------------------------
# Instagram
# -----------------------------------------------------------------------------
async def read_instagram(http: httpx.AsyncClient, handle: str | None) -> dict[str, Any]:
    if not handle:
        return _result("missing", note="lead sem Instagram")
    if not HANDLE_RE.match(handle):
        return _result("error", note="usuário do Instagram inválido")
    s = settings()
    if s.instagram_token and s.instagram_user_id:
        official = await _business_discovery(http, handle, s.instagram_user_id, s.instagram_token)
        if official["status"] == "read":
            return official
        note = official["note"]
    else:
        note = "sem token da Meta: só a bio pública"
    ig = await fetch_profile(http, handle)
    items = _item("instagram.bio", "instagram", ig.get("bio"), url=ig["url"])
    if items:
        return _result("partial", items, note)
    return _result("error", note="; ".join(n for n in (note, ig.get("error") or "perfil sem bio pública") if n))


async def _business_discovery(http: httpx.AsyncClient, handle: str, user_id: str, token: str) -> dict[str, Any]:
    fields = (f"business_discovery.username({handle})"
              f"{{username,biography,website,media.limit({MAX_POSTS}){{caption,timestamp,permalink}}}}")
    try:
        r = await http.get(f"{GRAPH}/{user_id}", params={"fields": fields},
                           headers={"Authorization": f"Bearer {token}"})
        data = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        return _result("error", note=f"API do Instagram falhou: {type(exc).__name__}")
    if r.status_code != 200:
        err = data.get("error") or {}
        if err.get("code") == 190:
            return _result("error", note="token do Instagram vencido ou inválido")
        if err.get("code") in (4, 17, 32, 613):
            return _result("error", note="limite de consultas do Instagram atingido")
        return _result("error", note="perfil pessoal, privado ou inexistente (a API só lê contas comerciais e de criador)")
    prof = data.get("business_discovery") or {}
    items = _item("instagram.bio", "instagram", prof.get("biography"), url=f"https://www.instagram.com/{handle}/")
    for i, m in enumerate((prof.get("media") or {}).get("data") or []):
        items += _item(f"instagram.post[{i}]", "instagram", m.get("caption"), date=m.get("timestamp"), url=m.get("permalink"))
    return _result("read" if items else "empty", items, None if items else "perfil sem bio nem legendas")


# -----------------------------------------------------------------------------
# LinkedIn
# -----------------------------------------------------------------------------
async def read_linkedin(http: httpx.AsyncClient, *, name: str | None, company: str | None, city: str | None,
                        url: str | None, pasted: str | None) -> dict[str, Any]:
    if pasted and pasted.strip():
        parts = [pasted[i:i + MAX_TEXT] for i in range(0, len(pasted), MAX_TEXT)]
        items = [x for i, p in enumerate(parts) for x in _item(f"linkedin.pasted[{i}]", "linkedin", p, url=url)]
        return _result("read", items, "texto colado pelo vendedor")
    if not name:
        return _result("missing", note="sem nome do decisor")
    key = settings().brave_api_key
    if not key:
        return _result("missing", note="sem chave do buscador: cole o texto do perfil")
    slug = m.group(1) if url and (m := LINKEDIN_RE.match(url)) else None
    query = f'site:linkedin.com/in "{name}" ' + (company or city or "")
    try:
        r = await http.get(BRAVE, params={"q": query.strip(), "country": "BR", "search_lang": "pt-br", "count": 10, "extra_snippets": "true"},
                           headers={"X-Subscription-Token": key, "Accept": "application/json"})
        if r.status_code != 200:
            return _result("error", note=f"buscador respondeu HTTP {r.status_code}")
        results = ((r.json().get("web") or {}).get("results")) or []
    except (httpx.HTTPError, ValueError) as exc:
        return _result("error", note=f"buscador falhou: {type(exc).__name__}")
    for res in results:
        link = str(res.get("url") or "")
        m = LINKEDIN_RE.match(link)
        if not m:
            continue
        text = " ".join([str(res.get("title") or ""), str(res.get("description") or ""), *map(str, res.get("extra_snippets") or [])])
        text = re.sub(r"</?strong>", "", text)
        if (m.group(1) == slug) if slug else same_person(text, name, company):
            return {**_result("partial", _item("linkedin.search", "linkedin", text, url=link), "resumo do perfil no buscador"), "url": link}
    return _result("missing", note="nenhum perfil confirmado como sendo do lead")


def same_person(text: str, name: str, company: str | None) -> bool:
    """Homônimo é o erro mais grave aqui: exige nome e sobrenome e uma palavra própria da empresa."""
    found, person = _tokens(text), _tokens(name)
    firm = _tokens(company) - person
    return len(person) >= 2 and len(person & found) >= 2 and _first_last(name) <= found and bool(firm & found)


def _first_last(name: str) -> set[str]:
    words = [w for w in name.split() if _tokens(w)]
    return _tokens(words[0]) | _tokens(words[-1]) if words else set()


# -----------------------------------------------------------------------------
# Google Meu Negócio
# -----------------------------------------------------------------------------
async def read_google(http: httpx.AsyncClient, place_id: str | None) -> dict[str, Any]:
    key = settings().google_maps_api_key
    if not place_id:
        return _result("missing", note="lead sem ficha do Google")
    if not key:
        return _result("missing", note="sem chave do Google Maps")
    try:
        r = await http.get(f"https://places.googleapis.com/v1/places/{quote(place_id, safe='')}",
                           params={"languageCode": "pt-BR", "regionCode": "BR"},
                           headers={"X-Goog-Api-Key": key, "X-Goog-FieldMask": "primaryTypeDisplayName,editorialSummary,reviews,googleMapsUri"})
        if r.status_code != 200:
            return _result("error", note=f"Google respondeu HTTP {r.status_code}")
        p = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        return _result("error", note=f"Google falhou: {type(exc).__name__}")
    link = p.get("googleMapsUri")
    about = " · ".join(t for t in ((p.get("primaryTypeDisplayName") or {}).get("text"), (p.get("editorialSummary") or {}).get("text")) if t)
    items = _item("google.about", "google", about, url=link)
    for i, rev in enumerate(p.get("reviews") or []):
        body = rev.get("originalText") or rev.get("text") or {}
        items += _item(f"google.review[{i}]", "google", body.get("text"), date=rev.get("publishTime"), url=link)
    return _result("read" if items else "empty", items, None if items else "ficha sem descrição nem avaliações")


async def read_all(http: httpx.AsyncClient, lead: dict[str, Any], *, linkedin_url: str | None, linkedin_text: str | None) -> dict[str, Any]:
    place = ((lead["enrichment_data"] or {}).get("google_maps") or {}).get("id")
    ig, li, gg = await asyncio.gather(
        read_instagram(http, lead["instagram_handle"]),
        read_linkedin(http, name=lead["decision_maker_name"], company=lead["trade_name"] or lead["company_name"],
                      city=lead["city"], url=linkedin_url, pasted=linkedin_text),
        read_google(http, place),
    )
    return {"instagram": ig, "linkedin": li, "google": gg}

