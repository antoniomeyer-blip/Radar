import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * AES-256-GCM para channels.credentials_encrypted.
 * Formato: versão(1) | iv(12) | tag(16) | ciphertext. Chave base64 de 32 bytes (OE_CREDENTIALS_KEY).
 */
const VERSION = 1;

export function loadKey(b64: string | undefined): Buffer {
  if (!b64) throw new Error("OE_CREDENTIALS_KEY ausente");
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error("OE_CREDENTIALS_KEY precisa ter 32 bytes em base64");
  return key;
}

export function encryptJson(value: unknown, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

export function decryptJson<T = unknown>(blob: Uint8Array, key: Buffer): T {
  const buf = Buffer.from(blob);
  if (buf[0] !== VERSION) throw new Error("versão de credencial desconhecida");
  const iv = buf.subarray(1, 13);
  const tag = buf.subarray(13, 29);
  const ct = buf.subarray(29);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8")) as T;
}

// -----------------------------------------------------------------------------
// Tokens assinados (HMAC-SHA256) para tracking de abertura/clique e URLs de card.
// -----------------------------------------------------------------------------
function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

export function signToken(payload: Record<string, unknown>, secret: string): string {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(body).digest("base64url").slice(0, 32);
  return `${body}.${sig}`;
}

export function verifyToken<T = Record<string, unknown>>(token: string, secret: string): T | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest("base64url").slice(0, 32);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T & { exp?: number };
    if (typeof data.exp === "number" && data.exp < Date.now() / 1000) return null;
    return data;
  } catch {
    return null;
  }
}
