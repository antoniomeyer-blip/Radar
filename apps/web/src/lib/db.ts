import "server-only";
import { asService, asUser, createDb, type Db, type Tx } from "@radar/db";
import { env } from "./env";

declare global {
  // eslint-disable-next-line no-var
  var __radarDb: Db | undefined;
}

/**
 * No Cloudflare Workers um socket não pode ser reaproveitado entre requisições:
 * cada transação abre a própria conexão (max 1) e fecha no fim. Em Node (dev,
 * Docker) mantemos um pool único por processo.
 */
export const onWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

export function db(): Db {
  if (!globalThis.__radarDb) {
    globalThis.__radarDb = createDb(env().DATABASE_URL, { max: 5, applicationName: "radar:web" });
  }
  return globalThis.__radarDb;
}

/** Conexão dedicada (Workers: uma por transação ou por stream SSE). */
export function freshDb(): Db {
  return createDb(env().DATABASE_URL, { max: 1, applicationName: "radar:web" });
}

async function run<T>(fn: (d: Db) => Promise<T>): Promise<T> {
  if (!onWorkers) return fn(db());
  const d = freshDb();
  try {
    return await fn(d);
  } catch (e) {
    // No Workers o stack chega sem a mensagem; registra o essencial (sem dados da conexão).
    const err = e as { message?: string; code?: string; severity?: string; routine?: string };
    console.error("db error", JSON.stringify({ message: err?.message, code: err?.code, severity: err?.severity, routine: err?.routine }));
    throw e;
  } finally {
    await d.end({ timeout: 1 });
  }
}

export function userTx<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return run((d) => asUser(d, userId, fn));
}

export function serviceTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return run((d) => asService(d, fn));
}
