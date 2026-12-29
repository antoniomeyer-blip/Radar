import { asService, type Db } from "@radar/db";
import { zonedParts } from "@radar/shared";
import type { Logger } from "../logger";
import { sweepEmailBreakers } from "../circuit-breaker/email";
import { sweepWhatsappBreakers } from "../circuit-breaker/whatsapp";
import { closeWarmupDays } from "./warmup";

/**
 * Substitui o pg_cron (o Neon Free não tem): reset diário à meia-noite de
 * São Paulo, liberação de jobs presos, breakers e heartbeat para o /health.
 */
export class Maintenance {
  private lastResetDay: string | null = null;
  private lastStaleRelease = 0;

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
    private readonly workerId: string,
    private readonly instance: string,
  ) {}

  async tick(meta: Record<string, unknown>, now = new Date()): Promise<void> {
    const p = zonedParts(now, "America/Sao_Paulo");
    const day = `${p.year}-${p.month}-${p.day}`;
    if (this.lastResetDay === null) {
      // Primeira volta: descobre se o reset de hoje já rodou (outra réplica ou restart).
      const [row] = await asService(this.db, (tx) => tx<{ meta: { last_reset_day?: string } }[]>`
        select meta from outbound_engine.worker_heartbeats where worker_id = ${this.workerId}`);
      this.lastResetDay = row?.meta?.last_reset_day ?? "";
    }
    if (this.lastResetDay !== day) {
      await asService(this.db, async (tx) => {
        await closeWarmupDays(tx, this.log, now); // precisa do sent_today de ontem
        await tx`select outbound_engine.reset_daily_limits()`;
      });
      this.lastResetDay = day;
      this.log.info({ day }, "limites diários zerados");
    }
    if (now.getTime() - this.lastStaleRelease > 5 * 60_000) {
      const [r] = await asService(this.db, (tx) => tx<{ n: number }[]>`select outbound_engine.release_stale_jobs() as n`);
      if (r?.n) this.log.warn({ released: r.n }, "jobs presos liberados");
      this.lastStaleRelease = now.getTime();
    }
    await sweepWhatsappBreakers(this.db, this.log);
    await sweepEmailBreakers(this.db, this.log);
    await asService(this.db, (tx) => tx`
      insert into outbound_engine.worker_heartbeats (worker_id, instance, meta, last_seen)
      values (${this.workerId}, ${this.instance}, ${tx.json({ ...meta, last_reset_day: this.lastResetDay } as never)}, now())
      on conflict (worker_id) do update set meta = excluded.meta, last_seen = now(), instance = excluded.instance`);
  }
}
