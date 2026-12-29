import { z } from "zod";

/**
 * Nota de interesse em cursos. A IA só aponta sinais com citação; a nota sai
 * desta conta fixa, então o mesmo conjunto de sinais dá sempre a mesma nota.
 */
export const LearningSource = z.enum(["instagram", "linkedin", "google"]);
export type LearningSource = z.infer<typeof LearningSource>;

export const LearningSignalKind = z.enum([
  // histórico: já investe em aprender
  "course_done",
  "degree_or_specialization",
  "event_attended",
  "mentoring_or_community",
  "learning_habit",
  // expectativa: tende a fazer novos cursos
  "states_intent",
  "enrolled_now",
  "growth_goal",
  "career_change",
]);
export type LearningSignalKind = z.infer<typeof LearningSignalKind>;

export const LearningSignal = z.object({
  kind: LearningSignalKind,
  /** personal = desenvolvimento pessoal; professional = técnico da profissão. */
  theme: z.enum(["personal", "professional"]),
  source: LearningSource,
  /** Trecho literal. Nulo no Google (não guardamos texto de avaliação). */
  quote: z.string().nullable(),
  fact: z.string(),
  explicit: z.boolean(),
  /** ISO (YYYY-MM-DD) ou nulo quando a rede não informa. */
  date: z.string().nullable(),
  url: z.string().nullable(),
});
export type LearningSignal = z.infer<typeof LearningSignal>;

/** Situação de cada rede, guardada depois que o texto lido é apagado. */
export const LearningSourceStatus = z.object({ status: z.string(), items: z.number().default(0), note: z.string().nullable().default(null) });
export type LearningSourceStatus = z.infer<typeof LearningSourceStatus>;

/** Item de texto lido pelo scraper-worker. */
export const LearningItem = z.object({
  ref: z.string(),
  source: LearningSource,
  text: z.string(),
  date: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
});
export type LearningItem = z.infer<typeof LearningItem>;

export const LEARNING_SIGNALS: Record<LearningSignalKind, { axis: "history" | "intent"; weight: number; label: string }> = {
  course_done: { axis: "history", weight: 0.4, label: "Fez curso" },
  degree_or_specialization: { axis: "history", weight: 0.3, label: "Formação ou especialização" },
  event_attended: { axis: "history", weight: 0.3, label: "Foi a evento ou imersão" },
  mentoring_or_community: { axis: "history", weight: 0.35, label: "Mentoria ou comunidade" },
  learning_habit: { axis: "history", weight: 0.2, label: "Hábito de estudo" },
  states_intent: { axis: "intent", weight: 0.6, label: "Diz que quer fazer curso" },
  enrolled_now: { axis: "intent", weight: 0.45, label: "Cursando agora" },
  growth_goal: { axis: "intent", weight: 0.3, label: "Meta de desenvolvimento" },
  career_change: { axis: "intent", weight: 0.2, label: "Mudança de fase profissional" },
};

/** Quem já faz cursos tende a repetir: parte do histórico conta como expectativa. */
const HISTORY_CARRYOVER = 0.5;
const PROFESSIONAL_FACTOR = 0.7;
const IMPLIED_FACTOR = 0.5;
export const LEARNING_BANDS = { high: 50, medium: 25 } as const;

function recency(date: string | null, now: Date): number {
  const t = date ? Date.parse(date) : NaN;
  if (Number.isNaN(t)) return 0.6;
  const months = (now.getTime() - t) / (30.44 * 86_400_000);
  return months <= 12 ? 1 : months <= 36 ? 0.6 : 0.35;
}

export interface LearningScore {
  score: number | null;
  history: number | null;
  intent: number | null;
  band: "high" | "medium" | "low" | null;
  confidence: "high" | "medium" | "low";
}

/** `readSources`: redes em que algum texto do lead foi lido. */
export function scoreLearning(signals: LearningSignal[], readSources: LearningSource[], now = new Date()): LearningScore {
  const personRead = readSources.filter((s) => s !== "google").length;
  // Só o Google fala da empresa, não da pessoa: sem sinal ali, não dá para dizer "baixo".
  if (signals.length === 0 && personRead === 0) {
    return { score: null, history: null, intent: null, band: null, confidence: "low" };
  }
  const miss = { history: 1, intent: 1 };
  for (const s of signals) {
    const { axis, weight } = LEARNING_SIGNALS[s.kind];
    const w = weight * recency(s.date, now) * (s.explicit ? 1 : IMPLIED_FACTOR) * (s.theme === "personal" ? 1 : PROFESSIONAL_FACTOR);
    miss[axis] *= 1 - w;
  }
  const h = 1 - miss.history;
  const i = 1 - miss.intent * (1 - HISTORY_CARRYOVER * h);
  const score = Math.round(100 * (0.4 * h + 0.6 * i));
  const evidenced = new Set(signals.map((s) => s.source)).size;
  const explicit = signals.filter((s) => s.explicit).length;
  return {
    score,
    history: Math.round(100 * h),
    intent: Math.round(100 * i),
    band: score >= LEARNING_BANDS.high ? "high" : score >= LEARNING_BANDS.medium ? "medium" : "low",
    confidence: explicit >= 3 && evidenced >= 2 ? "high" : explicit >= 2 || personRead === 2 ? "medium" : "low",
  };
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** O que a IA devolve por sinal, antes da conferência. */
export interface RawLearningSignal {
  ref: string;
  kind: LearningSignalKind;
  theme: "personal" | "professional";
  quote: string;
  fact: string;
  explicit: boolean;
  year: number | null;
}

/** Descarta sinal cuja citação não existe, palavra por palavra, no item indicado. */
export function verifySignals(raw: RawLearningSignal[], items: LearningItem[]): LearningSignal[] {
  const byRef = new Map(items.map((i) => [i.ref, i]));
  const seen = new Set<string>();
  return raw.flatMap((r) => {
    const item = byRef.get(r.ref);
    const quote = norm(r.quote);
    if (!item || quote.length < 4 || !norm(item.text).includes(quote)) return [];
    const key = `${r.ref}|${r.kind}|${quote}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const year = r.year && item.text.includes(String(r.year)) ? `${r.year}-07-01` : null;
    return [{
      kind: r.kind,
      theme: r.theme,
      source: item.source,
      quote: item.source === "google" ? null : r.quote.trim().slice(0, 240),
      fact: r.fact,
      explicit: r.explicit,
      date: year ?? item.date?.slice(0, 10) ?? null,
      url: item.url,
    }];
  });
}
