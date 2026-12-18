"""Telefones BR: normalização E.164 e filtro de fixos (espelha packages/shared/src/phone.ts)."""

import re

DDDS = {
    11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38,
    41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69,
    71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
}


def digits_only(value: str | None) -> str:
    return re.sub(r"\D", "", value or "")


def normalize_br_phone(raw: str | None) -> str | None:
    """Devolve +55DDXXXXXXXX(X) ou None. Aceita 0xx, +55, 55, com/sem 9º dígito."""
    d = digits_only(raw)
    if not d:
        return None
    if d.startswith("0") and len(d) in (11, 12, 13):  # 0 + operadora? (0xx DD ...) ou 0DD
        d = d.lstrip("0")
        if len(d) in (12, 13) and not d.startswith("55"):
            d = d[2:]  # código de operadora (ex.: 015 11 ...)
    if d.startswith("55") and len(d) in (12, 13):
        d = d[2:]
    if len(d) not in (10, 11):
        return None
    ddd = int(d[:2])
    if ddd not in DDDS:
        return None
    local = d[2:]
    if len(local) == 9 and local[0] != "9":
        return None
    if len(local) == 8 and local[0] in "6789":
        local = "9" + local  # celular antigo sem o 9º dígito
    return f"+55{d[:2]}{local}"


def is_br_landline(e164: str) -> bool:
    """Fixo = primeiro dígito após o DDD em 2, 3, 4 ou 5."""
    d = digits_only(e164)
    if d.startswith("55"):
        d = d[2:]
    return len(d) >= 3 and d[2] in "2345"


def eligible_for_whatsapp(e164: str, whatsapp_business_verified: bool = False) -> bool:
    return not is_br_landline(e164) or whatsapp_business_verified


def phone_from_wa_link(url: str) -> str | None:
    m = re.search(r"(?:wa\.me/|phone=)(\+?\d{10,15})", url)
    return normalize_br_phone(m.group(1)) if m else None
