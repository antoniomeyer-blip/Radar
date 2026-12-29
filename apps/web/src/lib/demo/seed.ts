import "server-only";
import { randomUUID } from "node:crypto";
import type { Tx } from "@radar/db";
import { scoreLearning, type LearningSignal, type LearningSource } from "@radar/shared";
import { DEMO_CAMPAIGNS, DEMO_LEADS, type DemoLead } from "./data";

const MIN = 60_000;
const DAY = 86_400_000;
const ALWAYS_OPEN = {
  tz: "America/Sao_Paulo",
  days: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["00:00", "23:59"]]])),
  holidays: [],
};

const slugify = (s: string) => s.normalize("NFD").replace(/[^\w\s]/g, "").trim().toLowerCase().replace(/\s+/g, "");

function learning(l: DemoLead, now: Date) {
  if (!l.signals) return null;
  const signals: LearningSignal[] = l.signals.map(([kind, source, monthsAgo, text, theme]) => ({
    kind, source, theme: theme ?? "personal", quote: text, fact: text, explicit: true,
    date: new Date(now.getTime() - monthsAgo * 30 * DAY).toISOString().slice(0, 10), url: null,
  }));
  const read: LearningSource[] = ["instagram", "linkedin", "google"];
  const s = scoreLearning(signals, read, now);
  const sources = Object.fromEntries(read.map((r) => [r, { status: "read", items: r === "instagram" ? 12 : r === "linkedin" ? 4 : 1, note: null }]));
  return { signals, sources, ...s };
}

/**
 * Cria (ou recria do zero) a área de demonstração do usuário. Só apaga a área marcada
 * com settings.demo criada por ele. Canais "simulator"/sem credencial: nada sai para a rede.
 */
