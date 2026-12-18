import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMime, createWhatsAppProvider, EvolutionProvider, ProviderError } from "../src";

afterEach(() => vi.unstubAllGlobals());

function mockFetch(handler: (url: string, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers as Record<string, string> });
    const r = handler(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  return calls;
}

describe("EvolutionProvider", () => {
  const p = new EvolutionProvider({ baseUrl: "https://evo.test/", apiKey: "k", instance: "chip 1" });

  it("envia presence composing com delay e texto sem '+'", async () => {
    const calls = mockFetch((url) => ({ body: url.includes("sendText") ? { key: { id: "MSG1" } } : {} }));
    await p.sendPresence("+5511987654321", "composing", 2500);
    const r = await p.sendText("+5511987654321", "Oi!");
    expect(r.providerMessageId).toBe("MSG1");
    expect(calls[0]).toMatchObject({
      url: "https://evo.test/chat/sendPresence/chip%201",
      body: { number: "5511987654321", presence: "composing", delay: 2500 },
    });
    expect(calls[0]!.headers.apikey).toBe("k");
    expect(calls[1]!.body).toMatchObject({ number: "5511987654321", text: "Oi!" });
  });

  it("checkNumberStatus mapeia exists", async () => {
    mockFetch(() => ({ body: [{ exists: true, jid: "5511987654321@s.whatsapp.net", number: "5511987654321" }, { exists: false, number: "5511999990000" }] }));
    const r = await p.checkNumberStatus(["+5511987654321", "+5511999990000"]);
    expect(r.map((x) => x.exists)).toEqual([true, false]);
  });

  it("5xx é retryable, 4xx não", async () => {
    mockFetch(() => ({ status: 503, body: {} }));
    await expect(p.sendText("+5511987654321", "x")).rejects.toMatchObject({ opts: { retryable: true, status: 503 } });
    mockFetch(() => ({ status: 400, body: {} }));
    const err = await p.sendText("+5511987654321", "x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).opts.retryable).toBe(false);
  });
});

describe("factory e MIME", () => {
  it("cria o provider certo", () => {
    expect(createWhatsAppProvider({ provider: "waha", baseUrl: "x", session: "s" }).name).toBe("waha");
  });
  it("MIME tem cabeçalhos de thread e acentos codificados", () => {
    const mime = buildMime({ from: "João <joao@radar.com>", to: "a@b.com", subject: "Diagnóstico", html: "<p>Olá</p>", inReplyTo: "<x@y>" }, "<id@radar.com>");
    expect(mime).toContain("Message-ID: <id@radar.com>");
    expect(mime).toContain("In-Reply-To: <x@y>");
    expect(mime).toMatch(/Subject: =\?UTF-8\?B\?/);
    expect(mime).toMatch(/From: =\?UTF-8\?B\?.*\?= <joao@radar.com>/);
  });
});
