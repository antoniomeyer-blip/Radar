import base64
import json
import os
import subprocess
from pathlib import Path

import httpx
import pytest
import respx

from app.audit.broken_funnel import check_wa_link, detect
from app.collectors.website import parse_site, valid_cnpj
from app.crypto import decrypt_json, encrypt_json, load_key
from app.filters import anti_contador_blocks
from app.phone import eligible_for_whatsapp, is_br_landline, normalize_br_phone, phone_from_wa_link

ROOT = Path(__file__).resolve().parents[3]


def test_normalize_br_phone():
    assert normalize_br_phone("(19) 99888-7777") == "+5519998887777"
    assert normalize_br_phone("+55 11 3333-4444") == "+551133334444"
    assert normalize_br_phone("011 98765-4321") == "+5511987654321"
    assert normalize_br_phone("19 8888-7777") == "+5519988887777"  # celular antigo sem o 9
    assert normalize_br_phone("(20) 99999-9999") is None  # DDD inexistente
    assert normalize_br_phone("123") is None


@pytest.mark.parametrize("phone,landline", [("+551933334444", True), ("+551922223333", True), ("+551955556666", True),
                                             ("+551944445555", True), ("+5519998887777", False), ("+551966667777", False)])
def test_landline_filter(phone, landline):
    assert is_br_landline(phone) is landline
    assert eligible_for_whatsapp(phone) is (not landline)
    assert eligible_for_whatsapp(phone, whatsapp_business_verified=True)


def test_anti_contador():
    assert not anti_contador_blocks(3, 3)
    assert anti_contador_blocks(4, 3)


def test_cnpj_dv():
    assert valid_cnpj("11.222.333/0001-81")
    assert not valid_cnpj("11.222.333/0001-82")
    assert not valid_cnpj("00000000000000")


def test_parse_site():
    html = """
    <a href="https://wa.me/5519333344444?text=oi">Fale no WhatsApp</a>
    <a href="https://www.instagram.com/sorrisopleno/">insta</a>
    <a href="https://www.instagram.com/p/abc/">post</a>
    <a href="/agendamento">Agende sua consulta</a>
    <a href="/sobre">Sobre</a>
    <a href="mailto:Contato@Sorriso.com.br">email</a>
    <iframe src="https://calendly.com/sorriso/avaliacao"></iframe>
    <footer>CNPJ 11.222.333/0001-81 · (19) 99888-7777</footer>"""
    f = parse_site(html, "https://sorriso.com.br/")
    assert f.wa_links == ["https://wa.me/5519333344444?text=oi"]
    assert f.instagram_handles == ["sorrisopleno"]
    assert [b.href for b in f.booking_links] == ["https://sorriso.com.br/agendamento", "https://calendly.com/sorriso/avaliacao"]
    assert f.emails == ["contato@sorriso.com.br"]
    assert f.cnpjs == ["11222333000181"]
    assert "+5519998887777" in f.phones
    assert phone_from_wa_link(f.wa_links[0]) is None  # 5519 3333 44444 tem dígitos demais
    assert phone_from_wa_link("https://api.whatsapp.com/send?phone=551933334444") == "+551933334444"


def test_crypto_roundtrip_and_ts_compat():
    key_b64 = base64.b64encode(os.urandom(32)).decode()
    key = load_key(key_b64)
    blob = encrypt_json({"a": 1}, key, os.urandom(12))
    assert decrypt_json(blob, key) == {"a": 1}
    # blob gerado pelo packages/shared (Node): o worker Python precisa ler as mesmas credenciais
    script = (
        "const c=require('node:crypto');const k=Buffer.from(process.argv[1],'base64');const iv=c.randomBytes(12);"
        "const x=c.createCipheriv('aes-256-gcm',k,iv);const ct=Buffer.concat([x.update(JSON.stringify({instance:'abc'}),'utf8'),x.final()]);"
        "process.stdout.write(Buffer.concat([Buffer.from([1]),iv,x.getAuthTag(),ct]).toString('base64'))"
    )
    out = subprocess.run(["node", "-e", script, key_b64], capture_output=True, text=True, check=True).stdout
    assert decrypt_json(base64.b64decode(out), key) == {"instance": "abc"}


@respx.mock
async def test_broken_funnel_records_exact_errors():
    respx.get("https://wa.me/551933334444").respond(200, text="<html>ok</html>", headers={"content-type": "text/html"})
    respx.get("https://wa.me/5519998887777").respond(200, text="ok", headers={"content-type": "text/html"})
    respx.get("https://sorriso.com.br/agendamento").respond(404, text="not found")
    respx.get("https://calendly.com/sorriso/avaliacao").respond(
        200, text="<h1>This page isn't available</h1>", headers={"content-type": "text/html"})
    respx.get("https://linktr.ee/sorriso").mock(side_effect=httpx.ConnectTimeout("t"))
    site = parse_site(
        '<a href="https://wa.me/551933334444">wpp</a><a href="https://wa.me/5519998887777">wpp2</a>'
        '<a href="/agendamento">Agendar</a><iframe src="https://calendly.com/sorriso/avaliacao"></iframe>',
        "https://sorriso.com.br/")
    async with httpx.AsyncClient() as http:
        ev = await detect(http, site=site, site_check={"url": "https://sorriso.com.br/", "ok": True, "http_status": 200},
                          instagram={"handle": "sorriso", "bio_link": "https://linktr.ee/sorriso"},
                          wa_exists={"+5519998887777": False})
        assert ev["wa_me_links"][0]["error"] == "número fixo (1º dígito após o DDD é 2-5)"
        assert ev["wa_me_links"][1]["error"] == "número não tem WhatsApp (checkNumberStatus)"
        assert ev["booking_links"][0]["error"] == "HTTP 404" and ev["booking_links"][0]["http_status"] == 404
        assert "expirou" in ev["booking_links"][1]["error"]
        assert ev["instagram_bio_link"]["error"] == "timeout ao conectar"
        refs = [f["ref"] for f in ev["findings"]]
        assert refs == ["wa_me_links[0]", "wa_me_links[1]", "booking_links[0]", "booking_links[1]", "instagram_bio_link"]
        ok = await check_wa_link(http, "https://wa.me/5519998887777", {"+5519998887777": True})
        assert ok["ok"] and ok["error"] is None
        assert "_body" not in ok
