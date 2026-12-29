import { ExternalLink, GraduationCap } from "lucide-react";
import type { LearningView } from "@/lib/learning-view";
import { Badge } from "@/components/ui/badge";

const BAND = { high: { label: "alto", tone: "ok" }, medium: { label: "médio", tone: "warn" }, low: { label: "baixo", tone: "neutral" } } as const;
const CONFIDENCE = { high: "confiança alta", medium: "confiança média", low: "confiança baixa" } as const;
export const SOURCE_LABEL = { instagram: "Instagram", linkedin: "LinkedIn", google: "Google" } as const;
const SOURCE_STATUS: Record<string, string> = { read: "lido", partial: "lido em parte", empty: "sem texto", missing: "não lido", error: "falhou" };

export function LearningBadge({ view }: { view: LearningView | null }) {
  if (!view) return <Badge>sem avaliação</Badge>;
  if (view.status === "failed") return <Badge tone="danger">falhou</Badge>;
  if (view.status === "pending" || view.status === "collected") return <Badge tone="info">avaliando</Badge>;
  if (view.score === null || !view.band) return <Badge>sem dados</Badge>;
  return <Badge tone={BAND[view.band].tone}>{view.score} · {BAND[view.band].label}</Badge>;
}

export function LearningSummary({ view, max = 20 }: { view: LearningView; max?: number }) {
  return (
    <div className="rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <GraduationCap className="h-4 w-4 text-muted-foreground" />
        Interesse em cursos
        <LearningBadge view={view} />
        {view.score !== null && view.confidence ? <span className="text-xs font-normal text-muted-foreground">{CONFIDENCE[view.confidence]}</span> : null}
      </div>
      {view.score !== null ? (
        <p className="mt-1 text-xs text-muted-foreground">Já faz cursos: {view.history} · Tende a fazer novos: {view.intent}</p>
      ) : null}
      {view.summary ? <p className="mt-2 text-xs">{view.summary}</p> : null}
      {view.error ? <p className="mt-2 text-xs text-danger">{view.error}</p> : null}
      {view.signals.length ? (
        <ul className="mt-2 space-y-1.5">
          {view.signals.slice(0, max).map((s, i) => (
            <li key={i} className="text-xs">
              <b>{s.label}:</b> {s.text}{" "}
              <span className="text-muted-foreground">
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent hover:underline">
                    {SOURCE_LABEL[s.source]} <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  SOURCE_LABEL[s.source]
                )}
                {s.date ? `, ${s.date.slice(5, 7)}/${s.date.slice(0, 4)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {view.sources.length ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {view.sources.map((s) => `${SOURCE_LABEL[s.source]}: ${SOURCE_STATUS[s.status] ?? s.status}${s.note ? ` (${s.note})` : ""}`).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}
