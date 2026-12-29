/**
 * Operações de domínio compartilhadas entre o BFF (apps/web) e a instância
 * outbound-dispatcher. Sempre recebem uma transação já aberta (asUser/asService).
 */
import {
  CadenceRules,
  firstName,
  renderTemplate,
  signToken,
  transition,
  type CadenceAction,
  type CadenceEvent,
  type QueuePayload,
} from "@radar/shared";
import type { Tx } from "./client";
import type { Campaign, CampaignLead, ChannelPublic as Channel, Lead, TrojanAudit } from "./types";

/** Colunas de channels legíveis por `authenticated` (credentials_encrypted fica de fora). */
export const CHANNEL_PUBLIC_COLUMNS = [
  "id", "workspace_id", "type", "identifier", "display_name", "provider", "daily_limit", "sent_today",
  "warmup_stage", "warmup_auto", "warmup_target", "warmup_good_days", "warmup_checked_at", "health_score", "status", "paused_until", "consecutive_failures", "business_hours",
  "voice_clone_id", "dns_health", "last_sent_at", "created_at", "updated_at",
] as const;

export interface OpsConfig {
  /** URL pública do BFF (cards PNG, tracking). */
  appUrl: string;
  /** Segredo HMAC para URLs assinadas (OE_TRACKING_SECRET). */
  signingSecret: string;
}

export interface CampaignLeadBundle {
  cl: CampaignLead;
  lead: Lead;
  campaign: Campaign;
  audit: TrojanAudit | null;
}

export async function loadCampaignLead(tx: Tx, campaignLeadId: string, opts: { forUpdate?: boolean } = {}): Promise<CampaignLeadBundle | null> {
  const [cl] = opts.forUpdate
    ? await tx<CampaignLead[]>`select * from outbound_engine.campaign_leads where id = ${campaignLeadId} for update`
    : await tx<CampaignLead[]>`select * from outbound_engine.campaign_leads where id = ${campaignLeadId}`;
  if (!cl) return null;
  const [lead] = await tx<Lead[]>`select * from outbound_engine.leads where id = ${cl.lead_id}`;
  const [campaign] = await tx<Campaign[]>`select * from outbound_engine.campaigns where id = ${cl.campaign_id}`;
  const [audit] = cl.trojan_audit_id
    ? await tx<TrojanAudit[]>`select * from outbound_engine.trojan_audits where id = ${cl.trojan_audit_id}`
    : [];
  if (!lead || !campaign) return null;
  return { cl, lead, campaign, audit: audit ?? null };
}

export function parseRules(campaign: Pick<Campaign, "cadence_rules">): CadenceRules {
  const r = CadenceRules.safeParse(campaign.cadence_rules ?? {});
  return r.success ? r.data : CadenceRules.parse({});
}

export function leadVars(lead: Lead): Record<string, string> {
  return {
    first_name: firstName(lead.decision_maker_name) || "tudo bem",
    name: lead.decision_maker_name ?? "",
    company: lead.trade_name || lead.company_name,
    city: lead.city ?? "",
  };
}

export function trojanCardUrl(cfg: OpsConfig, auditId: string, workspaceId: string): string {
  const token = signToken({ a: auditId, w: workspaceId, exp: Math.floor(Date.now() / 1000) + 30 * 86_400 }, cfg.signingSecret);
  return `${cfg.appUrl.replace(/\/$/, "")}/api/og/trojan-card/${token}.png`;
}

/** Garante um canal ativo do tipo pedido para o lead (atribui e grava se faltar). */
async function pickChannel(tx: Tx, b: CampaignLeadBundle, kind: "whatsapp" | "email"): Promise<Channel | null> {
  const assigned = kind === "whatsapp" ? b.cl.assigned_wpp_channel_id : b.cl.assigned_email_channel_id;
  if (assigned) {
    const [c] = await tx<Channel[]>`select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels where id = ${assigned} and status <> 'disconnected'`;
    if (c) return c;
  }
  const types = kind === "whatsapp" ? ["whatsapp_unofficial", "whatsapp_official"] : ["email"];
  // Menos carregado primeiro: distribui leads entre chips/caixas.
  const [c] = await tx<Channel[]>`
    select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels
     where workspace_id = ${b.cl.workspace_id} and type = any(${types}::outbound_engine.channel_type[])
       and status = 'active'
     order by (sent_today::float / greatest(daily_limit, 1)) asc, health_score desc
     limit 1`;
  if (!c) return null;
  if (kind === "whatsapp") {
    await tx`update outbound_engine.campaign_leads set assigned_wpp_channel_id = ${c.id} where id = ${b.cl.id}`;
  } else {
    await tx`update outbound_engine.campaign_leads set assigned_email_channel_id = ${c.id} where id = ${b.cl.id}`;
  }
  return c;
}

