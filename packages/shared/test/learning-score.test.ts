import { describe, expect, it } from "vitest";
import { scoreLearning, verifySignals, type LearningItem, type LearningSignal } from "../src/index";

const now = new Date("2026-12-29T12:00:00Z");
const sig = (p: Partial<LearningSignal>): LearningSignal => ({
  kind: "course_done", theme: "personal", source: "instagram", quote: "x", fact: "x", explicit: true, date: "2026-10-01", url: null, ...p,
});

describe("scoreLearning", () => {
  it("sem Instagram nem LinkedIn lidos não pontua", () => {
    expect(scoreLearning([], ["google"], now)).toMatchObject({ score: null, band: null });
  });
  it("perfil lido sem sinal é baixo, não indefinido", () => {
    expect(scoreLearning([], ["instagram"], now)).toMatchObject({ score: 0, band: "low", confidence: "low" });
  });
  it("curso recente mais intenção declarada é alto", () => {
    const r = scoreLearning([sig({}), sig({ kind: "event_attended", source: "linkedin" }), sig({ kind: "states_intent" })], ["instagram", "linkedin"], now);
    expect(r.band).toBe("high");
    expect(r.confidence).toBe("high");
  });
  it("um curso e a vontade de fazer outro já é alto; um único curso é médio", () => {
    expect(scoreLearning([sig({}), sig({ kind: "states_intent" })], ["instagram"], now).band).toBe("high");
    expect(scoreLearning([sig({})], ["instagram"], now).band).toBe("medium");
  });
  it("antigo, implícito ou técnico pesa menos", () => {
    const base = scoreLearning([sig({})], ["instagram"], now).score!;
    for (const p of [{ date: "2019-01-01" }, { explicit: false }, { theme: "professional" as const }]) {
      expect(scoreLearning([sig(p)], ["instagram"], now).score!).toBeLessThan(base);
    }
  });
  it("mais sinais nunca passam de 100", () => {
    const r = scoreLearning(Array.from({ length: 30 }, () => sig({ kind: "states_intent" })), ["instagram"], now);
    expect(r.score!).toBeLessThanOrEqual(100);
  });
});

describe("verifySignals", () => {
  const items: LearningItem[] = [
    { ref: "instagram.post[0]", source: "instagram", text: "Concluí a formação em\nInteligência Emocional!", date: "2026-11-02T10:00:00Z", url: "https://instagram.com/p/a" },
    { ref: "linkedin.profile", source: "linkedin", text: "MBA em Gestão, 2021", date: null, url: null },
    { ref: "google.review[0]", source: "google", text: "A doutora vive se atualizando", date: null, url: null },
  ];
  const raw = { ref: "instagram.post[0]", kind: "course_done" as const, theme: "personal" as const, quote: "concluí a formação em inteligência emocional", fact: "f", explicit: true, year: null };
  it("aceita citação literal e usa a data do post", () => {
    expect(verifySignals([raw], items)[0]).toMatchObject({ source: "instagram", date: "2026-11-02" });
  });
  it("descarta citação inventada, ref inexistente e repetição", () => {
    expect(verifySignals([{ ...raw, quote: "quero fazer um curso" }, { ...raw, ref: "x" }], items)).toEqual([]);
    expect(verifySignals([raw, raw], items)).toHaveLength(1);
  });
  it("só usa o ano que está no texto e não guarda texto do Google", () => {
    expect(verifySignals([{ ...raw, ref: "linkedin.profile", quote: "MBA em Gestão", year: 2021 }], items)[0]!.date).toBe("2021-07-01");
    expect(verifySignals([{ ...raw, ref: "linkedin.profile", quote: "MBA em Gestão", year: 2025 }], items)[0]!.date).toBeNull();
    expect(verifySignals([{ ...raw, ref: "google.review[0]", quote: "vive se atualizando" }], items)[0]!.quote).toBeNull();
  });
});
