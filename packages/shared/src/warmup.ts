/**
 * Aquecimento automático: o limite diário de um chip ou caixa sobe um degrau
 * depois de alguns dias bons e recua quando o canal dá sinal de risco.
 */

/** Limite diário por estágio (0 a 10). */
export const WARMUP_LADDER = [10, 15, 20, 25, 30, 37, 45, 52, 60, 70, 80] as const;
export const WARMUP_MAX_STAGE = WARMUP_LADDER.length - 1;
export const WARMUP_DEFAULT_TARGET = 60;
/** Dias bons necessários para subir um degrau. */
export const WARMUP_GOOD_DAYS = 2;
/** Fração do limite que precisa ter saído para o dia valer como prova. */
export const WARMUP_MIN_USAGE = 0.6;

export interface WarmupState {
  stage: number;
  dailyLimit: number;
  target: number;
  goodDays: number;
}
export interface WarmupDay {
  /** Envios do dia que está fechando. */
  sent: number;
  /** O disjuntor disparou desde o último fechamento. */
  incident: boolean;
  /** Há falhas recentes ou o canal está pausado: o dia não conta. */
  failing: boolean;
}
export interface WarmupResult extends WarmupState {
  change: "up" | "down" | "hold";
}

/** Maior estágio cujo limite cabe em `limit`. */
export function stageForLimit(limit: number): number {
  let stage = 0;
  WARMUP_LADDER.forEach((v, i) => {
    if (v <= limit) stage = i;
  });
  return stage;
}

/** Próximo limite da escada, ou null se já chegou à meta. */
export function nextWarmupLimit(dailyLimit: number, target: number): number | null {
  if (dailyLimit >= target) return null;
  return Math.min(target, WARMUP_LADDER.find((v) => v > dailyLimit) ?? target);
}

export function closeWarmupDay(s: WarmupState, day: WarmupDay): WarmupResult {
  if (day.incident) {
    // O disjuntor pode já ter cortado o limite: nunca subir aqui.
    const dailyLimit = Math.min(s.dailyLimit, WARMUP_LADDER[Math.max(0, stageForLimit(s.dailyLimit) - 1)]!);
    return { ...s, dailyLimit, stage: stageForLimit(dailyLimit), goodDays: 0, change: dailyLimit < s.dailyLimit ? "down" : "hold" };
  }
  const next = nextWarmupLimit(s.dailyLimit, s.target);
  if (next === null || day.failing || s.dailyLimit === 0 || day.sent < s.dailyLimit * WARMUP_MIN_USAGE) return { ...s, change: "hold" };
  const goodDays = s.goodDays + 1;
  if (goodDays < WARMUP_GOOD_DAYS) return { ...s, goodDays, change: "hold" };
  return { ...s, dailyLimit: next, stage: stageForLimit(next), goodDays: 0, change: "up" };
}