export interface EnqueueResult {
  queued: boolean;
  reason?: string;
  jobId?: string;
}

async function insertJob(
  tx: Tx,
  b: CampaignLeadBundle,
  channel: Channel,
  payload: QueuePayload,
  key: string,
  opts: { priority?: number; scheduledFor?: Date } = {},
): Promise<EnqueueResult> {
  const rows = await tx<{ id: string }[]>`
    insert into outbound_engine.outbound_queue
      (workspace_id, campaign_lead_id, channel_id, channel_type, payload, priority, scheduled_for, idempotency_key)
    values (${b.cl.workspace_id}, ${b.cl.id}, ${channel.id}, ${channel.type}, ${tx.json(payload as never)},
            ${opts.priority ?? 100}, ${opts.scheduledFor ?? new Date()}, ${key})
    on conflict (idempotency_key) do nothing
    returning id`;
  return rows[0] ? { queued: true, jobId: rows[0].id } : { queued: false, reason: "duplicado" };
}

/**
 * Enfileira o passo `stepIndex` da cadência. No passo 0 de campanha com Cavalo de
 * Troia, usa os hook_bubbles da auditoria (sem link nem anexo no 1º toque).
 */
export async function enqueueCadenceStep(tx: Tx, b: CampaignLeadBundle, stepIndex: number): Promise<EnqueueResult> {
  if (b.lead.opt_out) return { queued: false, reason: "opt_out" };
  const rules = parseRules(b.campaign);
  const vars = leadVars(b.lead);
  const useTrojanHook = stepIndex === 0 && b.campaign.trojan_enabled && (b.audit?.hook_bubbles?.length ?? 0) > 0;
  const step = rules.steps[stepIndex];

  const wantsWpp = useTrojanHook ? true : step?.channel === "whatsapp";
  if (!useTrojanHook && !step) return { queued: false, reason: "sem_passo" };

  const canWpp = !!b.lead.whatsapp_e164 && b.lead.whatsapp_valid !== false;
  const canEmail = !!b.lead.email && b.lead.email_status !== "invalid";
  let kind: "whatsapp" | "email" | null = wantsWpp ? (canWpp ? "whatsapp" : canEmail ? "email" : null) : canEmail ? "email" : canWpp ? "whatsapp" : null;
  if (!kind) return { queued: false, reason: "sem_contato_valido" };

  let channel = await pickChannel(tx, b, kind);
  if (!channel) {
    const other = kind === "whatsapp" ? "email" : "whatsapp";
    if ((other === "email" && canEmail) || (other === "whatsapp" && canWpp)) {
      channel = await pickChannel(tx, b, other);
      kind = other;
    }
  }
  if (!channel) return { queued: false, reason: "sem_canal_ativo" };

  let bubbles: string[] = [];
  if (useTrojanHook) bubbles = b.audit!.hook_bubbles.map((t) => renderTemplate(t, vars));
  else if (step) bubbles = step.bubbles.map((t) => renderTemplate(t, vars)).filter(Boolean);

  const payload: QueuePayload = {
    bubbles,
    image_url: null,
    audio_url: null,
    email_subject: null,
    email_html: null,
    origin: useTrojanHook ? "trojan_hook" : "cadence_step",
    step_index: stepIndex,
  };
  if (kind === "email") {
    const subject = step?.email_subject ? renderTemplate(step.email_subject, vars) : `${vars.company}: uma observação rápida`;
    const body = step?.email_body ? renderTemplate(step.email_body, vars) : bubbles.join("\n\n");
    if (!body) return { queued: false, reason: "passo_sem_conteudo_para_email" };
    payload.email_subject = subject;
    payload.email_text = body;
    payload.bubbles = [];
  } else if (bubbles.length === 0) {
    return { queued: false, reason: "passo_sem_baloes" };
  }

  return insertJob(tx, b, channel, payload, `cl:${b.cl.id}:step:${stepIndex}`);
}

