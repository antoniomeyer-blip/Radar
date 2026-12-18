#!/usr/bin/env node
// Aplica supabase/migrations/*.sql em ordem e registra em outbound_engine.schema_migrations.
//   DATABASE_URL=... pnpm db:migrate                  # aplica as pendentes
//   DATABASE_URL=... pnpm db:migrate --baseline 001   # marca 000..001 como aplicadas (já rodadas no SQL Editor)
//   pnpm db:migrate --print 002                       # só imprime o SQL (para colar no SQL Editor do Neon)
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations");
const files = readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

const print = arg("--print");
if (print) {
  for (const f of files.filter((f) => f.startsWith(print))) process.stdout.write(readFileSync(join(dir, f), "utf8"));
  process.exit(0);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Defina DATABASE_URL (string de conexão do Neon).");
  process.exit(1);
}
const local = /localhost|127\.0\.0\.1|host=\//.test(url);
const sql = postgres(url, { ssl: local ? false : "require", max: 1, onnotice: () => {} });

try {
  const [{ exists }] = await sql`select to_regnamespace('outbound_engine') is not null as exists`;
  const ensureTable = () => sql`
    create table if not exists outbound_engine.schema_migrations (
      version text primary key, applied_at timestamptz not null default now())`;
  if (exists) await ensureTable();
  const applied = new Set(exists ? (await sql`select version from outbound_engine.schema_migrations`).map((r) => r.version) : []);

  const baseline = arg("--baseline");
  if (baseline) {
    if (!exists) throw new Error("schema outbound_engine não existe: nada para marcar");
    for (const f of files.filter((f) => f.slice(0, 3) <= baseline)) {
      await sql`insert into outbound_engine.schema_migrations (version) values (${f}) on conflict do nothing`;
      console.log("marcada", f);
    }
    process.exit(0);
  }

  const done = [];
  for (const f of files) {
    if (applied.has(f)) continue;
    console.log("aplicando", f);
    await sql.unsafe(readFileSync(join(dir, f), "utf8"));
    done.push(f);
    const [{ ready }] = await sql`select to_regnamespace('outbound_engine') is not null as ready`;
    if (!ready) continue; // 000 roda antes do schema existir: registra junto com a próxima
    await ensureTable();
    for (const v of done.splice(0)) {
      await sql`insert into outbound_engine.schema_migrations (version) values (${v}) on conflict do nothing`;
    }
  }
  console.log("ok");
} catch (err) {
  console.error(err.message ?? err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
