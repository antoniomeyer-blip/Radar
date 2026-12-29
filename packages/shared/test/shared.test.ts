import { describe, expect, it } from "vitest";
import {
  CadenceRules,
  composingMs,
  decryptJson,
  emailBreakerTripped,
  encryptJson,
  instrumentEmailHtml,
  isBrLandline,
  isWithinBusinessHours,
  leadJitterMs,
  nextSendSlot,
  normalizeBrPhone,
  renderTemplate,
  signToken,
  splitIntoBubbles,
  transition,
  verifyToken,
  whatsappBreaker,
  zonedParts,
} from "../src";

describe("humanize", () => {
  it("composing = min(6000, max(1500, len*40))", () => {
    expect(composingMs("oi")).toBe(1500);
    expect(composingMs("x".repeat(100))).toBe(4000);
    expect(composingMs("x".repeat(1000))).toBe(6000);
  });
  it("jitter fica entre 45s e 180s", () => {
    expect(leadJitterMs(45_000, 180_000, () => 0)).toBe(45_000);
    expect(leadJitterMs(45_000, 180_000, () => 0.999999)).toBe(180_000);
    for (let i = 0; i < 200; i++) {
      const v = leadJitterMs();
      expect(v).toBeGreaterThanOrEqual(45_000);
      expect(v).toBeLessThanOrEqual(180_000);
    }
  });
  it("quebra texto em balões e renderiza placeholders", () => {
    expect(splitIntoBubbles("Oi Ana.\n\nTudo bem?")).toEqual(["Oi Ana.", "Tudo bem?"]);
    expect(renderTemplate("Oi {{first_name}} , da {{company}}!", { first_name: "Ana", company: "ACME" })).toBe(
      "Oi Ana, da ACME!",
    );
  });
});

describe("business hours (America/Sao_Paulo, seg-sex 08:30-18:00)", () => {
  const bh = undefined; // usa o padrão
  it("dentro do expediente envia agora", () => {
    const now = new Date("2026-12-16T15:00:00Z"); // qua 12:00 BRT
    expect(isWithinBusinessHours(now, bh)).toBe(true);
    expect(nextSendSlot(now, bh)).toEqual(now);
  });
  it("sexta à noite reagenda para segunda entre 08:30 e 09:30", () => {
    const now = new Date("2026-12-18T23:00:00Z"); // sex 20:00 BRT
    for (const r of [0, 0.5, 0.9999]) {
      const slot = nextSendSlot(now, bh, { rand: () => r });
      const p = zonedParts(slot, "America/Sao_Paulo");
      expect(p.weekday).toBe("mon");
      const m = p.hour * 60 + p.minute;
      expect(m).toBeGreaterThanOrEqual(8 * 60 + 30);
      expect(m).toBeLessThan(9 * 60 + 30);
    }
  });
  it("madrugada de dia útil reagenda para o mesmo dia", () => {
    const now = new Date("2026-12-16T09:00:00Z"); // qua 06:00 BRT
    const p = zonedParts(nextSendSlot(now, bh, { rand: () => 0 }), "America/Sao_Paulo");
    expect([p.weekday, p.hour, p.minute]).toEqual(["wed", 8, 30]);
  });
  it("feriado pula o dia", () => {
    const now = new Date("2026-12-24T23:00:00Z"); // qui 20:00; sex 25 é feriado
    const slot = nextSendSlot(now, { tz: "America/Sao_Paulo", days: { mon: [["08:30", "18:00"]], fri: [["08:30", "18:00"]] }, holidays: ["2026-12-25"] }, { rand: () => 0 });
    expect(zonedParts(slot, "America/Sao_Paulo").weekday).toBe("mon");
  });
});

describe("telefones BR", () => {
  it("normaliza e detecta fixos", () => {
    expect(normalizeBrPhone("(11) 98765-4321")).toBe("+5511987654321");
    expect(normalizeBrPhone("+55 21 3456-7890")).toBe("+552134567890");
    expect(normalizeBrPhone("123")).toBeNull();
    expect(isBrLandline("+552134567890")).toBe(true);
    expect(isBrLandline("+5511987654321")).toBe(false);
  });
});

