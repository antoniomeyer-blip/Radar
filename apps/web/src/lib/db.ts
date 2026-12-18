import "server-only";
import { asService, asUser, createDb, type Db, type Tx } from "@radar/db";
import { env } from "./env";

declare global {
  // eslint-disable-next-line no-var
  var __radarDb: Db | undefined;
}

/** Pool único por processo (sobrevive ao hot reload em dev). */
export function db(): Db {
  if (!globalThis.__radarDb) {
    globalThis.__radarDb = createDb(env().DATABASE_URL, { max: 5, applicationName: "radar:web" });
  }
  return globalThis.__radarDb;
}

export function userTx<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return asUser(db(), userId, fn);
}

export function serviceTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return asService(db(), fn);
}
