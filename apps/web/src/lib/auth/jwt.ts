import { jwtVerify, SignJWT } from "jose";

/** Funções puras (sem server-only) para uso também no proxy.ts. */
export const SESSION_COOKIE = "radar_session";
export const SESSION_TTL_S = 60 * 60 * 24 * 14;

export interface SessionClaims {
  sub: string;
  sv: number; // session_version
  email: string;
  mcp?: boolean; // must_change_password
}

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signSession(c: SessionClaims, secret: string): Promise<string> {
  return new SignJWT({ sv: c.sv, email: c.email, mcp: c.mcp ?? false })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.sub)
    .setIssuedAt()
    .setIssuer("radar")
    .setExpirationTime(`${SESSION_TTL_S}s`)
    .sign(key(secret));
}

export async function verifySession(token: string | undefined, secret: string): Promise<SessionClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), { issuer: "radar", algorithms: ["HS256"] });
    if (!payload.sub) return null;
    return { sub: payload.sub, sv: Number(payload.sv ?? 0), email: String(payload.email ?? ""), mcp: payload.mcp === true };
  } catch {
    return null;
  }
}
