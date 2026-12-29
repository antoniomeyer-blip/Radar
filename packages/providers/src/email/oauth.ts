import { fetchJson } from "../http";

interface TokenCache {
  token: string;
  exp: number;
}
const cache = new Map<string, TokenCache>();

export async function refreshAccessToken(opts: {
  provider: "google" | "microsoft";
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  tenant?: string;
  scope?: string;
}): Promise<string> {
  const key = `${opts.provider}:${opts.refreshToken.slice(-16)}`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;

  const url =
    opts.provider === "google"
      ? "https://oauth2.googleapis.com/token"
      : `https://login.microsoftonline.com/${opts.tenant ?? "common"}/oauth2/v2.0/token`;
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: opts.refreshToken,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    ...(opts.scope ? { scope: opts.scope } : {}),
  });
  const r = await fetchJson<{ access_token: string; expires_in: number }>(url, {
    provider: opts.provider,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    rawBody: form.toString(),
    method: "POST",
  });
  cache.set(key, { token: r.access_token, exp: Date.now() + r.expires_in * 1000 });
  return r.access_token;
}

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email",
];
export const MICROSOFT_SCOPES = ["offline_access", "https://graph.microsoft.com/Mail.Send", "https://graph.microsoft.com/Mail.ReadWrite", "User.Read"];
