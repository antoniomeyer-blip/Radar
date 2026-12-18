"""checkNumberStatus pelo chip do próprio workspace (Evolution/WAHA). A API oficial não expõe isso."""

from typing import Any

import httpx

from ..config import settings
from ..crypto import decrypt_json, load_key
from ..db import service_tx
from ..phone import digits_only


async def workspace_checker_creds(workspace_id: str) -> dict[str, Any] | None:
    s = settings()
    if not s.credentials_key:
        return None
    async with service_tx() as conn:
        cur = await conn.execute(
            """select provider, credentials_encrypted from outbound_engine.channels
                where workspace_id = %s and type = 'whatsapp_unofficial' and status = 'active'
                  and provider in ('evolution', 'waha') and credentials_encrypted is not null
                order by health_score desc, sent_today asc limit 1""",
            (workspace_id,),
        )
        row = await cur.fetchone()
    if not row:
        return None
    creds = decrypt_json(bytes(row["credentials_encrypted"]), load_key(s.credentials_key))
    return {"provider": row["provider"], **creds}


async def check_numbers(http: httpx.AsyncClient, creds: dict[str, Any] | None, numbers: list[str]) -> dict[str, bool | None]:
    """{e164: True/False}; None = não foi possível checar (sem chip conectado ou erro)."""
    out: dict[str, bool | None] = dict.fromkeys(numbers)
    if not creds or not numbers:
        return out
    base = str(creds.get("baseUrl", "")).rstrip("/")
    try:
        if creds["provider"] == "evolution":
            r = await http.post(
                f"{base}/chat/whatsappNumbers/{creds['instance']}",
                json={"numbers": [digits_only(n) for n in numbers]},
                headers={"apikey": creds["apiKey"]},
            )
            r.raise_for_status()
            for item in r.json():
                num = digits_only(item.get("number"))
                for n in numbers:
                    if digits_only(n) == num or (item.get("jid") or "").startswith(digits_only(n)):
                        out[n] = bool(item.get("exists"))
        elif creds["provider"] == "waha":
            headers = {"x-api-key": creds["apiKey"]} if creds.get("apiKey") else {}
            for n in numbers:
                r = await http.get(
                    f"{base}/api/contacts/check-exists",
                    params={"phone": digits_only(n), "session": creds["session"]},
                    headers=headers,
                )
                r.raise_for_status()
                out[n] = bool(r.json().get("numberExists"))
    except (httpx.HTTPError, KeyError, ValueError):
        pass
    return out
