"""Higienização BR: filtro anti-contador e filtro de fixos para a trilha de WhatsApp."""

from dataclasses import dataclass

from psycopg import AsyncConnection

from .phone import eligible_for_whatsapp


@dataclass
class PhoneVerdict:
    phone: str
    whatsapp_ok: bool
    reason: str | None = None
    distinct_roots: int = 0


async def observe_phone(conn: AsyncConnection, workspace_id: str, phone: str, cnpj: str | None, source: str) -> None:
    if not cnpj:
        return
    await conn.execute(
        """insert into outbound_engine.phone_observations (workspace_id, phone_e164, cnpj, source)
           values (%s, %s, %s, %s) on conflict do nothing""",
        (workspace_id, phone, cnpj, source),
    )


async def distinct_roots(conn: AsyncConnection, workspace_id: str, phone: str) -> int:
    """CNPJs distintos que usam o telefone, contando filiais do mesmo grupo (raiz de 8 dígitos) uma vez só."""
    cur = await conn.execute(
        """select count(distinct cnpj_root) as n from outbound_engine.phone_observations
            where workspace_id = %s and phone_e164 = %s""",
        (workspace_id, phone),
    )
    row = await cur.fetchone()
    return int(row["n"]) if row else 0  # type: ignore[index]


def anti_contador_blocks(roots: int, max_cnpjs: int) -> bool:
    """Descarta telefones vistos em mais de N CNPJs de raízes diferentes (contador/escritório)."""
    return roots > max_cnpjs


async def judge_phone(
    conn: AsyncConnection, workspace_id: str, phone: str, *, max_cnpjs: int, wa_business: bool = False
) -> PhoneVerdict:
    roots = await distinct_roots(conn, workspace_id, phone)
    if anti_contador_blocks(roots, max_cnpjs):
        return PhoneVerdict(phone, False, f"anti-contador: telefone em {roots} CNPJs de grupos diferentes", roots)
    if not eligible_for_whatsapp(phone, wa_business):
        return PhoneVerdict(phone, False, "fixo (1º dígito após o DDD é 2-5)", roots)
    return PhoneVerdict(phone, True, None, roots)
