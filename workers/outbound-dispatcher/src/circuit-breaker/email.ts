import { asService, type Db } from "@radar/db";
import { computeHealthScore, emailBreakerTripped } from "@radar/shared";
import type { Logger } from "../logger";

/**
 * E-mail: hard_bounce > 3% nos últimos 50 envios → status = 'paused_risk' e
 * redistribui os jobs pendentes para a caixa saudável do workspace.
 * Os bounces chegam por webhook (lead_events email_bounced); a view channel_health
 * calcula a taxa sobre os 50 últimos envios.
 */
export async function sweepEmailBreakers(db: Db, log: Logger): Promise<number> {
  return asService(db, async (tx) => {
    const rows = await tx<{ channel_id: string; workspace_id: string; sent_count: string; bounce_count: string; bounce_rate_last50: string | null }[]>`
      select channel_id, workspace_id, sent_count, bounce_count, bounce_rate_last50
        from outbound_engine.channel_health
       where type = 'email' and status = 'active'`;
    let tripped = 0;
    for (const r of rows) {
      const sent = Number(r.sent_count);
      const bounces = Number(r.bounce_count);
      const health = computeHealthScore({ bounceRate: sent ? bounces / sent : null });
      if (!emailBreakerTripped({ sentCount: sent, hardBounceCount: bounces })) {
        await tx`update outbound_engine.channels set health_score = ${health} where id = ${r.channel_id} and health_score <> ${health}`;
        continue;
      }
      await tx`update outbound_engine.channels set status = 'paused_risk', health_score = ${health} where id = ${r.channel_id}`;
      const [red] = await tx<{ moved: number }[]>`select outbound_engine.redistribute_email_jobs(${r.channel_id}) as moved`;
      const moved = red?.moved ?? 0;
      await tx`
        insert into outbound_engine.channel_alerts (workspace_id, channel_id, kind, details)
        values (${r.workspace_id}, ${r.channel_id}, 'email_bounce_breaker',
                ${tx.json({ sent_last50: sent, hard_bounces: bounces, bounce_rate: r.bounce_rate_last50, jobs_redistributed: moved })})`;
      log.warn({ channel: r.channel_id, bounces, sent, moved }, "circuit breaker de e-mail: caixa em paused_risk");
      tripped++;
    }
    return tripped;
  });
}
