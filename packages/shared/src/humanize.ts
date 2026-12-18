/**
 * Humanização do WhatsApp: tempo de "digitando…" por balão e jitter entre leads.
 */

export interface ComposingConfig {
  minMs: number;
  maxMs: number;
  msPerChar: number;
}

export const DEFAULT_COMPOSING: ComposingConfig = { minMs: 1500, maxMs: 6000, msPerChar: 40 };

/** min(6000, max(1500, texto.length * 40)) ms */
export function composingMs(text: string, cfg: ComposingConfig = DEFAULT_COMPOSING): number {
  return Math.min(cfg.maxMs, Math.max(cfg.minMs, text.length * cfg.msPerChar));
}

export type RandomFn = () => number;

/** Inteiro uniforme em [min, max]. */
export function randomBetween(min: number, max: number, rand: RandomFn = Math.random): number {
  if (max < min) throw new RangeError(`max (${max}) < min (${min})`);
  return Math.floor(min + rand() * (max - min + 1));
}

/** Jitter entre leads diferentes: 45s–180s por padrão. */
export function leadJitterMs(minMs = 45_000, maxMs = 180_000, rand: RandomFn = Math.random): number {
  return randomBetween(minMs, maxMs, rand);
}

/**
 * Quebra um texto longo em balões curtos, respeitando parágrafos e frases.
 * Útil quando a IA ou o usuário entregam um bloco único.
 */
export function splitIntoBubbles(text: string, maxChars = 220): string[] {
  const paragraphs = text
    .split(/\n{2,}|\r\n\r\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const p of paragraphs) {
    if (p.length <= maxChars) {
      out.push(p);
      continue;
    }
    const sentences = p.match(/[^.!?…]+[.!?…]*\s*/g) ?? [p];
    let cur = "";
    for (const s of sentences) {
      if ((cur + s).trim().length > maxChars && cur) {
        out.push(cur.trim());
        cur = "";
      }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

/** Substitui {{placeholders}} por valores do lead. Placeholders desconhecidos somem. */
export function renderTemplate(tpl: string, vars: Record<string, string | null | undefined>): string {
  return tpl
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, key: string) => (vars[key.toLowerCase()] ?? "").toString())
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .trim();
}

export function firstName(fullName: string | null | undefined): string {
  if (!fullName) return "";
  const parts = fullName.trim().split(/\s+/);
  const first = parts.find((w) => !/^(dr|dra|sr|sra|srta|prof|profa)\.?$/i.test(w)) ?? parts[0] ?? "";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
