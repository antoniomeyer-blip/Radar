import postgres, { type Sql, type TransactionSql } from "postgres";

export type Db = Sql;
export type Tx = TransactionSql;

export interface CreateDbOptions {
  /** Pool (Neon free aguenta ~100 conexões no pooler). */
  max?: number;
  /** Desligue prepared statements ao usar o pooler PgBouncer em transaction mode. */
  prepare?: boolean;
  applicationName?: string;
}

/**
 * Conexão Postgres direta (Neon ou Supabase). TLS obrigatório fora de localhost.
 * Todo acesso a dados passa por `asUser` (RLS) ou `asService` (workers/webhooks).
 */
export function createDb(rawUrl: string, opts: CreateDbOptions = {}): Db {
  // O snippet do Neon traz channel_binding=require; no runtime da Cloudflare o
  // certificado não pode ser "hasheado" e a conexão falha. TLS continua obrigatório.
  const url = stripChannelBinding(rawUrl);
  const local = isLocal(url);
  return postgres(url, {
    max: opts.max ?? 5,
    prepare: opts.prepare ?? !/-pooler\./.test(url),
    ssl: local ? false : "require",
    idle_timeout: 20,
    connect_timeout: 15,
    connection: { application_name: opts.applicationName ?? "radar" },
    onnotice: () => {},
  });
}

export function stripChannelBinding(url: string): string {
  return url.replace(/([?&])channel_binding=[^&]*&?/, "$1").replace(/[?&]$/, "");
}

function isLocal(url: string): boolean {
  if (/sslmode=disable/.test(url) || /[?&]host=\//.test(url)) return true;
  try {
    return ["localhost", "127.0.0.1", "[::1]", ""].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Executa `fn` numa transação com o papel `authenticated` e o JWT do usuário,
 * exatamente como o PostgREST faria: as políticas RLS por workspace_id valem.
 */
export function asUser<T>(db: Db, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  return db.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${claims}, true)`;
    await tx`set local role authenticated`;
    return fn(tx);
  }) as Promise<T>;
}

/** Transação como service_role (workers, webhooks, login). */
export function asService<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.begin(async (tx) => {
    await tx`set local role service_role`;
    return fn(tx);
  }) as Promise<T>;
}
