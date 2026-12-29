"""Instância isolada scraper-worker: FastAPI (saúde + endpoints internos) e o loop de jobs em background."""

import asyncio
import hmac
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel

from .audit.broken_funnel import detect
from .collectors.instagram import fetch_profile
from .collectors.website import parse_site
from .config import settings
from .db import close_pool, open_pool
from .http import check_link, client, public
from .jobs import enqueue
from .validation.email import verify_email
from .worker import Worker

logging.basicConfig(level=os.environ.get("OE_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s %(message)s")
state: dict[str, Any] = {}


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    s = settings()
    await open_pool(s.database_url, size=s.concurrency + 2)
    worker = Worker()
    state["worker"] = worker
    task = asyncio.create_task(worker.run()) if os.environ.get("OE_DISABLE_LOOP") != "1" else None
    yield
    worker.stop.set()
    if task:
        await task
    await close_pool()


app = FastAPI(title="Radar scraper-worker (outbound_engine)", lifespan=lifespan)


def auth(authorization: str = Header(default="")) -> None:
    token = settings().internal_api_token
    given = authorization.removeprefix("Bearer ").strip()
    if not token or not hmac.compare_digest(given, token):
        raise HTTPException(401, "unauthorized")


@app.get("/healthz")
def healthz() -> dict[str, Any]:
    w: Worker | None = state.get("worker")
    return {"status": "ok", "schema": "outbound_engine", "instance": settings().instance_name, "stats": w.stats if w else None}


class JobIn(BaseModel):
    workspace_id: str
    kind: Literal["collect", "validate", "audit", "profile"]
    campaign_id: str | None = None
    lead_id: str | None = None
    input: dict[str, Any] = {}


@app.post("/v1/jobs", dependencies=[Depends(auth)], status_code=202)
async def create_job(job: JobIn) -> dict[str, str]:
    return {"id": await enqueue(job.workspace_id, job.kind, lead_id=job.lead_id, campaign_id=job.campaign_id, input=job.input)}


class PreviewIn(BaseModel):
    url: str | None = None
    instagram: str | None = None


@app.post("/v1/audit/preview", dependencies=[Depends(auth)])
async def audit_preview(body: PreviewIn) -> dict[str, Any]:
    """Roda o Detector de Furo sem gravar nada (para conferir um site antes de criar campanha)."""
    async with client() as http:
        site = site_check = None
        if body.url:
            res = await check_link(http, body.url)
            if res.get("ok"):
                site = parse_site(res.get("_body") or "", res.get("final_url") or body.url)
            site_check = public(res)
        ig = await fetch_profile(http, body.instagram.lstrip("@")) if body.instagram else None
        return await detect(http, site=site, site_check=site_check, instagram=ig, wa_exists={})


class EmailIn(BaseModel):
    email: str


@app.post("/v1/validate/email", dependencies=[Depends(auth)])
async def validate_email(body: EmailIn) -> dict[str, Any]:
    return (await verify_email(body.email)).dict()
