import type { Metadata } from "next";
import type { Lead, LeadLearningScore, TrojanAudit } from "@radar/db";
import { DetectedGap, renderTemplate } from "@radar/shared";
import { leadVars, trojanCardUrl } from "@radar/db";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { opsConfig } from "@/lib/env";
import { learningView } from "@/lib/learning-view";
import { ApprovalQueue, type ApprovalItem } from "./queue";

export const metadata: Metadata = { title: "Aprovações" };

export default async function ApprovalsPage() {
  const { user, workspace } = await requireWorkspace();
  const rows = await userTx(user.id, (tx) => tx<
    Array<{ id: string; campaign_name: string; trojan_enabled: boolean; first_step: unknown; lead: Lead; audit: TrojanAudit | null; learning: LeadLearningScore | null }>
  >`
    select cl.id, c.name as campaign_name, c.trojan_enabled, c.cadence_rules -> 'steps' -> 0 as first_step,
           to_jsonb(l) as lead, to_jsonb(a) as audit, to_jsonb(s) - 'sources' - 'linkedin_text' as learning
      from outbound_engine.campaign_leads cl
      join outbound_engine.campaigns c on c.id = cl.campaign_id
      join outbound_engine.leads l on l.id = cl.lead_id
      left join outbound_engine.trojan_audits a on a.id = cl.trojan_audit_id
      left join outbound_engine.lead_learning_scores s on s.lead_id = l.id
     where cl.workspace_id = ${workspace.id} and cl.state = 'pending_approval' and not l.opt_out
     order by cl.created_at
     limit 50`);

  const ops = opsConfig();
  const items: ApprovalItem[] = rows.map((r) => {
    const gaps = (r.audit?.detected_gaps ?? []).map((g) => DetectedGap.safeParse(g)).flatMap((x) => (x.success ? [x.data] : []));
    const step = (r.first_step ?? {}) as { bubbles?: string[] };
    return {
      id: r.id,
      campaign: r.campaign_name,
      lead: {
        company: r.lead.trade_name || r.lead.company_name,
        decisionMaker: r.lead.decision_maker_name,
        role: r.lead.role,
        city: [r.lead.city, r.lead.state].filter(Boolean).join(" / "),
        cnpj: r.lead.cnpj,
        whatsapp: r.lead.whatsapp_e164,
        whatsappValid: r.lead.whatsapp_valid,
        email: r.lead.email,
        emailStatus: r.lead.email_status,
        website: r.lead.website_url,
        instagram: r.lead.instagram_handle,
        source: r.lead.phone_source,
        enrichment: r.lead.enrichment_data,
      },
      learning: learningView(r.learning),
      gaps,
      evidence: r.audit?.raw_evidence ?? null,
      // caminho relativo: o preview funciona em qualquer host, o lead recebe a URL absoluta
      cardUrl: r.audit && r.trojan_enabled && gaps.length ? new URL(trojanCardUrl(ops, r.audit.id, workspace.id)).pathname : null,
      bubbles: (r.audit && r.trojan_enabled && r.audit.hook_bubbles.length ? r.audit.hook_bubbles : (step.bubbles ?? [])).map((b) =>
        renderTemplate(b, leadVars(r.lead)),
      ),
    };
  });

  return (
    <div>
      <PageHeader
        title="Aprovações"
        description="Revise cada lead antes do primeiro toque. Enter aprova e enfileira, E edita os balões, Backspace pula."
        actions={<RealtimeRefresh topics={["approvals"]} />}
      />
      <ApprovalQueue items={items} />
    </div>
  );
}
