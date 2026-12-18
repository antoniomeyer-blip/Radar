#!/usr/bin/env node
/**
 * Cria (ou redefine) um login do Radar e o workspace dele.
 *
 *   node scripts/create-user.mjs --email voce@empresa.com --name "Seu Nome" --workspace "Radar"
 *     -> conecta em $DATABASE_URL e grava direto.
 *   node scripts/create-user.mjs ... --sql
 *     -> só imprime o SQL (para colar no SQL Editor do Neon).
 *
 * A senha é temporária (gerada se --password não vier) e precisa ser trocada no 1º acesso.
 * Hash: scrypt N=2^15, r=8, p=1 (mesmo formato de apps/web/src/lib/auth/password.ts).
 */
import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { parseArgs, promisify } from "node:util";

const scrypt = promisify(scryptCb);
const { values: a } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    workspace: { type: "string", default: "Radar" },
    password: { type: "string" },
    role: { type: "string", default: "owner" },
    sql: { type: "boolean", default: false },
  },
});
if (!a.email) {
  console.error("uso: create-user.mjs --email <email> [--name <nome>] [--workspace <nome>] [--password <senha>] [--sql]");
  process.exit(1);
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
function tempPassword() {
  const bytes = randomBytes(16);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

const password = a.password ?? tempPassword();
const N = 2 ** 15;
const r = 8;
const p = 1;
const salt = randomBytes(16);
const hash = await scrypt(password.normalize("NFKC"), salt, 64, { N, r, p, maxmem: 128 * N * r * 2 });
const encoded = `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`;
const email = a.email.trim().toLowerCase();
const slug =
  (a.workspace ?? "radar")
    .normalize("NFD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "radar";
const q = (s) => (s == null ? "null" : `'${String(s).replace(/'/g, "''")}'`);

const sql = `-- Radar: login inicial de ${email}
BEGIN;
INSERT INTO auth.users (email, password_hash, display_name, must_change_password, session_version)
VALUES (${q(email)}, ${q(encoded)}, ${q(a.name ?? null)}, true, 1)
ON CONFLICT (email) DO UPDATE
  SET password_hash = EXCLUDED.password_hash, must_change_password = true,
      session_version = auth.users.session_version + 1, failed_attempts = 0, locked_until = NULL;

-- Workspace (o trigger workspaces_add_owner já cria o vínculo de owner)
INSERT INTO outbound_engine.workspaces (name, slug, created_by)
SELECT ${q(a.workspace)}, ${q(slug)}, u.id FROM auth.users u
 WHERE u.email = ${q(email)}
   AND NOT EXISTS (SELECT 1 FROM outbound_engine.workspace_members m WHERE m.user_id = u.id)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO outbound_engine.workspace_members (workspace_id, user_id, role)
SELECT w.id, u.id, ${q(a.role)}::outbound_engine.workspace_role
  FROM outbound_engine.workspaces w, auth.users u
 WHERE w.slug = ${q(slug)} AND u.email = ${q(email)}
ON CONFLICT DO NOTHING;

SELECT u.email, w.name AS workspace, m.role
  FROM auth.users u
  JOIN outbound_engine.workspace_members m ON m.user_id = u.id
  JOIN outbound_engine.workspaces w ON w.id = m.workspace_id
 WHERE u.email = ${q(email)};
COMMIT;
`;

if (a.sql) {
  process.stdout.write(sql);
  console.error(`\nSenha temporária de ${email}: ${password}\n(troca obrigatória no 1º acesso)`);
  process.exit(0);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Defina DATABASE_URL ou use --sql.");
  process.exit(1);
}
const { default: postgres } = await import("postgres");
const db = postgres(url, { max: 1, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : "require", onnotice: () => {} });
try {
  await db.unsafe(sql);
  console.log(`Login criado: ${email}\nSenha temporária: ${password}\n(troca obrigatória no 1º acesso)`);
} finally {
  await db.end();
}
