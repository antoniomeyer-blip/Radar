import type { Metadata } from "next";
import Link from "next/link";
import type { Lead, LeadLearningScore } from "@radar/db";
import { LearningBadge, LearningSummary } from "@/components/learning-score";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { canWrite, requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { learningView } from "@/lib/learning-view";
import { cn } from "@/lib/utils";
import { evaluatePendingAction } from "./actions";
import { EvaluateForm } from "./evaluate-form";

export const metadata: Metadata = { title: "Leads" };

const FILTERS = [
  { key: "todos", label: "Todos" },
  { key: "alto", label: "Interesse alto", band: "high" },
  { key: "medio", label: "Médio", band: "medium" },
  { key: "baixo", label: "Baixo", band: "low" },
  { key: "sem-nota", label: "Sem nota" },
] as const;

type Row = Pick<Lead, "id" | "decision_maker_name" | "role" | "city" | "state" | "instagram_handle" | "opt_out"> & {
  company: string;
  learning: LeadLearningScore | null;
  queued: boolean;
};

export default async function LeadsPage({ searchParams }: { searchParams: Promise<{ interesse?: string }> }) {
  const { user, workspace, role } = await requireWorkspace();
  const wanted = (await searchParams).interesse;
  const filter = FILTERS.find((f) => f.key === wanted) ?? FILTERS[0];
  const band = "band" in filter ? filter.band : null;
  const rows = await userTx(user.id, (tx) => tx<Row[]>`
    select l.id, coalesce(l.trade_name, l.company_name) as company, l.decision_maker_name, l.role, l.city, l.state, l.instagram_handle, l.opt_out,
           to_jsonb(s) as learning,
           exists (select 1 from outbound_engine.scrape_jobs j where j.lead_id = l.id and j.kind = 'profile' and j.status in ('queued', 'running')) as queued
      from outbound_engine.leads l
      left join outbound_engine.lead_learning_scores s on s.lead_id = l.id
     where l.workspace_id = ${workspace.id}
       ${band ? tx`and s.band = ${band}` : filter.key === "sem-nota" ? tx`and s.score is null` : tx``}
     order by s.score desc nulls last, l.created_at desc
     limit 100`);
  const writable = canWrite(role);

  return (
    <div>
      <PageHeader
        title="Leads"
        description="Ordenados pela nota de interesse em cursos, de 0 a 100, a partir do Instagram, do LinkedIn e do Google."
        actions={
          <div className="flex items-center gap-4">
            <RealtimeRefresh topics={["leads"]} />
            {writable ? (
              <form action={evaluatePendingAction}>
                <SubmitButton variant="outline" pendingText="Enviando…">Avaliar 50 sem avaliação</SubmitButton>
              </form>
            ) : null}
          </div>
        }
      />
      <nav className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={f.key === "todos" ? "/leads" : `/leads?interesse=${f.key}`}
            className={cn("rounded-full border border-border px-3 py-1 text-xs", f.key === filter.key ? "bg-primary text-primary-foreground" : "bg-white hover:bg-muted")}
          >
            {f.label}
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">Nenhum lead aqui.</Card>
      ) : (
        <Card className="divide-y divide-border">
          {rows.map((r) => {
            const view = learningView(r.learning);
            return (
              <details key={r.id} className="group">
                <summary className="flex cursor-pointer items-center gap-4 px-5 py-3 hover:bg-muted/50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{r.company}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[r.decision_maker_name, r.role, [r.city, r.state].filter(Boolean).join(" / "), r.instagram_handle ? `@${r.instagram_handle}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {r.opt_out ? <Badge tone="danger">opt-out</Badge> : r.queued ? <Badge tone="info">na fila</Badge> : <LearningBadge view={view} />}
                </summary>
                <div className="grid gap-5 px-5 pb-5 pt-2 lg:grid-cols-2">
                  <div>{view ? <LearningSummary view={view} /> : <p className="text-sm text-muted-foreground">Este lead ainda não foi avaliado.</p>}</div>
                  {writable && !r.opt_out ? (
                    <EvaluateForm leadId={r.id} linkedinUrl={r.learning?.linkedin_url ?? null} linkedinText={r.learning?.linkedin_text ?? null} evaluated={Boolean(view)} />
                  ) : null}
                </div>
              </details>
            );
          })}
        </Card>
      )}
    </div>
  );
}
