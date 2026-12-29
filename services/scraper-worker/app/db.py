"""Acesso ao schema outbound_engine. Toda transação roda como service_role (políticas RLS explícitas)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

_pool: AsyncConnectionPool | None = None


def _conninfo(url: str) -> str:
    local = "localhost" in url or "127.0.0.1" in url or "host=/" in url
    if not local and "sslmode" not in url:
        url += ("&" if "?" in url else "?") + "sslmode=require"
    return url


async def open_pool(url: str, size: int = 4) -> AsyncConnectionPool:
    global _pool
    if _pool is None:
        # prepare_threshold=None: compatível com o pooler do Neon (PgBouncer em modo transaction)
        _pool = AsyncConnectionPool(
            _conninfo(url), min_size=1, max_size=size, open=False,
            kwargs={"row_factory": dict_row, "prepare_threshold": None, "autocommit": False},
        )
        await _pool.open()
    return _pool


async def close_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


@asynccontextmanager
async def service_tx() -> AsyncIterator[AsyncConnection[dict[str, Any]]]:
    if _pool is None:
        raise RuntimeError("pool não inicializado")
    async with _pool.connection() as conn:
        async with conn.transaction():
            await conn.execute("set local role service_role")
            await conn.execute("set local search_path = outbound_engine, public")
            yield conn  # type: ignore[misc]


def jsonb(value: Any) -> Jsonb:
    return Jsonb(value)
