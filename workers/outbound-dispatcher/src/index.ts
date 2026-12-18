import { createDb } from "@radar/db";
import { loadKey, sleep } from "@radar/shared";
import { loadConfig } from "./config";
import { logger } from "./logger";
import type { ProcessDeps } from "./job/process-job";
import { tickCadence } from "./scheduler/cadence-ticker";
import { Maintenance } from "./scheduler/maintenance";
import { Supervisor } from "./scheduler/supervisor";

/**
 * Instância dedicada outbound-dispatcher.
 * - Supervisor: 1 loop serializado por canal (claim_next_job com SKIP LOCKED).
 * - Ticker da Cadência Líquida (a cada 30 s).
 * - Manutenção (a cada 60 s): reset diário, jobs presos, circuit breakers, heartbeat.
 */
async function main(): Promise<void> {
  const cfg = loadConfig();
  const db = createDb(cfg.OE_DATABASE_URL, { max: 10, applicationName: `radar:${cfg.OE_INSTANCE_NAME}:${cfg.OE_WORKER_ID}` });
  const ops = { appUrl: cfg.OE_APP_URL, signingSecret: cfg.OE_TRACKING_SECRET };
  const deps: ProcessDeps = {
    db,
    log: logger,
    credentialsKey: loadKey(cfg.OE_CREDENTIALS_KEY),
    ops,
    emailEnv: {
      googleClientId: cfg.OE_GOOGLE_CLIENT_ID,
      googleClientSecret: cfg.OE_GOOGLE_CLIENT_SECRET,
      msClientId: cfg.OE_MS_CLIENT_ID,
      msClientSecret: cfg.OE_MS_CLIENT_SECRET,
      resendApiKey: cfg.OE_RESEND_API_KEY,
    },
    composing: { minMs: cfg.OE_COMPOSING_MIN_MS, maxMs: cfg.OE_COMPOSING_MAX_MS, msPerChar: cfg.OE_COMPOSING_MS_PER_CHAR },
  };

  const supervisor = new Supervisor(
    cfg.OE_WORKER_ID,
    deps,
    {
      pollIntervalMs: cfg.OE_POLL_INTERVAL_MS,
      jitter: { min: cfg.OE_JITTER_MIN_MS, max: cfg.OE_JITTER_MAX_MS },
      emailJitter: { min: cfg.OE_EMAIL_JITTER_MIN_MS, max: cfg.OE_EMAIL_JITTER_MAX_MS },
    },
    cfg.OE_CHANNEL_REFRESH_MS,
  );
  const maintenance = new Maintenance(db, logger, cfg.OE_WORKER_ID, cfg.OE_INSTANCE_NAME);
  const ctrl = new AbortController();

  const every = async (ms: number, name: string, fn: () => Promise<unknown>) => {
    while (!ctrl.signal.aborted) {
      await fn().catch((err: unknown) => logger.error({ err, task: name }, "tarefa periódica falhou"));
      await sleep(ms, ctrl.signal).catch(() => {});
    }
  };

  const shutdown = async (sig: string) => {
    logger.info({ sig }, "encerrando outbound-dispatcher");
    ctrl.abort(new Error(sig));
    await supervisor.stop();
    await db.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  logger.info({ worker: cfg.OE_WORKER_ID }, "outbound-dispatcher no ar");
  await Promise.all([
    supervisor.run(),
    every(30_000, "cadence", () => tickCadence(db, ops, logger)),
    every(60_000, "maintenance", () => maintenance.tick({ channels: supervisor.size, pid: process.pid })),
  ]);
}

main().catch((err: unknown) => {
  logger.fatal({ err }, "falha fatal");
  process.exit(1);
});
