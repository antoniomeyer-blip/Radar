/**
 * Telefones BR: normalização E.164 e regras da trilha WhatsApp.
 */
const DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46,
  47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85,
  86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/** Retorna +55DDDNÚMERO ou null. Aceita "(11) 98765-4321", "+55 11 ...", "011 ..." etc. */
export function normalizeBrPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  if (d.length === 12 || d.length === 13) {
    if (!d.startsWith("55")) return null;
    d = d.slice(2);
  }
  if (d.length !== 10 && d.length !== 11) return null;
  const ddd = Number(d.slice(0, 2));
  if (!DDDS.has(ddd)) return null;
  const local = d.slice(2);
  if (local.length === 9 && local[0] !== "9") return null;
  return `+55${d}`;
}

/** Fixo: primeiro dígito após o DDD é 2, 3, 4 ou 5. */
export function isBrLandline(e164: string): boolean {
  const m = /^\+55(\d{2})(\d)/.exec(e164);
  if (!m) return false;
  return ["2", "3", "4", "5"].includes(m[2]!);
}

/** Pode entrar na trilha de WhatsApp? Fixo só se validado como WhatsApp Business ativo. */
export function eligibleForWhatsapp(e164: string, opts: { whatsappBusinessVerified?: boolean } = {}): boolean {
  if (!isBrLandline(e164)) return true;
  return opts.whatsappBusinessVerified === true;
}

/** Remove o "+" (formato usado por Evolution/WAHA/Cloud API). */
export function digitsOnly(e164: string): string {
  return e164.replace(/\D/g, "");
}
