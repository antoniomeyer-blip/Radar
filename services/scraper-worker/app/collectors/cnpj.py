"""Enriquecimento por CNPJ (BrasilAPI, gratuita): razão social, CNAE, sócios (decisor), telefone e e-mail."""

from typing import Any

import httpx

from ..config import settings
from ..phone import normalize_br_phone

DECISOR_HINTS = ("administrador", "sócio-administrador", "socio-administrador", "presidente", "diretor", "titular")


async def lookup_cnpj(http: httpx.AsyncClient, cnpj: str) -> dict[str, Any] | None:
    r = await http.get(f"{settings().brasilapi_url}/{cnpj}")
    if r.status_code != 200:
        return None
    return r.json()


def summarize(data: dict[str, Any]) -> dict[str, Any]:
    qsa = data.get("qsa") or []
    decisor = None
    for s in qsa:
        q = (s.get("qualificacao_socio") or "").lower()
        if any(h in q for h in DECISOR_HINTS):
            decisor = s
            break
    decisor = decisor or (qsa[0] if qsa else None)
    phones = [p for p in (normalize_br_phone(data.get("ddd_telefone_1")), normalize_br_phone(data.get("ddd_telefone_2"))) if p]
    return {
        "cnpj": data.get("cnpj"),
        "razao_social": data.get("razao_social"),
        "nome_fantasia": data.get("nome_fantasia") or None,
        "situacao": data.get("descricao_situacao_cadastral"),
        "cnae": str(data.get("cnae_fiscal") or ""),
        "cnae_descricao": data.get("cnae_fiscal_descricao"),
        "porte": data.get("porte"),
        "abertura": data.get("data_inicio_atividade"),
        "municipio": data.get("municipio"),
        "uf": data.get("uf"),
        "email": (data.get("email") or "").lower() or None,
        "phones": phones,
        "decisor": {"nome": decisor.get("nome_socio"), "qualificacao": decisor.get("qualificacao_socio")} if decisor else None,
    }


def title_name(name: str | None) -> str | None:
    if not name:
        return None
    small = {"da", "de", "do", "das", "dos", "e"}
    return " ".join(w if w in small else w.capitalize() for w in name.lower().split())
