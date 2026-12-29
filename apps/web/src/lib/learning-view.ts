import type { LeadLearningScore } from "@radar/db";
import { LEARNING_SIGNALS, LearningSignal, LearningSourceStatus, type LearningSource } from "@radar/shared";

export interface LearningView {
  status: LeadLearningScore["status"];
  score: number | null;
  history: number | null;
  intent: number | null;
  band: LeadLearningScore["band"];
  confidence: LeadLearningScore["confidence"];
  summary: string | null;
  error: string | null;
  signals: Array<{ label: string; axis: "history" | "intent"; source: LearningSource; text: string; date: string | null; url: string | null }>;
  sources: Array<{ source: LearningSource; status: string; note: string | null }>;
}

const safeUrl = (u: string | null) => (u && u.startsWith("https://") ? u : null);

/** Linha do banco (inteira ou sem `sources`) → o que a tela mostra. */
export function learningView(row: Partial<LeadLearningScore> | null): LearningView | null {
  if (!row?.status) return null;
  const signals = (row.signals ?? []).flatMap((s) => {
    const p = LearningSignal.safeParse(s);
    return p.success ? [p.data] : [];
  });
  return {
    status: row.status,
    score: row.score ?? null,
    history: row.history_score ?? null,
    intent: row.intent_score ?? null,
    band: row.band ?? null,
    confidence: row.confidence ?? null,
    summary: row.summary ?? null,
    error: row.error ?? null,
    signals: signals
      .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
      .map((s) => ({ label: LEARNING_SIGNALS[s.kind].label, axis: LEARNING_SIGNALS[s.kind].axis, source: s.source, text: s.quote ? `“${s.quote}”` : s.fact, date: s.date, url: safeUrl(s.url) })),
    sources: (["instagram", "linkedin", "google"] as const).flatMap((source) => {
      const p = LearningSourceStatus.safeParse(row.sources?.[source]);
      return p.success ? [{ source, status: p.data.status, note: p.data.note }] : [];
    }),
  };
}
