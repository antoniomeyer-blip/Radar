"""Cliente HTTP compartilhado e verificação de links com o erro exato (Detector de Furo Operacional)."""

import ssl
from datetime import UTC, datetime
from typing import Any

import httpx

from .config import settings


def client(**kw: Any) -> httpx.AsyncClient:
    s = settings()
    return httpx.AsyncClient(
        timeout=httpx.Timeout(s.http_timeout_s),
        follow_redirects=True,
        max_redirects=8,
        headers={"User-Agent": s.user_agent, "Accept-Language": "pt-BR,pt;q=0.9"},
        **kw,
    )


def describe_error(exc: BaseException) -> str:
    """Erro legível e exato para raw_evidence (sem stack)."""
    if isinstance(exc, httpx.ConnectTimeout):
        return "timeout ao conectar"
    if isinstance(exc, httpx.ReadTimeout):
        return "timeout aguardando resposta"
    if isinstance(exc, httpx.TooManyRedirects):
        return "loop de redirecionamento (mais de 8)"
    if isinstance(exc, httpx.ConnectError):
        cause = exc.__cause__ or exc.__context__
        text = str(exc) or str(cause)
        if isinstance(cause, ssl.SSLError) or "CERTIFICATE" in text.upper() or "SSL" in text.upper():
            return f"certificado SSL inválido: {text[:160]}"
        if "Name or service not known" in text or "nodename nor servname" in text or "getaddrinfo" in text:
            return "domínio não resolve (DNS)"
        if "refused" in text.lower():
            return "conexão recusada"
        return f"falha de conexão: {text[:160]}"
    return f"{type(exc).__name__}: {str(exc)[:160]}"


async def check_link(http: httpx.AsyncClient, url: str, *, method: str = "GET") -> dict[str, Any]:
    """{url, final_url, http_status, ok, error, redirects, checked_at}. ok = HTTP 200 final."""
    out: dict[str, Any] = {"url": url, "checked_at": datetime.now(UTC).isoformat()}
    try:
        r = await http.request(method, url)
        out.update(
            final_url=str(r.url),
            http_status=r.status_code,
            redirects=[str(h.url) for h in r.history],
            ok=r.status_code == 200,
            error=None if r.status_code == 200 else f"HTTP {r.status_code}",
        )
        out["_body"] = r.text[:400_000] if "text" in r.headers.get("content-type", "") or "json" in r.headers.get("content-type", "") else ""
    except httpx.HTTPError as exc:
        out.update(final_url=None, http_status=None, redirects=[], ok=False, error=describe_error(exc))
        out["_body"] = ""
    return out


def public(result: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in result.items() if not k.startswith("_")}
