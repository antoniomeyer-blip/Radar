import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { GOOGLE_SCOPES, MICROSOFT_SCOPES } from "@radar/providers";
import { getCurrentUser } from "@/lib/auth/session";
import { env } from "@/lib/env";

/** Início do OAuth para conectar caixa Google Workspace ou Microsoft 365. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env().APP_URL));
  const { provider } = await ctx.params;
  const e = env();
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set("radar_oauth_state", `${provider}:${state}`, { httpOnly: true, sameSite: "lax", path: "/api/oauth", maxAge: 600, secure: e.APP_URL.startsWith("https://") });
  const redirectUri = `${e.APP_URL}/api/oauth/${provider}/callback`;

  if (provider === "google" && e.OE_GOOGLE_CLIENT_ID) {
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({
      client_id: e.OE_GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state,
    }).toString();
    return NextResponse.redirect(u);
  }
  if (provider === "microsoft" && e.OE_MS_CLIENT_ID) {
    const u = new URL("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    u.search = new URLSearchParams({
      client_id: e.OE_MS_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: MICROSOFT_SCOPES.join(" "),
      response_mode: "query",
      state,
    }).toString();
    return NextResponse.redirect(u);
  }
  return NextResponse.redirect(new URL("/channels?erro=oauth_nao_configurado", e.APP_URL));
}
