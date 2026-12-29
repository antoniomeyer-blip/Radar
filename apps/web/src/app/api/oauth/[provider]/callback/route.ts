import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { fetchJson } from "@radar/providers";
import { encryptJson, loadKey, stageForLimit } from "@radar/shared";
import { getCurrentUser } from "@/lib/auth/session";
import { serviceTx, userTx } from "@/lib/db";
import { env } from "@/lib/env";

/** Troca o code por refresh_token, descobre o e-mail da caixa e cria o canal (credenciais cifradas). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const e = env();
  const back = (q: string) => NextResponse.redirect(new URL(`/channels?${q}`, e.APP_URL));
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", e.APP_URL));
  const { provider } = await ctx.params;
  const jar = await cookies();
  const expected = jar.get("radar_oauth_state")?.value;
  jar.delete("radar_oauth_state");
  const code = req.nextUrl.searchParams.get("code");
  if (!code || expected !== `${provider}:${req.nextUrl.searchParams.get("state")}`) return back("erro=oauth_state");

  const redirectUri = `${e.APP_URL}/api/oauth/${provider}/callback`;
  let refreshToken: string | undefined;
  let email: string | undefined;
  let name: string | undefined;
  if (provider === "google") {
    const t = await fetchJson<{ refresh_token?: string; access_token: string }>("https://oauth2.googleapis.com/token", {
      provider: "google",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      rawBody: new URLSearchParams({ code, client_id: e.OE_GOOGLE_CLIENT_ID ?? "", client_secret: e.OE_GOOGLE_CLIENT_SECRET ?? "", redirect_uri: redirectUri, grant_type: "authorization_code" }).toString(),
    });
    refreshToken = t.refresh_token;
    const me = await fetchJson<{ email: string; name?: string }>("https://openidconnect.googleapis.com/v1/userinfo", { provider: "google", headers: { authorization: `Bearer ${t.access_token}` } });
    email = me.email;
    name = me.name;
  } else if (provider === "microsoft") {
    const t = await fetchJson<{ refresh_token?: string; access_token: string }>("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
      provider: "microsoft",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      rawBody: new URLSearchParams({ code, client_id: e.OE_MS_CLIENT_ID ?? "", client_secret: e.OE_MS_CLIENT_SECRET ?? "", redirect_uri: redirectUri, grant_type: "authorization_code" }).toString(),
    });
    refreshToken = t.refresh_token;
    const me = await fetchJson<{ mail?: string; userPrincipalName: string; displayName?: string }>("https://graph.microsoft.com/v1.0/me", { provider: "microsoft", headers: { authorization: `Bearer ${t.access_token}` } });
    email = me.mail ?? me.userPrincipalName;
    name = me.displayName;
  } else {
    return back("erro=provedor");
  }
  if (!refreshToken || !email) return back("erro=oauth_sem_refresh_token");

  // Papel conferido com a RLS do usuário; a gravação das credenciais é service_role.
  const [m] = await userTx(user.id, (tx) => tx<{ workspace_id: string }[]>`
    select workspace_id from outbound_engine.workspace_members where user_id = ${user.id} and role in ('owner','admin') order by created_at limit 1`);
  if (!m) return back("erro=sem_permissao");
  const blob = encryptJson({ refreshToken }, loadKey(e.OE_CREDENTIALS_KEY));
  await serviceTx((tx) => tx`
    insert into outbound_engine.channels (workspace_id, type, identifier, display_name, provider, credentials_encrypted, daily_limit, warmup_stage, warmup_auto)
    values (${m.workspace_id}, 'email', ${email!.toLowerCase()}, ${name ?? null}, ${provider}, ${blob}, 40, ${stageForLimit(40)}, true)
    on conflict (workspace_id, type, identifier) do update
      set credentials_encrypted = excluded.credentials_encrypted, provider = excluded.provider, status = 'active'`);
  return back("ok=caixa_conectada");
}