describe("crypto e tokens", () => {
  it("cifra e decifra credenciais", () => {
    const key = Buffer.alloc(32, 7);
    const blob = encryptJson({ token: "abc" }, key);
    expect(decryptJson(blob, key)).toEqual({ token: "abc" });
    expect(() => decryptJson(blob, Buffer.alloc(32, 8))).toThrow();
  });
  it("tokens assinados rejeitam adulteração", () => {
    const t = signToken({ m: "x" }, "s3cret");
    expect(verifyToken(t, "s3cret")).toEqual({ m: "x" });
    expect(verifyToken(t, "outro")).toBeNull();
    expect(verifyToken(t.replace(/^./, "A"), "s3cret")).toBeNull();
  });
  it("instrumenta links e pixel", () => {
    const html = instrumentEmailHtml('<body><a href="https://site.com/a?x=1&amp;y=2">x</a></body>', {
      baseUrl: "https://app.test",
      secret: "s",
      messageId: "m1",
    });
    expect(html).toContain("https://app.test/api/t/c/");
    expect(html).toContain("https://app.test/api/t/o/");
    const token = /\/api\/t\/c\/([^"]+)"/.exec(html)![1]!;
    expect(verifyToken(token, "s")).toEqual({ m: "m1", u: "https://site.com/a?x=1&y=2" });
  });
});

describe("circuit breaker", () => {
  it("e-mail: >3% de 50 pausa", () => {
    expect(emailBreakerTripped({ sentCount: 50, hardBounceCount: 1 })).toBe(false);
    expect(emailBreakerTripped({ sentCount: 50, hardBounceCount: 2 })).toBe(true);
    expect(emailBreakerTripped({ sentCount: 0, hardBounceCount: 0 })).toBe(false);
  });
  it("whatsapp: 3 falhas seguidas cortam o limite e pausam 4h", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(whatsappBreaker(2, 40, now).tripped).toBe(false);
    const r = whatsappBreaker(3, 40, now);
    expect(r).toEqual({ tripped: true, newDailyLimit: 20, pausedUntil: new Date("2026-01-01T04:00:00Z") });
  });
});

describe("cadência líquida", () => {
  const rules = CadenceRules.parse({
    steps: [
      { channel: "whatsapp", delay_h: 0, bubbles: ["oi"] },
      { channel: "email", delay_h: 48, email_subject: "s", email_body: "b" },
    ],
  });
  const now = new Date("2026-01-01T12:00:00Z");
  it("aprovação agenda o passo 0", () => {
    const r = transition({ state: "pending_approval", currentStep: 0, nextActionAt: null }, { type: "approved" }, rules, now);
    expect(r.state).toBe("scheduled");
    expect(r.actions).toEqual([{ type: "enqueue_step", stepIndex: 0 }]);
  });
  it("gancho Troia espera permissão e a permissão dispara a entrega", () => {
    const a = transition({ state: "scheduled", currentStep: 0, nextActionAt: null }, { type: "step_sent", stepIndex: 0, trojanHook: true }, rules, now);
    expect(a.state).toBe("awaiting_permission");
    expect(a.nextActionAt).toEqual(new Date("2026-01-03T12:00:00Z"));
    const b = transition({ state: "awaiting_permission", currentStep: 0, nextActionAt: a.nextActionAt! }, { type: "inbound", intent: "positive_permission" }, rules, now);
    expect(b.state).toBe("replied_ai");
    expect(b.actions).toEqual([{ type: "deliver_trojan" }]);
  });
  it("opt-out encerra; 2 aberturas antecipam", () => {
    const o = transition({ state: "waiting_event", currentStep: 0, nextActionAt: null }, { type: "inbound", intent: "opt_out" }, rules, now);
    expect(o.state).toBe("opted_out");
    const later = new Date("2026-01-05T00:00:00Z");
    const one = transition({ state: "waiting_event", currentStep: 0, nextActionAt: later }, { type: "engagement", kind: "email_opened", openCount: 1 }, rules, now);
    expect(one.nextActionAt).toBeUndefined();
    const two = transition({ state: "waiting_event", currentStep: 0, nextActionAt: later }, { type: "engagement", kind: "email_opened", openCount: 2 }, rules, now);
    expect(two.nextActionAt).toEqual(now);
  });
});
