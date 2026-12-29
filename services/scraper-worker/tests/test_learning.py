import httpx
import pytest
import respx

from app.collectors import learning
from app.config import settings


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("OE_DATABASE_URL", "postgres://x")
    monkeypatch.setenv("OE_INSTAGRAM_TOKEN", "tok")
    monkeypatch.setenv("OE_INSTAGRAM_USER_ID", "178")
    monkeypatch.setenv("OE_BRAVE_API_KEY", "brave")
    monkeypatch.setenv("OE_GOOGLE_MAPS_API_KEY", "maps")
    settings.cache_clear()
    yield
    settings.cache_clear()


async def test_instagram_official_reads_bio_and_posts():
    async with httpx.AsyncClient() as http:
        with respx.mock as mock:
            route = mock.get("https://graph.facebook.com/v26.0/178").respond(200, json={"business_discovery": {
                "username": "marina", "biography": "Dentista e eterna aprendiz",
                "media": {"data": [{"caption": "Mais um curso conclu&iacute;do!", "timestamp": "2026-11-02T10:00:00+0000", "permalink": "https://www.instagram.com/p/a/"},
                                   {"timestamp": "2026-11-01T10:00:00+0000"}]}}})
            r = await learning.read_instagram(http, "marina")
    req = route.calls[0].request
    assert "tok" not in str(req.url) and req.headers["authorization"] == "Bearer tok"
    assert "business_discovery.username(marina)" in req.url.params["fields"]
    assert r["status"] == "read" and [i["ref"] for i in r["items"]] == ["instagram.bio", "instagram.post[0]"]
    assert r["items"][1]["text"] == "Mais um curso concluído!" and r["items"][1]["date"].startswith("2026-11-02")


async def test_instagram_falls_back_to_public_bio_and_explains():
    async with httpx.AsyncClient() as http:
        with respx.mock as mock:
            mock.get("https://graph.facebook.com/v26.0/178").respond(400, json={"error": {"code": 190}})
            mock.get("https://www.instagram.com/marina/").respond(200, text='{"biography":"Amo estudar"}')
            r = await learning.read_instagram(http, "marina")
            bad = await learning.read_instagram(http, "x){id}")
    assert r["status"] == "partial" and "vencido" in r["note"] and r["items"][0]["text"] == "Amo estudar"
    assert bad["status"] == "error"


async def test_linkedin_rejects_homonym_and_accepts_match():
    def res(slug, desc):
        return {"url": f"https://br.linkedin.com/in/{slug}", "title": "Marina Alves | LinkedIn", "description": desc}
    kw = {"name": "Marina Souza Alves", "company": "Sorriso Pleno", "city": "Campinas", "pasted": None}
    async with httpx.AsyncClient() as http:
        with respx.mock as mock:
            api = mock.get("https://api.search.brave.com/res/v1/web/search")
            api.respond(200, json={"web": {"results": [res("outra", "Advogada em Recife")]}})
            assert (await learning.read_linkedin(http, url=None, **kw))["status"] == "missing"
            api.respond(200, json={"web": {"results": [res("outra", "Advogada"), res("marina", "Dentista na <strong>Sorriso</strong> Pleno. MBA 2024")]}})
            ok = await learning.read_linkedin(http, url=None, **kw)
            fixed = await learning.read_linkedin(http, url="https://www.linkedin.com/in/outra/", **kw)
    assert ok["url"].endswith("/marina") and "Sorriso Pleno" in ok["items"][0]["text"]
    assert fixed["url"].endswith("/outra")


async def test_linkedin_pasted_text_needs_no_request():
    async with httpx.AsyncClient() as http:
        with respx.mock:
            r = await learning.read_linkedin(http, name=None, company=None, city=None, url=None, pasted="a" * 3200)
    assert r["status"] == "read" and len(r["items"]) == 3


async def test_google_reads_reviews():
    async with httpx.AsyncClient() as http:
        with respx.mock as mock:
            mock.get("https://places.googleapis.com/v1/places/p1").respond(200, json={
                "editorialSummary": {"text": "Clínica"}, "googleMapsUri": "https://maps.google.com/?cid=1",
                "reviews": [{"text": {"text": "Sempre se atualizando"}, "publishTime": "2026-10-01T00:00:00Z"}]})
            r = await learning.read_google(http, "p1")
    assert [i["ref"] for i in r["items"]] == ["google.about", "google.review[0]"]
