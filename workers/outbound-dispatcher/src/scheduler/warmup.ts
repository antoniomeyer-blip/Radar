import type { Tx } from "@radar/db";
import { closeWarmupDay } from "@radar/shared";
import type { Logger } from "../logger";

/**
 * Fecha o dia dos canais com aquecimento automático. Roda na mesma transação do
 * reset diário, antes de zerar sent_today, e no máximo uma vez por dia por canal.
 */
export async function closeWarmupDays(tx: Tx, log: Logger, now = new Date()): Promise<number> {
  const rows = await tx<{ id: string; warmup_stage: number; daily_limit: number; warmup_target: number; warmup_good_days: number; sent_today: number; failing: boolean; incident: boolean }[]>`
    select c.id, c.warmup_stage, c.daily_limit, c.warmup_target, c.warmup_good_days, c.sent_today,
           (c.consecutive_failures > 0 or c.status <> 'active') as failing,
           exists (
              select 1 from outbound_engine.channel_alerts a
               where a.channel_id = c.id and a.created_at > c.warmup_checked_at
                 and a.kind in ('wpp_failure_breaker', 'email_bounce_breaker')) as incident
      from outbound_engine.channels c
     where c.warmup_auto and c.status <> 'disconnected'
       and (c.warmup_checked_at at time zone 'America/Sao_Paulo')::date < (${now}::timestamptz at time zone 'America/Sao_Paulo')::date
       for update of c`;
  let changed = 0;
  for (const c of rows) {
    const r = closeWarmupDay(
      { stage: c.warmup_stage, dailyLimit: c.daily_limit, target: c.warmup_target, goodDays: c.warmup_good_days },
      { sent: c.sent_today, incident: c.incident, failing: c.failing },
    );
    await tx`
      update outbound_engine.channels
         set warmup_stage = ${r.stage}, daily_limit = ${r.dailyLimit}, warmup_good_days = ${r.goodDays}, warmup_checked_at = ${now}
       where id = ${c.id}`;
    if (r.change !== "hold") {
      changed++;
      log.info({ channel: c.id, from: c.daily_limit, to: r.dailyLimit }, r.change === "up" ? "aquecimento: limite subiu" : "aquecimento: limite recuou");
    }
  }
  return changed;
}
