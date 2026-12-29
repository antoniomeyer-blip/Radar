"""Ponta a ponta contra um Postgres com as migrations 000-006 (OE_TEST_DATABASE_URL).

Places/BrasilAPI/Instagram/callback do BFF são simulados; o site do lead é servido de verdade em
127.0.0.1 para o Playwright tirar o screenshot mobile.
"""

import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest
import respx

DB = os.environ.get("OE_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DB, reason="OE_TEST_DATABASE_URL ausente")

SITE = """<html><head><title>Sorriso Pleno</title><meta name="viewport" content="width=device-width"></head>
<body style="font-family:sans-serif"><h1>Sorriso Pleno</h1><p>Implantes e ortodontia em Campinas.</p>
<a href="https://wa.me/551933334444">Fale no WhatsApp</a>
<a href="/agendar">Agende sua avaliação</a>
<a href="https://www.instagram.com/sorrisopleno/">Instagram</a>
<footer>Sorriso Pleno Odontologia LTDA · CNPJ 11.222.333/0001-81 · contato@sorrisopleno.com.br</footer></body></html>"""


class _Site(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path == "/":
            body, code = SITE.encode(), 200
        else:
            body, code = b"<h1>404</h1>", 404
        self.send_response(code)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


@pytest.fixture
def site_url():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/"
    srv.shutdown()


@pytest.fixture
async def env(monkeypatch):
    monkeypatch.setenv("OE_DATABASE_URL", DB)
    monkeypatch.setenv("OE_GOOGLE_MAPS_API_KEY", "test-key")
    monkeypatch.setenv("OE_INTERNAL_API_TOKEN", "tok")
    monkeypatch.setenv("OE_APP_URL", "http://bff.test")
    if os.path.exists("/opt/pw-browsers/chromium-1243/chrome-linux64/chrome"):
        monkeypatch.setenv("OE_CHROMIUM_PATH", "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
    from app.config import settings
    settings.cache_clear()
    from app import db
    await db.open_pool(DB)
    async with db.service_tx() as conn:
        await conn.execute("set local role postgres")
        cur = await conn.execute(
            """insert into outbound_engine.workspaces (name, slug, created_by)
               values ('Teste scraper', 'scraper-' || gen_random_uuid(), (select id from auth.users limit 1)) returning id""")
        ws = str((await cur.fetchone())["id"])
        cur = await conn.execute(
            """insert into outbound_engine.campaigns (workspace_id, name, icp_config, trojan_enabled, status)
               values (%s, 'Dentistas', '{}'::jsonb, true, 'active') returning id""", (ws,))
        camp = str((await cur.fetchone())["id"])
        # contador: o mesmo telefone em 4 CNPJs de grupos diferentes
        for i, root in enumerate(["90000001", "90000002", "90000003", "90000004"]):
            await conn.execute(
                "insert into outbound_engine.phone_observations (workspace_id, phone_e164, cnpj, source) values (%s, '+5519977776666', %s, 'cnpj_filtered')",
                (ws, f"{root}0001{i:02d}"))
    yield ws, camp
    async with db.service_tx() as conn:
        await conn.execute("set local role postgres")
        await conn.execute("delete from outbound_engine.workspaces where id = %s", (ws,))
    await db.close_pool()


async def run_all(worker, ws):
    from app import db
    from app.http import client
    ran = []
    async with client() as http:
        while True:
            async with db.service_tx() as conn:
                cur = await conn.execute(
                    """update outbound_engine.scrape_jobs set status = 'running', attempts = attempts + 1, started_at = now()
                        where id = (select id from outbound_engine.scrape_jobs where workspace_id = %s and status = 'queued'
                                    order by created_at limit 1) returning *""", (ws,))
                job = await cur.fetchone()
            if not job:
                return ran
            for k in ("id", "workspace_id", "campaign_id", "lead_id"):
                job[k] = str(job[k]) if job[k] else None
            await worker.process(job, http)
            ran.append(job["kind"])


async def test_collect_validate_audit(env, site_url, monkeypatch):
    ws, camp = env
    from app import db, jobs
    from app.validation.email import EmailCheck
    from app.worker import Worker

    async def fake_verify(email):
        return EmailCheck(email, "valid", ["mx.sorrisopleno.com.br"], 250, "OK")
    monkeypatch.setattr(jobs, "verify_email", fake_verify)

    places = {"places": [
        {"id": "p1", "displayName": {"text": "Sorriso Pleno"}, "nationalPhoneNumber": "(19) 99888-7777",
         "websiteUri": site_url, "rating": 4.8,
         "addressComponents": [{"longText": "Campinas", "types": ["administrative_area_level_2"]},
                               {"shortText": "SP", "types": ["administrative_area_level_1"]}]},
        {"id": "p2", "displayName": {"text": "Escritório Contábil"}, "nationalPhoneNumber": "(19) 97777-6666", "rating": 4.9},
        {"id": "p3", "displayName": {"text": "Clínica Nota Baixa"}, "nationalPhoneNumber": "(19) 99111-2222", "rating": 2.0},
    ]}
    with respx.mock(assert_all_called=False) as mock:
        mock.route(host="127.0.0.1").pass_through()
        maps = mock.post("https://places.googleapis.com/v1/places:searchText").respond(200, json=places)
        mock.get("https://brasilapi.com.br/api/cnpj/v1/11222333000181").respond(200, json={
            "cnpj": "11222333000181", "razao_social": "SORRISO PLENO ODONTOLOGIA LTDA", "nome_fantasia": "SORRISO PLENO",
            "descricao_situacao_cadastral": "ATIVA", "cnae_fiscal": 8630504, "ddd_telefone_1": "1933334444",
            "qsa": [{"nome_socio": "MARINA ALVES", "qualificacao_socio": "Sócio-Administrador"}]})
        mock.get("https://www.instagram.com/sorrisopleno/").respond(
            200, text='{"biography":"Agende pelo link","external_url":"https://linktr.ee/sorrisopleno"}')
        mock.get("https://linktr.ee/sorrisopleno").respond(404)
        mock.get("https://wa.me/551933334444").respond(200, text="ok")
        scored = mock.post(url__regex=r"http://bff\.test/api/internal/leads/.+/learning-score").respond(202, json={"accepted": True})
        mock.get("https://places.googleapis.com/v1/places/p1").respond(200, json={
            "googleMapsUri": "https://maps.google.com/?cid=1", "reviews": [{"text": {"text": "A doutora vive se atualizando"}}]})
        callback = mock.post(url__regex=r"http://bff\.test/api/internal/audits/.+/analyze").respond(202, json={"accepted": True})

        await jobs.enqueue(ws, "collect", campaign_id=camp, input={
            "icp": {"search_terms": ["dentista"], "cities": ["Campinas"], "state": "SP", "min_rating": 3.5, "max_leads": 10},
            "trojan": True})
        ran = await run_all(Worker(), ws)

    assert ran == ["collect", "validate", "profile", "audit"]
    assert maps.called and callback.called and scored.called
    async with db.service_tx() as conn:
        cur = await conn.execute("select * from outbound_engine.leads where workspace_id = %s", (ws,))
        leads = await cur.fetchall()
        assert len(leads) == 1  # contador e nota baixa descartados
        lead = leads[0]
        assert lead["cnpj"] == "11222333000181" and lead["decision_maker_name"] == "Marina Alves"
        # wa.me do site é fixo (19 3333-4444): sem WhatsApp Business confirmado fica de fora; usa o celular do Maps
        assert lead["whatsapp_e164"] == "+5519998887777" and lead["phone_source"] == "google_maps"
        assert lead["email"] == "contato@sorrisopleno.com.br" and lead["email_status"] == "valid"
        assert lead["instagram_handle"] == "sorrisopleno"
        cur = await conn.execute("select * from outbound_engine.lead_learning_scores where lead_id = %s", (lead["id"],))
        learning = await cur.fetchone()
        assert learning["status"] == "collected" and learning["score"] is None
        assert learning["sources"]["instagram"]["items"][0]["text"] == "Agende pelo link"
        assert learning["sources"]["linkedin"]["status"] == "missing"
        assert learning["sources"]["google"]["items"][0]["ref"] == "google.review[0]"
        cur = await conn.execute("select * from outbound_engine.scrape_jobs where workspace_id = %s and kind = 'collect'", (ws,))
        collect = await cur.fetchone()
        assert collect["status"] == "done"
        assert collect["result"]["skipped"] == {"sem_contato_valido": 1, "nota_baixa": 1}
        cur = await conn.execute("select * from outbound_engine.trojan_audits where lead_id = %s", (lead["id"],))
        audit = await cur.fetchone()
        ev = audit["raw_evidence"]
        assert audit["audit_type"] == "broken_funnel"
        assert ev["booking_links"][0]["error"] == "HTTP 404"
        assert ev["wa_me_links"][0]["error"].startswith("número fixo")
        assert ev["instagram_bio_link"]["error"] == "HTTP 404"
        assert ev["mobile_screenshot"]["http_status"] == 200
        cur = await conn.execute(
            "select byte_size, mime_type from outbound_engine.assets where lead_id = %s and kind = 'mobile_screenshot'", (lead["id"],))
        shot = await cur.fetchone()
        assert shot["mime_type"] == "image/png" and shot["byte_size"] > 5_000
        cur = await conn.execute("select worker_id from outbound_engine.worker_heartbeats where instance = 'scraper-worker'")

        # o app pede o card depois da análise da IA: o scraper desenha e guarda o PNG
        await conn.execute(
            """update outbound_engine.trojan_audits set detected_gaps = %s where id = %s""",
            (db.jsonb([{"title": "Agendamento quebrado", "detail": "O link 'Agende' retorna HTTP 404.", "evidence_ref": "booking_links[0]", "severity": "high"}]), audit["id"]))
    await jobs.enqueue(ws, "card", lead_id=str(lead["id"]), input={"audit_id": str(audit["id"])})
    assert await run_all(Worker(), ws) == ["card"]
    async with db.service_tx() as conn:
        cur = await conn.execute("select asset_image_url from outbound_engine.trojan_audits where id = %s", (audit["id"],))
        url = (await cur.fetchone())["asset_image_url"]
        assert url.startswith("asset:")
        cur = await conn.execute("select content from outbound_engine.assets where id = %s", (url[6:],))
        png = bytes((await cur.fetchone())["content"])
        assert png[:8] == b"\x89PNG\r\n\x1a\n"
        open("/tmp/card-test.png", "wb").write(png)
    # opt-out apaga a avaliação e impede uma nova
    async with db.service_tx() as conn:
        await conn.execute("update outbound_engine.leads set opt_out = true where id = %s", (lead["id"],))
        cur = await conn.execute("select 1 from outbound_engine.lead_learning_scores where lead_id = %s", (lead["id"],))
        assert await cur.fetchone() is None
    await jobs.enqueue(ws, "profile", lead_id=str(lead["id"]))
    assert await run_all(Worker(), ws) == ["profile"]
    async with db.service_tx() as conn:
        cur = await conn.execute("select 1 from outbound_engine.lead_learning_scores where lead_id = %s", (lead["id"],))
        assert await cur.fetchone() is None

    # LGPD: descadastrado não é atualizado; apagado e captado de novo, não volta
    row = {**{k: None for k in ("cnpj", "decision_maker_name", "role", "website_url", "instagram_handle", "city", "state")},
           "company_name": "Outra razão", "trade_name": "Outra", "email": "contato@sorrisopleno.com.br", "whatsapp_e164": None, "phone_source": None}
    for _ in range(2):  # 1ª: o lead ainda existe; 2ª: foi apagado
        with pytest.raises(jobs.Skip, match="descadastrado"):
            async with db.service_tx() as conn:
                await jobs.upsert_lead(conn, ws, row, {})
        async with db.service_tx() as conn:
            await conn.execute("delete from outbound_engine.leads where workspace_id = %s", (ws,))
    async with db.service_tx() as conn:
        assert await jobs.upsert_lead(conn, ws, {**row, "email": "outro@sorrisopleno.com.br"}, {})


async def test_suppression_on_edit_and_scope(env):
    """Contato bloqueado posto num lead ativo descadastra o lead e cancela a fila; outro workspace não é afetado."""
    ws, camp = env
    from app import db
    ins = "insert into outbound_engine.leads (workspace_id, company_name, email, enrichment_data) values (%s, 'X', %s, %s) returning id"
    async with db.service_tx() as conn:
        a = (await (await conn.execute(ins, (ws, "a@x.com", db.jsonb({})))).fetchone())["id"]
        b = (await (await conn.execute(ins, (ws, "b@x.com", db.jsonb({})))).fetchone())["id"]
        t = (await (await conn.execute(ins, (ws, "t@x.com", db.jsonb({"test_lead": True})))).fetchone())["id"]
        await conn.execute("insert into outbound_engine.campaign_leads (workspace_id, campaign_id, lead_id) values (%s, %s, %s)", (ws, camp, b))
        await conn.execute("update outbound_engine.leads set opt_out = true where id in (%s, %s)", (a, t))
        await conn.execute("delete from outbound_engine.leads where id in (%s, %s)", (a, t))
        cur = await conn.execute("select count(*) as n from outbound_engine.suppressed_contacts where workspace_id = %s", (ws,))
        assert (await cur.fetchone())["n"] == 1  # lead de teste não entra na lista
        await conn.execute("update outbound_engine.leads set email = 'a@x.com' where id = %s", (b,))
        cur = await conn.execute("select l.opt_out, l.legal_basis, cl.state from outbound_engine.leads l join outbound_engine.campaign_leads cl on cl.lead_id = l.id where l.id = %s", (b,))
        r = await cur.fetchone()
        assert r["opt_out"] and r["state"] == "opted_out" and r["legal_basis"] == "legitimate_interest"
        cur = await conn.execute("select outbound_engine.contact_hash(%s, 'a@x.com') <> outbound_engine.contact_hash(gen_random_uuid(), 'a@x.com') as ok", (ws,))
        assert (await cur.fetchone())["ok"]
