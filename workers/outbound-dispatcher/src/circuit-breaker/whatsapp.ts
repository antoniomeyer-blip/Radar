import { asService, type Db } from "@radar/db";
import { whatsappBreaker } from "@radar/shared";
import type { Logger } from "../logger";

/**
 * WhatsApp: 3 envios consecutivos com falha → daily_limit / 2 e pausa de 4 h.
 * Chamado logo após cada falha e também pela manutenção (falhas assíncronas via webhook).
 */
export async function tripWhatsappBreakerIfNeeded(db: Db, channelId: string, log: Logger, now = new Date()): Promise<boolean> {
  return asService(db, async (tx) => {
    const [c] = await tx<{ id: string; workspace_id: string; daily_limit: number; consecutive_failures: number; paused_until: Date | null }[]>`
      select id, workspace_id, daily_limit, consecutive_failures, paused_until
        from outbound_engine.channels where id = ${channelId} for update`;
    if (!c) return false;
    const r = whatsappBreaker(c.consecutive_failures, c.daily_limit, now);
    if (!r.tripped) return false;
    await tx`
      update outbound_engine.channels
         set daily_limit = ${r.newDailyLimit}, paused_until = ${r.pausedUntil}, consecutive_failures = 0,
             health_score = greatest(health_score - 25, 0)
       where id = ${c.id}`;
    await tx`
      insert into outbound_engine.channel_alerts (workspace_id, channel_id, kind, details)
      values (${c.workspace_id}, ${c.id}, 'wpp_failure_breaker',
              ${tx.json({ consecutive_failures: c.consecutive_failures, daily_limit_before: c.daily_limit, daily_limit_after: r.newDailyLimit, paused_until: r.pausedUntil!.toISOString() })})`;
    log.warn({ channel: c.id, paused_until: r.pausedUntil, daily_limit: r.newDailyLimit }, "circuit breaker WhatsApp disparado");
    return true;
  });
}

/** Canais com falhas acumuladas por webhook (ack de erro) que ainda não tiveram o breaker aplicado. */
export async function sweepWhatsappBreakers(db: Db, log: Logger): Promise<number> {
  const rows = await asService(db, (tx) => tx<{ id: string }[]>`
    select id from outbound_engine.channels
     where type <> 'email' and consecutive_failures >= 3`);
  let n = 0;
  for (const r of rows) if (await tripWhatsappBreakerIfNeeded(db, r.id, log)) n++;
  return n;
}
