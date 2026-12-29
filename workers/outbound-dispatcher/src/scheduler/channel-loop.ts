import { asService, type OutboundJob } from "@radar/db";
import { leadJitterMs, sleep } from "@radar/shared";
import { processJob, type ProcessDeps } from "../job/process-job";

export interface LoopTiming {
  pollIntervalMs: number;
  jitter: { min: number; max: number };
  emailJitter: { min: number; max: number };
}

/**
 * Um loop por channel_id: concurrency = 1. O banco também garante isso
 * (índice único parcial em status='processing'), então duas réplicas do worker
 * nunca enviam pelo mesmo chip ao mesmo tempo.
 */
export class ChannelLoop {
  private readonly ctrl = new AbortController();
  private running: Promise<void> | null = null;
  lastJobAt: Date | null = null;

  constructor(
    readonly channelId: string,
    readonly channelType: string,
    private readonly workerId: string,
    private readonly deps: ProcessDeps,
    private readonly timing: LoopTiming,
  ) {}

  start(): void {
    if (!this.running) this.running = this.run().catch((err: unknown) => this.deps.log.error({ err, channel: this.channelId }, "loop do canal caiu"));
  }

  async stop(): Promise<void> {
    this.ctrl.abort(new Error("stop"));
    await this.running?.catch(() => {});
  }

  private async claim(): Promise<OutboundJob | null> {
    const rows = await asService(this.deps.db, (tx) =>
      tx<OutboundJob[]>`select * from outbound_engine.claim_next_job(${this.channelId}, ${this.workerId})`,
    );
    return rows[0] ?? null;
  }

  private async run(): Promise<void> {
    const signal = this.ctrl.signal;
    while (!signal.aborted) {
      let job: OutboundJob | null = null;
      try {
        job = await this.claim();
      } catch (err) {
        this.deps.log.error({ err, channel: this.channelId }, "falha ao buscar job");
      }
      if (!job) {
        await sleep(this.timing.pollIntervalMs, signal).catch(() => {});
        continue;
      }
      const outcome = await processJob(job, this.deps).catch((err: unknown) => {
        this.deps.log.error({ err, job: job?.id }, "erro inesperado processando job");
        return "retry" as const;
      });
      this.lastJobAt = new Date();
      // Jitter randômico entre leads diferentes (45–180 s no WhatsApp) — só depois de um envio real.
      if (outcome === "sent") {
        const j = this.channelType === "email" ? this.timing.emailJitter : this.timing.jitter;
        await sleep(leadJitterMs(j.min, j.max), signal).catch(() => {});
      }
    }
  }
}
