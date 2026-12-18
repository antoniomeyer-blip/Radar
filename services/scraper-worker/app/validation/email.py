"""Validação pré-disparo de e-mail: MX (dnspython) + handshake SMTP (RCPT TO) com detecção de catch-all."""

import asyncio
import secrets
from dataclasses import asdict, dataclass, field
from typing import Literal

import dns.asyncresolver
import dns.exception
import dns.resolver

from ..config import settings

Status = Literal["valid", "catch_all", "invalid", "unverified"]


@dataclass
class EmailCheck:
    email: str
    status: Status
    mx: list[str] = field(default_factory=list)
    smtp_code: int | None = None
    smtp_message: str | None = None
    reason: str | None = None

    def dict(self) -> dict[str, object]:
        return asdict(self)


async def mx_hosts(domain: str) -> list[str]:
    try:
        ans = await dns.asyncresolver.resolve(domain, "MX", lifetime=5)
        hosts = sorted(((r.preference, str(r.exchange).rstrip(".")) for r in ans), key=lambda x: x[0])
        return [h for _, h in hosts if h]
    except dns.resolver.NoAnswer:
        # RFC 5321: sem MX, o A do domínio vale como MX implícito
        try:
            await dns.asyncresolver.resolve(domain, "A", lifetime=5)
            return [domain]
        except dns.exception.DNSException:
            return []
    except dns.exception.DNSException:
        return []


class _Smtp:
    def __init__(self, r: asyncio.StreamReader, w: asyncio.StreamWriter, timeout: float) -> None:
        self.r, self.w, self.timeout = r, w, timeout

    async def reply(self) -> tuple[int, str]:
        lines: list[str] = []
        while True:
            raw = await asyncio.wait_for(self.r.readline(), self.timeout)
            if not raw:
                raise ConnectionError("conexão SMTP encerrada")
            line = raw.decode("utf-8", "replace").rstrip()
            lines.append(line[4:])
            if len(line) < 4 or line[3] != "-":
                return int(line[:3]), " ".join(lines)[:200]

    async def cmd(self, text: str) -> tuple[int, str]:
        self.w.write((text + "\r\n").encode())
        await self.w.drain()
        return await self.reply()


async def smtp_probe(host: str, rcpts: list[str]) -> list[tuple[int, str]]:
    s = settings()
    r, w = await asyncio.wait_for(asyncio.open_connection(host, 25), s.smtp_timeout_s)
    smtp = _Smtp(r, w, s.smtp_timeout_s)
    try:
        code, msg = await smtp.reply()
        if code != 220:
            return [(code, msg)]
        await smtp.cmd(f"EHLO {s.smtp_helo_domain}")
        code, msg = await smtp.cmd(f"MAIL FROM:<{s.smtp_probe_from}>")
        if code >= 400:
            return [(code, msg)]
        return [await smtp.cmd(f"RCPT TO:<{x}>") for x in rcpts]
    finally:
        try:
            await smtp.cmd("QUIT")
        except Exception:
            pass
        w.close()


async def verify_email(email: str) -> EmailCheck:
    email = email.strip().lower()
    if "@" not in email:
        return EmailCheck(email, "invalid", reason="formato inválido")
    domain = email.rsplit("@", 1)[1]
    hosts = await mx_hosts(domain)
    if not hosts:
        return EmailCheck(email, "invalid", reason="domínio sem MX/A")
    fake = f"radar-{secrets.token_hex(6)}@{domain}"
    for host in hosts[:2]:
        try:
            res = await smtp_probe(host, [email, fake])
        except (TimeoutError, OSError, ConnectionError) as exc:
            last = f"{host}: {type(exc).__name__} {exc}"[:200]
            continue
        if len(res) < 2:
            code, msg = res[0]
            return EmailCheck(email, "unverified", hosts, code, msg, "servidor recusou a sessão de verificação")
        (code, msg), (fake_code, _) = res
        if 200 <= code < 300:
            status: Status = "catch_all" if 200 <= fake_code < 300 else "valid"
            return EmailCheck(email, status, hosts, code, msg)
        if code in (550, 551, 553) or (500 <= code < 600 and "user" in msg.lower()):
            return EmailCheck(email, "invalid", hosts, code, msg, "caixa inexistente")
        return EmailCheck(email, "unverified", hosts, code, msg, "resposta inconclusiva (greylist/política)")
    # porta 25 bloqueada na hospedagem é comum: MX existe, mas não deu para confirmar a caixa
    return EmailCheck(email, "unverified", hosts, reason=f"SMTP inacessível ({last})")
