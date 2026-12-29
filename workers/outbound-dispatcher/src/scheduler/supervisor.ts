import { asService } from "@radar/db";
import { sleep } from "@radar/shared";
import type { ProcessDeps } from "../job/process-job";
import { ChannelLoop, type LoopTiming } from "./channel-loop";

/** Mantém um ChannelLoop para cada canal não desconectado. */
export class Supervisor {
  private readonly loops = new Map<string, ChannelLoop>();
  private readonly ctrl = new AbortController();

  constructor(
    private readonly workerId: string,
    private readonly deps: ProcessDeps,
    private readonly timing: LoopTiming,
    private readonly refreshMs: number,
  ) {}

  get size(): number {
    return this.loops.size;
  }

  async refresh(): Promise<void> {
    const rows = await asService(this.deps.db, (tx) =>
      tx<{ id: string; type: string }[]>`select id, type from outbound_engine.channels where status <> 'disconnected'`,
    );
    const live = new Set(rows.map((r) => r.id));
    for (const r of rows) {
      if (!this.loops.has(r.id)) {
        const loop = new ChannelLoop(r.id, r.type, this.workerId, this.deps, this.timing);
        this.loops.set(r.id, loop);
        loop.start();
        this.deps.log.info({ channel: r.id, type: r.type }, "loop do canal iniciado");
      }
    }
    for (const [id, loop] of this.loops) {
      if (!live.has(id)) {
        await loop.stop();
        this.loops.delete(id);
        this.deps.log.info({ channel: id }, "loop do canal encerrado");
      }
    }
  }

  async run(): Promise<void> {
    while (!this.ctrl.signal.aborted) {
      await this.refresh().catch((err: unknown) => this.deps.log.error({ err }, "falha ao atualizar canais"));
      await sleep(this.refreshMs, this.ctrl.signal).catch(() => {});
    }
  }

  async stop(): Promise<void> {
    this.ctrl.abort(new Error("stop"));
    await Promise.all([...this.loops.values()].map((l) => l.stop()));
  }
}
