import type { TransactionSql } from "postgres";

/**
 * O hash (bcrypt via pgcrypto) é calculado no Postgres: no Cloudflare Workers grátis
 * o app tem 10 ms de CPU por requisição e só espera a resposta do banco.
 * Exige uma transação como service_role (serviceTx).
 */
type Tx = TransactionSql<Record<string, unknown>>;

export async function hashPassword(tx: Tx, password: string): Promise<string> {
  const [row] = await tx<{ h: string }[]>`select auth.hash_password(${password.normalize("NFKC")}) as h`;
  return row!.h;
}

export async function verifyPassword(tx: Tx, userId: string, password: string): Promise<boolean> {
  const [row] = await tx<{ ok: boolean }[]>`select auth.check_password(${userId}, ${password.normalize("NFKC")}) as ok`;
  return row?.ok === true;
}

export function passwordProblems(pwd: string): string | null {
  if (pwd.length < 10) return "A senha precisa de pelo menos 10 caracteres.";
  if (!/[a-zA-Z]/.test(pwd) || !/\d/.test(pwd)) return "Use letras e números.";
  return null;
}
