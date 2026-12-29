"""Loop da instância scraper-worker: claim_scrape_job (SKIP LOCKED), retries com backoff e heartbeat."""

import asyncio
import logging
import socket
from typing import Any

from .audit.screenshot import Screenshotter
from .collectors.google_maps import MapsNotConfigured
from .config import settings
from .db import jsonb, service_tx
from .http import client
from .jobs import handle_audit, handle_card, handle_collect, handle_profile, handle_validate

log = logging.getLogger("scraper.worker")
MAX_ATTEMPTS = 3


class Worker:
    def __init__(self) -> None:
        self.shots = Screenshotter()
        self.stop = asyncio.Event()
        self.stats: dict[str, Any] = {"done": 0, "failed": 0, "running": 0}

    async def run(self) -> None:
        s = settings()
        async with client() as http:
            loops = [asyncio.create_task(self._loop(i, http)) for i in range(s.concurrency)]
            loops.append(asyncio.create_task(self._housekeeping()))
            await self.stop.wait()
            for t in loops:
                t.cancel()
            await asyncio.gather(*loops, return_exceptions=True)
        await self.shots.close()

    async def _loop(self, n: int, http: Any) -> None:
        wid = f"{settings().worker_id}#{n}"
        while not self.stop.is_set():
            try:
                job = await claim(wid)
            except Exception:
                log.exception("falha ao buscar job")
                job = None
            if job is None:
                try:
                    await asyncio.wait_for(self.stop.wait(), settings().poll_interval_s)
                except TimeoutError:
                    pass
                continue
            await self.process(job, http)

    async def process(self, job: dict[str, Any], http: Any) -> None:
        self.stats["running"] += 1
        try:
            if job["kind"] == "collect":
                result = await handle_collect(job, http)
            elif job["kind"] == "validate":
                result = await handle_validate(job, http)
            elif job["kind"] == "card":
                result = await handle_card(job, self.shots)
            elif job["kind"] == "profile":
                result = await handle_profile(job, http)
            else:
                result = await handle_audit(job, http, self.shots)
            await finish(job["id"], "done", result=result)
            self.stats["done"] += 1
        except MapsNotConfigured as exc:  # erro de configuração: não adianta tentar de novo
            await finish(job["id"], "failed", error=str(exc))
            self.stats["failed"] += 1
        except Exception as exc:
            log.exception("job %s (%s) falhou", job["id"], job["kind"])
            retry = job["attempts"] < MAX_ATTEMPTS
            await finish(job["id"], "queued" if retry else "failed", error=f"{type(exc).__name__}: {exc}"[:500],
                         backoff_min=2 ** job["attempts"] if retry else None)
            self.stats["failed"] += 0 if retry else 1
        finally:
            self.stats["running"] -= 1

    async def _housekeeping(self) -> None:
        while not self.stop.is_set():
            try:
                async with service_tx() as conn:
                    # job "running" há mais de 20 min = instância morreu no meio: devolve à fila
                    await conn.execute(
                        """update outbound_engine.scrape_jobs set status = 'queued', locked_by = null
                            where status = 'running' and started_at < now() - interval '20 minutes'""")
                    await conn.execute(
                        """insert into outbound_engine.worker_heartbeats (worker_id, instance, meta, last_seen)
                           values (%s, 'scraper-worker', %s, now())
                           on conflict (worker_id) do update set meta = excluded.meta, last_seen = now()""",
                        (settings().worker_id, jsonb({**self.stats, "host": socket.gethostname()})),
                    )
            except Exception:
                log.exception("heartbeat falhou")
            try:
                await asyncio.wait_for(self.stop.wait(), 60)
            except TimeoutError:
                pass


async def claim(worker_id: str) -> dict[str, Any] | None:
    async with service_tx() as conn:
        cur = await conn.execute("select * from outbound_engine.claim_scrape_job(%s)", (worker_id,))
        row = await cur.fetchone()
    if row:
        for k in ("id", "workspace_id", "campaign_id", "lead_id"):
            row[k] = str(row[k]) if row[k] is not None else None
    return row


async def finish(job_id: str, status: str, *, result: dict[str, Any] | None = None, error: str | None = None,
                 backoff_min: int | None = None) -> None:
    async with service_tx() as conn:
        await conn.execute(
            """update outbound_engine.scrape_jobs set status = %s::outbound_engine.scrape_job_status,
                 result = coalesce(%s, result), error = %s, locked_by = null,
                 finished_at = case when %s in ('done', 'failed') then now() else finished_at end,
                 run_after = case when %s::int is null then run_after else now() + make_interval(mins => %s::int) end
               where id = %s""",
            (status, jsonb(result) if result is not None else None, error, status, backoff_min, backoff_min, job_id),
        )
