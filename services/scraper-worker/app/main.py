from fastapi import FastAPI

app = FastAPI(title="Radar scraper-worker (outbound_engine)")


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok", "schema": "outbound_engine"}
