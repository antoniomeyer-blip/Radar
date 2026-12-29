import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { timeAgo } from "@/lib/utils";
import { setCampaignStatusAction } from "./actions";

export const metadata: Metadata = { title: "Campanhas" };

interface Row {
  id: string;
  name: string;
  status: string;
  trojan_enabled: boolean;
  created_at: Date;
  pending: number;
  active: number;
  replied: number;
  opted_out: number;
  job_status: string | null;
  job_result: { leads_found?: number; leads_kept?: number; audited?: number; discarded?: Record<string, number> } | null;
  job_error: string | null;
}

const STATUS: Record<string, { label: string; tone: "ok" | "warn" | "neutral" | "info" }> = {
  active: { label: "ativa", tone: "ok" },
  paused: { label: "pausada", tone: "warn" },
  draft: { label: "rascunho", tone: "neutral" },
  completed: { label: "concluída", tone: "info" },
  archived: { label: "arquivada", tone: "neutral" },
};

export default async function CampaignsPage() {
  const { user, workspace } = await requireWorkspace();
  const rows = await userTx(user.id, (tx) => tx<Row[]>`
    select c.id, c.name, c.status, c.trojan_enabled, c.created_at,
           count(cl.*) filter (where cl.state = 'pending_approval')::int as pending,
           count(cl.*) filter (where cl.state in ('scheduled','waiting_event','awaiting_permission'))::int as active,
           count(cl.*) filter (where cl.state in ('replied_ai','replied_human'))::int as replied,
           count(cl.*) filter (where cl.state = 'opted_out')::int as opted_out,
           j.status::text as job_status, j.result as job_result, j.error as job_error
      from outbound_engine.campaigns c
      left join outbound_engine.campaign_leads cl on cl.campaign_id = c.id
      left join lateral (select status, result, error from outbound_engine.scrape_jobs
                          where campaign_id = c.id and kind = 'collect' order by created_at desc limit 1) j on true
     where c.workspace_id = ${workspace.id}
     group by c.id, j.status, j.result, j.error
     order by c.created_at desc`);

  return (
    <div>
      <PageHeader
        title="Campanhas"
        actions={
          <div className="flex items-center gap-4">
            <RealtimeRefresh topics={["approvals"]} />
            <Link href="/campaigns/new" className={buttonVariants()}>
              <Plus className="h-4 w-4" /> Nova campanha
            </Link>
          </div>
        }
      />
      {rows.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">Nenhuma campanha ainda.</Card>
      ) : (
        <Card>
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-5 py-3 font-medium">Campanha</th>
                <th className="px-3 py-3 font-medium">Captação</th>
                <th className="px-3 py-3 text-right font-medium">Aprovar</th>
                <th className="px-3 py-3 text-right font-medium">Em cadência</th>
                <th className="px-3 py-3 text-right font-medium">Responderam</th>
                <th className="px-3 py-3 text-right font-medium">Opt-out</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = STATUS[r.status] ?? { label: r.status, tone: "neutral" as const };
                return (
                  <tr key={r.id} className="border-b border-border last:border-0">
                    <td className="px-5 py-3">
                      <div className="font-medium">{r.name}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                        <Badge tone={s.tone}>{s.label}</Badge>
                        {r.trojan_enabled ? <Badge tone="info">Cavalo de Troia</Badge> : null}
                        <span>{timeAgo(r.created_at)}</span>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs">
                      {r.job_status ? (
                        <>
                          <Badge tone={r.job_status === "done" ? "ok" : r.job_status === "failed" ? "danger" : "info"}>{r.job_status}</Badge>
                          {r.job_result?.leads_found != null ? (
                            <div className="mt-1 text-muted-foreground">
                              {r.job_result.leads_kept ?? 0} de {r.job_result.leads_found} leads mantidos
                            </div>
                          ) : null}
                          {r.job_error ? <div className="mt-1 max-w-56 truncate text-danger" title={r.job_error}>{r.job_error}</div> : null}
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{r.pending}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{r.active}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{r.replied}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{r.opted_out}</td>
                    <td className="px-5 py-3 text-right">
                      <form action={setCampaignStatusAction} className="inline">
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="status" value={r.status === "active" ? "paused" : "active"} />
                        <button className="text-xs text-accent hover:underline">{r.status === "active" ? "Pausar" : "Ativar"}</button>
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
