/**
 * Regras do circuit breaker (puras). O worker busca os números no banco e aplica.
 */
export interface EmailBreakerInput {
  /** Últimos N envios (até 50). */
  sentCount: number;
  hardBounceCount: number;
}

export const EMAIL_BOUNCE_THRESHOLD = 0.03;
export const EMAIL_WINDOW = 50;
/**
 * hard_bounce > 3% nos últimos 50 envios. A janela é sempre 50 (mesmo com menos
 * envios), então na prática: 2 ou mais hard bounces entre os 50 últimos pausam a caixa.
 */
export function emailBreakerTripped({ sentCount, hardBounceCount }: EmailBreakerInput): boolean {
  if (sentCount === 0) return false;
  return hardBounceCount / EMAIL_WINDOW > EMAIL_BOUNCE_THRESHOLD;
}

export const WPP_CONSECUTIVE_FAILURES = 3;
export const WPP_PAUSE_MS = 4 * 3_600_000;

export interface WhatsappBreakerResult {
  tripped: boolean;
  newDailyLimit: number;
  pausedUntil: Date | null;
}

export function whatsappBreaker(consecutiveFailures: number, dailyLimit: number, now = new Date()): WhatsappBreakerResult {
  if (consecutiveFailures < WPP_CONSECUTIVE_FAILURES) {
    return { tripped: false, newDailyLimit: dailyLimit, pausedUntil: null };
  }
  return {
    tripped: true,
    newDailyLimit: Math.max(1, Math.floor(dailyLimit / 2)),
    pausedUntil: new Date(now.getTime() + WPP_PAUSE_MS),
  };
}

/** health_score 0–100 a partir de bounce e falhas recentes. */
export function computeHealthScore(opts: { bounceRate?: number | null; consecutiveFailures?: number; deliveryRate?: number | null }): number {
  let score = 100;
  if (opts.bounceRate != null) score -= Math.min(60, opts.bounceRate * 100 * 12);
  if (opts.consecutiveFailures) score -= Math.min(40, opts.consecutiveFailures * 12);
  if (opts.deliveryRate != null && opts.deliveryRate < 0.95) score -= Math.min(30, (0.95 - opts.deliveryRate) * 100);
  return Math.max(0, Math.min(100, Math.round(score)));
}