export async function seedDemo(tx: Tx, userId: string, now = new Date()): Promise<string> {
  const ago = (min: number) => new Date(now.getTime() - min * MIN);
  await tx`delete from outbound_engine.workspaces where created_by = ${userId} and settings @> ${tx.json({ demo: true })}`;
  // O gatilho do banco já inclui o criador como owner.
  const [w] = await tx<{ id: string }[]>`
    insert into outbound_engine.workspaces (name, slug, settings, created_by)
    values ('Demonstração', ${`demo-${userId.slice(0, 8)}`}, ${tx.json({ demo: true })}, ${userId}) returning id`;
  const ws = w!.id;

  const channels = [
    { type: "whatsapp_unofficial", identifier: "+550000000001", display_name: "Chip comercial 1", provider: "simulator", daily_limit: 60, sent_today: 34, warmup_stage: 8, health_score: 97, status: "active", dns: {} },
    { type: "whatsapp_unofficial", identifier: "+550000000002", display_name: "Chip comercial 2", provider: "simulator", daily_limit: 40, sent_today: 12, warmup_stage: 4, health_score: 71, status: "paused_risk", dns: {} },
    { type: "email", identifier: "contato@radar-demo.example", display_name: "Caixa comercial", provider: "smtp_resend", daily_limit: 80, sent_today: 21, warmup_stage: 6, health_score: 94, status: "active", dns: { spf: "ok", dkim: "ok", dmarc: "warn" } },
  ].map(({ dns, ...c }) => ({ ...c, id: randomUUID(), workspace_id: ws, business_hours: tx.json(ALWAYS_OPEN), dns_health: tx.json(dns), last_sent_at: ago(25) }));
  await tx`insert into outbound_engine.channels ${tx(channels)}`;
  const [chip1, chip2, mailbox] = channels as [(typeof channels)[0], (typeof channels)[0], (typeof channels)[0]];
  await tx`
    insert into outbound_engine.channel_alerts (workspace_id, channel_id, kind, details, created_at)
    values (${ws}, ${chip2.id}, 'wpp_failure_breaker', ${tx.json({ falhas_seguidas: 3, limite_anterior: 80, limite_novo: 40 })}, ${ago(95)})`;

  const campaigns = DEMO_CAMPAIGNS.map((c) => ({
    id: randomUUID(), workspace_id: ws, name: c.name, status: c.status, trojan_enabled: c.trojan, created_by: userId, created_at: ago(c.daysAgo * 1440),
    icp_config: tx.json({ search_terms: [c.term], cities: [c.city], state: c.uf }),
    offer_context: "Treinamento de comunicação e liderança para donos de pequenos negócios.",
    cadence_rules: tx.json({ steps: [{ channel: "whatsapp", delay_h: 0, bubbles: ["Oi, {{first_name}}! Vi um detalhe no site da {{company}} e posso te mostrar. Quer ver?"] }] }),
  }));
  await tx`insert into outbound_engine.campaigns ${tx(campaigns)}`;

  const all = DEMO_LEADS.map((l, i) => {
    const slug = slugify(l.company);
    const createdAt = ago((8 - (i % 5)) * 1440 - i * 7);
    return { l, i, slug, createdAt, id: randomUUID(), clId: randomUUID(), auditId: l.gaps ? randomUUID() : null, score: learning(l, now), campaign: campaigns[l.campaign]! };
  });
  await tx`insert into outbound_engine.leads ${tx(all.map(({ l, i, slug, id, createdAt }) => ({
    id, workspace_id: ws, company_name: l.company, decision_maker_name: l.person, role: l.role, city: l.city, state: l.uf,
    email: `contato@${slug}.example`, email_status: "valid", whatsapp_e164: `+5500900000${String(i + 1).padStart(3, "0")}`, whatsapp_valid: true, whatsapp_checked_at: now,
    phone_source: "google_maps", website_url: `https://${slug}.example`, instagram_handle: `${slug}.demo`, enrichment_data: tx.json({ demo: true }),
    opt_out: l.state === "opted_out", opt_out_at: l.state === "opted_out" ? now : null, created_at: createdAt,
  })))}`;

  const audited = all.filter((a) => a.auditId);
  await tx`insert into outbound_engine.trojan_audits ${tx(audited.map(({ l, id, auditId, campaign, slug, createdAt }) => ({
    id: auditId!, workspace_id: ws, lead_id: id, campaign_id: campaign.id, audit_type: "broken_funnel", created_at: createdAt,
    raw_evidence: tx.json({ demo: true, site: `https://${slug}.example`, achados: l.gaps!.map((g) => g.evidence_ref) }),
    detected_gaps: tx.json(l.gaps as never), hook_bubbles: tx.json(l.hook ?? []),
    delivery_bubbles: tx.json(["Aqui está o que encontrei.", "Se quiser, te explico em 5 minutos como resolver."]),
  })))}`;

  await tx`insert into outbound_engine.campaign_leads ${tx(all.map(({ l, id, clId, auditId, campaign, createdAt }) => ({
    id: clId, workspace_id: ws, campaign_id: campaign.id, lead_id: id, trojan_audit_id: auditId, assigned_wpp_channel_id: l.chat ? chip1.id : null,
    state: l.state, intent_classification: l.intent ?? null, intent_confidence: l.confidence ?? null, context_summary: l.context ?? null, created_at: createdAt,
  })))}`;

  await tx`insert into outbound_engine.lead_learning_scores ${tx(all.flatMap(({ l, id, score }) => score ? [{
    lead_id: id, workspace_id: ws, status: "scored", score: score.score, history_score: score.history, intent_score: score.intent, band: score.band,
    confidence: score.confidence, summary: l.summary ?? null, signals: tx.json(score.signals as never), sources: tx.json(score.sources), model_meta: tx.json({ demo: true }),
    collected_at: now, scored_at: now,
  }] : []))}`;

  const messages = all.flatMap(({ l, id, clId }) => (l.chat ?? []).map(([who, min, text]) => ({
    id: randomUUID(), workspace_id: ws, lead_id: id, campaign_lead_id: clId, channel_id: chip1.id, direction: who === "lead" ? "inbound" : "outbound",
    kind: "wpp_text", subject: null as string | null, body_text: text, is_ai_draft: who === "ia", occurred_at: ago(min),
  })));
  // Um e-mail antes da conversa, para a linha do tempo mostrar os dois canais.
  const emails = all.filter((a) => a.l.chat).map(({ l, id, clId }) => ({
    id: randomUUID(), workspace_id: ws, lead_id: id, campaign_lead_id: clId, channel_id: mailbox.id, direction: "outbound", kind: "email",
    subject: `${l.company}: uma observação rápida` as string | null, body_text: `Olá, ${l.person}! Encontrei um detalhe no site da ${l.company} que pode estar custando contatos. Posso te mostrar?`,
    is_ai_draft: false, occurred_at: ago(l.chat![0]![1] + 5 * 60),
  }));
  await tx`insert into outbound_engine.messages ${tx([...emails, ...messages])}`;

  const event = (m: (typeof messages)[number], type: string, delayMin: number) => ({
    workspace_id: ws, lead_id: m.lead_id, campaign_lead_id: m.campaign_lead_id, message_id: m.id, channel_id: m.channel_id, event_type: type,
    occurred_at: new Date(Math.min(now.getTime(), m.occurred_at.getTime() + delayMin * MIN)),
  });
  const sent = messages.filter((m) => m.direction === "outbound" && !m.is_ai_draft);
  await tx`insert into outbound_engine.lead_events ${tx([
    ...emails.flatMap((m, i) => [event(m, "email_sent", 0), event(m, "email_delivered", 1), ...(i % 5 < 3 ? [event(m, "email_opened", 90)] : [])]),
    ...sent.flatMap((m, i) => [event(m, "wpp_sent", 0), event(m, "wpp_delivered", 1), ...(i % 6 ? [event(m, "wpp_read", 12)] : [])]),
  ])}`;

  // "Enviados (24 h)" na Saúde: só linhas já concluídas, nada pendente para o disparador.
  const contacted = all.filter((a) => a.l.chat && a.l.state !== "opted_out");
  await tx`insert into outbound_engine.outbound_queue ${tx(contacted.map(({ clId }, i) => ({
    workspace_id: ws, campaign_lead_id: clId, channel_id: chip1.id, channel_type: "whatsapp_unofficial", status: "sent", attempts: 1,
    payload: tx.json({ bubbles: [] }), idempotency_key: `demo:${ws}:${i}`, scheduled_for: ago(60 + i * 20), sent_at: ago(59 + i * 20),
  })))}`;

  await tx`insert into outbound_engine.scrape_jobs ${tx([
    ...campaigns.map((c, i) => ({
      workspace_id: ws, campaign_id: c.id, lead_id: null as string | null, kind: "collect", status: "done", created_by: userId,
      input: tx.json({ demo: true }), result: tx.json({ leads_found: DEMO_CAMPAIGNS[i]!.found, leads_kept: DEMO_CAMPAIGNS[i]!.kept }), finished_at: now as Date | null,
    })),
    // O worker desenha o card de verdade a partir dos gargalos fictícios.
    ...audited.map((a) => ({
      workspace_id: ws, campaign_id: a.campaign.id, lead_id: a.id as string | null, kind: "card", status: "queued", created_by: userId,
      input: tx.json({ audit_id: a.auditId }), result: tx.json({}), finished_at: null as Date | null,
    })),
  ])}`;
  return ws;
}
