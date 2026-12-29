import { describe, expect, it } from "vitest";
import { closeWarmupDay, nextWarmupLimit, stageForLimit, type WarmupState } from "../src";

const ok = (sent: number) => ({ sent, incident: false, failing: false });
const novo: WarmupState = { stage: 1, dailyLimit: 15, target: 60, goodDays: 0 };

describe("aquecimento automático", () => {
  it("sobe um degrau a cada 2 dias bons e para na meta", () => {
    let s = novo;
    const limits: number[] = [];
    for (let d = 0; d < 20; d++) {
      const { change: _c, ...n } = closeWarmupDay(s, ok(s.dailyLimit));
      s = n;
      limits.push(s.dailyLimit);
    }
    expect(limits.slice(0, 4)).toEqual([15, 20, 20, 25]);
    expect(limits.indexOf(60)).toBe(13);
    expect(s).toMatchObject({ dailyLimit: 60, stage: 8 });
  });
  it("dia fraco ou com falha não conta nem zera o progresso", () => {
    expect(closeWarmupDay({ ...novo, goodDays: 1 }, ok(3))).toMatchObject({ dailyLimit: 15, goodDays: 1, change: "hold" });
    expect(closeWarmupDay({ ...novo, goodDays: 1 }, { sent: 15, incident: false, failing: true })).toMatchObject({ dailyLimit: 15, change: "hold" });
  });
  it("recua com incidente, sem desfazer o corte do disjuntor", () => {
    expect(closeWarmupDay({ stage: 8, dailyLimit: 60, target: 60, goodDays: 1 }, { sent: 60, incident: true, failing: false }))
      .toMatchObject({ dailyLimit: 52, stage: 7, goodDays: 0, change: "down" });
    expect(closeWarmupDay({ stage: 1, dailyLimit: 7, target: 60, goodDays: 0 }, { sent: 7, incident: true, failing: false }))
      .toMatchObject({ dailyLimit: 7, change: "hold" });
  });
  it("respeita metas fora da escada", () => {
    expect(nextWarmupLimit(52, 55)).toBe(55);
    expect(nextWarmupLimit(80, 120)).toBe(120);
    expect(nextWarmupLimit(60, 60)).toBeNull();
    expect(stageForLimit(40)).toBe(5);
  });
});
