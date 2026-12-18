import "server-only";
import type { Campaign, Lead, TrojanAudit, VoiceProfile } from "@radar/db";
import { ToneRules } from "@radar/shared";
import { aiEnabled } from "../ai/client";
import { analyzeTrojan } from "../ai/trojan-analyzer";
import { serviceTx } from "../db";

export type AnalyzeOutcome =
  | { status: "ready"; campaignLeadId: string; gaps: number }
  | { status: "discarded"; reason: string }
  | { status: "skipped"; reason: string };

/**
 * Etapa 1 do Cavalo de Troia: evidências do scraper → 2 gargalos factuais +
 * hook_bubbles + delivery_bubbles → campaign_lead em pending_approval (/approvals).
 */
export async function analyzeAudit(auditId: string): Promise<AnalyzeOutcome> {
  if (!aiEnabled()) return { status: "skipped", reason: "ANTHROPIC_API_KEY ausente" };
  const ctx = await serviceTx(async (tx) => {
    const [audit] = await tx<TrojanAudit[]>`select * from outbound_engine.trojan_audits where id = ${auditId}`;
    if (!audit) return null;
    const [lead] = await tx<Lead[]>`select * from outbound_engine.leads where id = ${audit.lead_id}`;
    const [campaign] = audit.campaign_id ? await tx<Campaign[]>`select * from outbound_engine.campaigns where id = ${audit.campaign_id}` : [];
    const [voice] = campaign?.voice_profile_id ? await tx<VoiceProfile[]>`select * from outbound_engine.voice_profiles where id = ${campaign.voice_profile_id}` : [];
    const [shot] = await tx<{ content: Uint8Array }[]>`
      select content from outbound_engine.assets where workspace_id = ${audit.workspace_id} and lead_id = ${audit.lead_id}
         and kind = 'mobile_screenshot' and mime_type = 'image/png' order by created_at desc limit 1`;
    return { audit, lead, campaign, voice, shot };
  });
  if (!ctx?.lead) return { status: "skipped", reason: "auditoria ou lead não encontrado" };
  if (ctx.lead.opt_out) return { status: "discarded", reason: "lead com opt-out" };

  const tone = ctx.voice ? ToneRules.safeParse(ctx.voice.tone_rules) : null;
  const { analysis, meta } = await analyzeTrojan({
    company: ctx.lead.trade_name || ctx.lead.company_name,
    decisionMaker: ctx.lead.decision_maker_name,
    city: ctx.lead.city,
    offerContext: ctx.campaign?.offer_context ?? null,
    rawEvidence: ctx.audit.raw_evidence,
    screenshotPng: ctx.shot ? Buffer.from(ctx.shot.content) : null,
    tone: tone?.success ? tone.data : null,
  });

  const lead = ctx.lead;
  return serviceTx(async (tx) => {
    await tx`
      update outbound_engine.trojan_audits
         set audit_type = ${analysis.audit_type}, detected_gaps = ${tx.json(analysis.gaps as never)},
             hook_bubbles = ${tx.json(analysis.hook_bubbles)}, delivery_bubbles = ${tx.json(analysis.delivery_bubbles)},
             model_meta = ${tx.json({ ...meta, insufficient_evidence_reason: analysis.insufficient_evidence_reason } as never)}
       where id = ${auditId}`;
    if (!ctx.campaign) return { status: "skipped", reason: "auditoria sem campanha" } as const;
    if (analysis.gaps.length === 0) {
      return { status: "discarded", reason: analysis.insufficient_evidence_reason ?? "nenhum gargalo verificável" } as const;
    }
    // o card PNG é desenhado pelo scraper-worker (Chromium), fora do limite de CPU do app
    await tx`
      insert into outbound_engine.scrape_jobs (workspace_id, campaign_id, lead_id, kind, input)
      values (${ctx.audit.workspace_id}, ${ctx.campaign.id}, ${lead.id}, 'card', ${tx.json({ audit_id: auditId })})`;
    const [cl] = await tx<{ id: string }[]>`
      insert into outbound_engine.campaign_leads (workspace_id, campaign_id, lead_id, trojan_audit_id, state)
      values (${ctx.audit.workspace_id}, ${ctx.campaign.id}, ${lead.id}, ${auditId}, 'pending_approval')
      on conflict (campaign_id, lead_id) do update set trojan_audit_id = excluded.trojan_audit_id
      returning id`;
    return { status: "ready", campaignLeadId: cl!.id, gaps: analysis.gaps.length } as const;
  });
}