/** Etapa 2 do Cavalo de Troia: card PNG + delivery_bubbles, prioridade alta. */
export async function enqueueTrojanDelivery(tx: Tx, b: CampaignLeadBundle, cfg: OpsConfig): Promise<EnqueueResult> {
  if (!b.audit) return { queued: false, reason: "sem_auditoria" };
  if (b.audit.asset_delivered) return { queued: false, reason: "ja_entregue" };
  const channel = await pickChannel(tx, b, b.lead.whatsapp_e164 ? "whatsapp" : "email");
  if (!channel) return { queued: false, reason: "sem_canal_ativo" };
  const vars = leadVars(b.lead);
  const bubbles = (b.audit.delivery_bubbles ?? []).map((t) => renderTemplate(t, vars));
  const image = trojanCardUrl(cfg, b.audit.id, b.audit.workspace_id);
  const payload: QueuePayload =
    channel.type === "email"
      ? {
          bubbles: [],
          image_url: null,
          audio_url: null,
          email_subject: `Diagnóstico ${vars.company}`,
          email_html: null,
          email_text: `${bubbles.join("\n\n")}\n\n${image}`,
          origin: "trojan_delivery",
        }
      : { bubbles, image_url: image, audio_url: null, email_subject: null, email_html: null, origin: "trojan_delivery" };
  return insertJob(tx, b, channel, payload, `cl:${b.cl.id}:trojan_delivery`, { priority: 10 });
}

/** Resposta manual/IA a partir da Inbox: entra na mesma fila serializada. */
export async function enqueueReply(
  tx: Tx,
  b: CampaignLeadBundle,
  opts: { channelId: string; bubbles: string[]; emailSubject?: string; inReplyTo?: string | null; origin: "manual_reply" | "ai_reply"; key: string },
): Promise<EnqueueResult> {
  const [channel] = await tx<Channel[]>`select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels where id = ${opts.channelId}`;
  if (!channel) return { queued: false, reason: "canal_inexistente" };
  const payload: QueuePayload =
    channel.type === "email"
      ? {
          bubbles: [],
          image_url: null,
          audio_url: null,
          email_subject: opts.emailSubject ?? "Re:",
          email_html: null,
          email_text: opts.bubbles.join("\n\n"),
          in_reply_to: opts.inReplyTo ?? null,
          origin: opts.origin,
        }
      : { bubbles: opts.bubbles, image_url: null, audio_url: null, email_subject: null, email_html: null, origin: opts.origin };
  return insertJob(tx, b, channel, payload, opts.key, { priority: 5 });
}

export interface ApplyResult {
  actions: CadenceAction[];
  enqueued: EnqueueResult[];
}

/**
 * Aplica um evento à máquina de estados e executa as ações com efeito no banco
 * (enfileirar passo, entregar Troia, opt-out). `draft_reply` fica para o chamador
 * (precisa de IA).
 */
export async function applyCadenceEvent(tx: Tx, b: CampaignLeadBundle, ev: CadenceEvent, cfg: OpsConfig, now = new Date()): Promise<ApplyResult> {
  const rules = parseRules(b.campaign);
  const r = transition(
    { state: b.cl.state, currentStep: b.cl.current_step, nextActionAt: b.cl.next_action_at },
    ev,
    rules,
    now,
  );
  const nextAction = r.nextActionAt === undefined ? b.cl.next_action_at : r.nextActionAt;
  await tx`
    update outbound_engine.campaign_leads
       set state = ${r.state}, current_step = ${r.currentStep}, next_action_at = ${nextAction},
           last_event_at = ${now}
     where id = ${b.cl.id}`;
  b.cl = { ...b.cl, state: r.state, current_step: r.currentStep, next_action_at: nextAction };

  const enqueued: EnqueueResult[] = [];
  for (const a of r.actions) {
    if (a.type === "enqueue_step") enqueued.push(await enqueueCadenceStep(tx, b, a.stepIndex));
    if (a.type === "deliver_trojan") enqueued.push(await enqueueTrojanDelivery(tx, b, cfg));
    if (a.type === "mark_opt_out") {
      await tx`update outbound_engine.leads set opt_out = true where id = ${b.lead.id} and not opt_out`;
    }
  }
  return { actions: r.actions, enqueued };
}
