import { BusinessHours, DEFAULT_BUSINESS_HOURS, type Weekday } from "./schemas";
import type { RandomFn } from "./humanize";

const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: Weekday;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function zonedParts(date: Date, tz: string): ZonedParts {
  const parts = Object.fromEntries(fmt(tz).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: (parts.weekday ?? "Mon").slice(0, 3).toLowerCase() as Weekday,
  };
}

/** Converte um horário de parede (no fuso tz) para o instante UTC correspondente. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Duas iterações resolvem o offset (inclusive perto de mudanças de horário de verão).
  let ts = guess;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(ts), tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    ts = guess - (asUtc - ts);
  }
  return new Date(ts);
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function isoDate(p: Pick<ZonedParts, "year" | "month" | "day">): string {
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function intervalsFor(bh: BusinessHours, p: ZonedParts): Array<[number, number]> {
  if (bh.holidays.includes(isoDate(p))) return [];
  return (bh.days[p.weekday] ?? [])
    .map(([a, b]) => [toMinutes(a), toMinutes(b)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
}

export function parseBusinessHours(raw: unknown): BusinessHours {
  const r = BusinessHours.safeParse(raw ?? {});
  if (!r.success || Object.keys(r.data.days).length === 0) return DEFAULT_BUSINESS_HOURS;
  return r.data;
}

export function isWithinBusinessHours(now: Date, bhRaw: unknown): boolean {
  const bh = parseBusinessHours(bhRaw);
  const p = zonedParts(now, bh.tz);
  const m = p.hour * 60 + p.minute;
  return intervalsFor(bh, p).some(([a, b]) => m >= a && m < b);
}

export interface NextSlotOptions {
  /** Janela de abertura do próximo dia útil (spec: 08:30–09:30). */
  morningWindow?: [string, string];
  rand?: RandomFn;
}

/**
 * Se `now` está dentro do horário comercial, retorna `now`.
 * Senão: próximo dia útil (pode ser hoje, se ainda não abriu) entre 08:30 e 09:30
 * com offset aleatório, respeitando o início do expediente do canal.
 * Intervalo de almoço no mesmo dia: reabre no início do próximo intervalo + até 15 min.
 */
export function nextSendSlot(now: Date, bhRaw: unknown, opts: NextSlotOptions = {}): Date {
  const bh = parseBusinessHours(bhRaw);
  const rand = opts.rand ?? Math.random;
  const [wStart, wEnd] = (opts.morningWindow ?? ["08:30", "09:30"]).map(toMinutes) as [number, number];

  const today = zonedParts(now, bh.tz);
  const nowMin = today.hour * 60 + today.minute;
  const todays = intervalsFor(bh, today);
  if (todays.some(([a, b]) => nowMin >= a && nowMin < b)) return now;

  // Mesmo dia: já trabalhou hoje e há outro intervalo depois (ex.: almoço).
  const startedToday = todays.length > 0 && nowMin >= todays[0]![0];
  if (startedToday) {
    const next = todays.find(([a]) => a > nowMin);
    if (next) {
      const offset = Math.floor(rand() * Math.min(15, next[1] - next[0]));
      const at = next[0] + offset;
      return zonedToUtc(today.year, today.month, today.day, Math.floor(at / 60), at % 60, bh.tz);
    }
  }

  // Procura o próximo dia útil (hoje incluso se ainda não abriu), até 14 dias à frente.
  for (let i = startedToday ? 1 : 0; i <= 14; i++) {
    const probe = new Date(now.getTime() + i * 86_400_000);
    const p = zonedParts(probe, bh.tz);
    const ints = intervalsFor(bh, p);
    const first = ints[0];
    if (!first) continue;
    const [open, close] = first;
    const lo = Math.max(open, wStart);
    const hi = Math.min(close, Math.max(lo, wEnd));
    const at = lo + Math.floor(rand() * Math.max(1, hi - lo));
    const slot = zonedToUtc(p.year, p.month, p.day, Math.floor(at / 60), at % 60, bh.tz);
    if (slot.getTime() > now.getTime()) return slot;
  }
  // Sem expediente configurado: manda em 24h para não travar a fila.
  return new Date(now.getTime() + 86_400_000);
}

export { WEEKDAYS };
