"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import type { AuthUser } from "@radar/db";
import { hashPassword, passwordProblems, verifyPassword } from "@/lib/auth/password";
import { endSession, getCurrentUser, startSession } from "@/lib/auth/session";
import { serviceTx } from "@/lib/db";

export interface AuthState {
  error?: string;
}

const MAX_FAILS = 5;
const LOCK_MIN = 15;

export async function loginAction(_prev: AuthState, form: FormData): Promise<AuthState> {
  const parsed = z
    .object({ email: z.string().email(), password: z.string().min(1), next: z.string().optional() })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Informe e-mail e senha." };
  const email = parsed.data.email.trim().toLowerCase();

  const user = await serviceTx(async (tx) => {
    const [u] = await tx<AuthUser[]>`select * from auth.users where lower(email) = ${email} for update`;
    if (!u) return { ok: false as const };
    if (u.locked_until && u.locked_until > new Date()) return { ok: false as const, locked: true };
    const ok = await verifyPassword(parsed.data.password, u.password_hash);
    if (!ok) {
      const fails = u.failed_attempts + 1;
      await tx`update auth.users set failed_attempts = ${fails % MAX_FAILS},
                 locked_until = ${fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MIN * 60_000) : null} where id = ${u.id}`;
      return { ok: false as const };
    }
    await tx`update auth.users set failed_attempts = 0, locked_until = null, last_sign_in_at = now() where id = ${u.id}`;
    return { ok: true as const, u };
  });
  if (!user.ok) {
    return { error: "locked" in user && user.locked ? `Muitas tentativas. Tente de novo em ${LOCK_MIN} minutos.` : "E-mail ou senha incorretos." };
  }
  await startSession(user.u);
  if (user.u.must_change_password) redirect("/trocar-senha");
  const next = parsed.data.next && parsed.data.next.startsWith("/") && !parsed.data.next.startsWith("//") ? parsed.data.next : "/approvals";
  redirect(next);
}

export async function changePasswordAction(_prev: AuthState, form: FormData): Promise<AuthState> {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  const current = String(form.get("current") ?? "");
  const next = String(form.get("password") ?? "");
  const confirm = String(form.get("confirm") ?? "");
  if (next !== confirm) return { error: "As senhas novas não conferem." };
  const problem = passwordProblems(next);
  if (problem) return { error: problem };
  const updated = await serviceTx(async (tx) => {
    const [u] = await tx<AuthUser[]>`select * from auth.users where id = ${me.id} for update`;
    if (!u || !(await verifyPassword(current, u.password_hash))) return null;
    const [row] = await tx<AuthUser[]>`
      update auth.users set password_hash = ${await hashPassword(next)}, must_change_password = false,
             session_version = session_version + 1
       where id = ${me.id} returning *`;
    return row ?? null;
  });
  if (!updated) return { error: "Senha atual incorreta." };
  await startSession(updated); // derruba as outras sessões (session_version mudou)
  redirect("/approvals");
}

export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/login");
}
