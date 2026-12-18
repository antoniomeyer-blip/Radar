"""Instagram público: bio, link da bio e telefone/WhatsApp do perfil (melhor esforço, sem login)."""

import json
import re
from typing import Any

import httpx

from ..phone import normalize_br_phone

META_DESC = re.compile(r'<meta[^>]+(?:name|property)="(?:og:)?description"[^>]+content="([^"]*)"', re.I)
EXTERNAL = re.compile(r'"external_url":"([^"]+)"')
BIO = re.compile(r'"biography":"((?:[^"\\]|\\.)*)"')


async def fetch_profile(http: httpx.AsyncClient, handle: str) -> dict[str, Any]:
    url = f"https://www.instagram.com/{handle}/"
    out: dict[str, Any] = {"handle": handle, "url": url, "bio": None, "bio_link": None, "phones": [], "error": None}
    try:
        r = await http.get(url)
    except httpx.HTTPError as exc:
        out["error"] = f"{type(exc).__name__}: {exc}"[:200]
        return out
    out["http_status"] = r.status_code
    if r.status_code == 404:
        out["error"] = "perfil não existe (HTTP 404)"
        return out
    if r.status_code != 200 or "/accounts/login" in str(r.url):
        out["error"] = "Instagram exigiu login (perfil não lido)"
        return out
    html = r.text
    if m := BIO.search(html):
        out["bio"] = json.loads(f'"{m.group(1)}"')
    elif m := META_DESC.search(html):
        out["bio"] = m.group(1)
    if m := EXTERNAL.search(html):
        out["bio_link"] = json.loads(f'"{m.group(1)}"')
    text = out["bio"] or ""
    out["phones"] = sorted({n for m in re.finditer(r"\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}", text) if (n := normalize_br_phone(m.group(0)))})
    return out
