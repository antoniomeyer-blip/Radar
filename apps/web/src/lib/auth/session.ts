import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { AuthUser, Workspace, WorkspaceMember } from "@radar/db";
import { serviceTx, userTx } from "../db";
import { env } from "../env";
import { SESSION_COOKIE, SESSION_TTL_S, signSession, verifySession, type SessionClaims } from "./jwt";

export async function startSession(user: Pick<AuthUser, "id" | "email" | "session_version" | "must_change_password">): Promise<void> {
  const token = await signSession(
    { sub: user.id, sv: user.session_version, email: user.email ?? "", mcp: user.must_change_password },
    env().AUTH_SECRET,
  );
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env().APP_URL.startsWith("https://"),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_S,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  (await cookies()).delete(WORKSPACE_COOKIE);
}

export interface CurrentUser {
  id: string;
  email: string;
  displayName: string | null;
  mustChangePassword: boolean;
}

/** Lê e valida a sessão (inclui session_version: trocar a senha derruba sessões antigas). */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const claims: SessionClaims | null = await verifySession((await cookies()).get(SESSION_COOKIE)?.value, env().AUTH_SECRET);
  if (!claims) return null;
  const [u] = await serviceTx((tx) => tx<AuthUser[]>`
    select id, email, display_name, must_change_password, session_version from auth.users where id = ${claims.sub}`);
  if (!u || u.session_version !== claims.sv) return null;
  return { id: u.id, email: u.email ?? "", displayName: u.display_name, mustChangePassword: u.must_change_password };
});

export async function requireUser(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  if (u.mustChangePassword) redirect("/trocar-senha");
  return u;
}

export interface WorkspaceContext {
  user: CurrentUser;
  workspace: Workspace;
  role: WorkspaceMember["role"];
}

/** Área escolhida no menu lateral. Só vale se o usuário for membro dela. */
export const WORKSPACE_COOKIE = "radar_ws";

export const requireWorkspace = cache(async (): Promise<WorkspaceContext> => {
  const user = await requireUser();
  const picked = (await cookies()).get(WORKSPACE_COOKIE)?.value ?? "";
  const rows = await userTx(user.id, (tx) => tx<(Workspace & { role: WorkspaceMember["role"] })[]>`
    select w.*, m.role from outbound_engine.workspaces w
      join outbound_engine.workspace_members m on m.workspace_id = w.id and m.user_id = ${user.id}
     order by (w.id::text = ${picked}) desc, coalesce((w.settings ->> 'demo')::boolean, false), w.created_at limit 1`);
  const ws = rows[0];
  if (!ws) redirect("/sem-workspace");
  const { role, ...workspace } = ws;
  return { user, workspace: workspace as Workspace, role };
});

export function canWrite(role: WorkspaceMember["role"]): boolean {
  return role !== "viewer";
}
export function isAdmin(role: WorkspaceMember["role"]): boolean {
  return role === "owner" || role === "admin";
}
