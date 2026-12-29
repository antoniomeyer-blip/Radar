import "server-only";
import {
  applyCadenceEvent,
  CHANNEL_PUBLIC_COLUMNS,
  loadCampaignLead,
  type ChannelPublic,
  type Lead,
  type Message,
  type Tx,
  type VoiceProfile,
} from "@radar/db";
import { ToneRules, type Intent } from "@radar/shared";
import { aiEnabled } from "../ai/client";
import { classifyIntent } from "../ai/intent-classifier";
import { draftReply } from "../ai/voice-cloner";
import { serviceTx } from "../db";
import { opsConfig } from "../env";

/**
 * Cadência Líquida do lado do BFF: tudo que nasce de webhook (resposta, abertura,
 * clique, bounce) passa por aqui. Os passos agendados ficam com o dispatcher.
 */

export interface InboundInput {
  channel: Pick<ChannelPublic, "id" | "workspace_id" | "type">;
  from: { e164?: string | null; email?: string | null };
  text: string;
  subject?: string | null;
  html?: string | null;
  providerMessageId?: string | null;
  /** E-mail: In-Reply-To / References; WhatsApp: jid */
  inReplyTo?: string[];
  threadRef?: string | null;
  kind: Message["kind"];
  mediaUrl?: string | null;
  occurredAt?: Date;
}

export interface InboundStored {
  messageId: string;
  campaignLeadId: string | null;
  leadId: string;
}

/**
 * Grava a mensagem recebida. O trigger tg_inbound_cancels_queue cancela na hora
 * todos os jobs `queued` do lead. Retorna null se o remetente não é lead conhecido
 * ou se a mensagem já foi processada (webhook repetido).
 */
export async function storeInbound(input: InboundInput): Promise<InboundStored | null> {
  return serviceTx(async (tx) => {
    const ws = input.channel.workspace_id;
    const [lead] = input.from.e164
      ? await tx<Lead[]>`select * from outbound_engine.leads where workspace_id = ${ws} and whatsapp_e164 = ${input.from.e164}`
      : input.from.email
        ? await tx<Lead[]>`select * from outbound_engine.leads where workspace_id = ${ws} and email = ${input.from.email.toLowerCase()}`
        : [];
    if (!lead) return null;

    let campaignLeadId: string | null = null;
    if (input.inReplyTo?.length) {
      const [m] = await tx<{ campaign_lead_id: string | null }[]>`
        select campaign_lead_id from outbound_engine.messages
         where workspace_id = ${ws} and thread_ref = any(${input.inReplyTo}::text[]) and campaign_lead_id is not null
         order by occurred_at desc limit 1`;
      campaignLeadId = m?.campaign_lead_id ?? null;
    }
    if (!campaignLeadId) {
      const [cl] = await tx<{ id: string }[]>`
        select id from outbound_engine.campaign_leads
         where workspace_id = ${ws} and lead_id = ${lead.id}
         order by (state in ('completed','opted_out')), coalesce(last_event_at, updated_at) desc limit 1`;
      campaignLeadId = cl?.id ?? null;
    }

    const rows = await tx<{ id: string }[]>`
      insert into outbound_engine.messages
        (workspace_id, lead_id, campaign_lead_id, channel_id, direction, kind, subject, body_text, body_html, media_url,
         provider_message_id, thread_ref, occurred_at)
      values (${ws}, ${lead.id}, ${campaignLeadId}, ${input.channel.id}, 'inbound', ${input.kind}, ${input.subject ?? null},
              ${input.text}, ${input.html ?? null}, ${input.mediaUrl ?? null}, ${input.providerMessageId ?? null},
              ${input.threadRef ?? null}, ${input.occurredAt ?? new Date()})
      on conflict (channel_id, provider_message_id) where provider_message_id is not null do nothing
      returning id`;
    const messageId = rows[0]?.id;
    if (!messageId) return null;

    await tx`
      insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, message_id, channel_id, event_type, metadata)
      values (${ws}, ${lead.id}, ${campaignLeadId}, ${messageId}, ${input.channel.id},
              ${input.channel.type === "email" ? "email_replied" : "wpp_replied"}, ${tx.json({})})`;
    return { messageId, campaignLeadId, leadId: lead.id };
  });
}

/**
 * Depois da resposta HTTP (via after()): triagem de intenção (Haiku), transição da
 * cadência (opt-out automático, entrega do Cavalo de Troia) e rascunho na Inbox.
 */
export async function triageInbound(stored: InboundStored, text: string): Promise<void> {
  if (!stored.campaignLeadId) return;
  const ctx = await serviceTx(async (tx) => {
    const b = await loadCampaignLead(tx, stored.campaignLeadId!);
    if (!b) return null;
    const history = await tx<{ direction: "inbound" | "outbound"; text: string }[]>`
      select direction, coalesce(body_text, subject, '') as text from outbound_engine.messages
       where campaign_lead_id = ${b.cl.id} and not is_ai_draft order by occurred_at desc limit 16`;
    return { b, history: history.reverse() };
  });
  if (!ctx) return;

  let intent: Intent;
  let confidence = 0.5;
  let summary: string | null = null;
  if (aiEnabled()) {
    const r = await classifyIntent({ lastMessage: text, history: ctx.history, awaitingPermission: ctx.b.cl.state === "awaiting_permission" });
    intent = r.intent;
    confidence = r.confidence;
    summary = r.summary;
  } else {
    // Sem IA configurada: só o opt-out determinístico; o resto vai para humano.
    intent = /\b(sair|remover|pare|para de|spam|não (me )?mande|stop)\b/i.test(text) ? "opt_out" : "hot";
  }

  const result = await serviceTx(async (tx) => {
    const b = await loadCampaignLead(tx, stored.campaignLeadId!, { forUpdate: true });
    if (!b) return null;
    await tx`
      update outbound_engine.campaign_leads
         set intent_classification = ${intent}, intent_confidence = ${confidence},
             context_summary = coalesce(${summary}, context_summary)
       where id = ${b.cl.id}`;
    const applied = await applyCadenceEvent(tx, b, { type: "inbound", intent }, opsConfig());
    if (intent === "opt_out") {
      await tx`
        insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, event_type, metadata)
        values (${b.cl.workspace_id}, ${b.lead.id}, ${b.cl.id}, 'opt_out', ${tx.json({ source: "inbound_reply" })})`;
    }
    return { b, applied };
  });
  if (!result) return;
  if (result.applied.actions.some((a) => a.type === "draft_reply") && aiEnabled()) {
    await createDraft(stored.campaignLeadId, intent).catch((err: unknown) => console.error("draft falhou", err));
  }
}

/** Gera e grava um rascunho (is_ai_draft) da próxima resposta no estilo do vendedor. */
export async function createDraft(campaignLeadId: string, intent: string | null): Promise<string | null> {
  const ctx = await serviceTx(async (tx: Tx) => {
    const b = await loadCampaignLead(tx, campaignLeadId);
    if (!b) return null;
    const history = await tx<{ direction: "inbound" | "outbound"; text: string; channel_id: string | null; thread_ref: string | null }[]>`
      select direction, coalesce(body_text, subject, '') as text, channel_id, thread_ref from outbound_engine.messages
       where campaign_lead_id = ${b.cl.id} and not is_ai_draft order by occurred_at desc limit 16`;
    const lastInbound = history.find((h) => h.direction === "inbound");
    const [channel] = lastInbound?.channel_id
      ? await tx<ChannelPublic[]>`select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels where id = ${lastInbound.channel_id}`
      : [];
    const voiceId = channel?.voice_clone_id ?? b.campaign.voice_profile_id;
    const [voice] = voiceId ? await tx<VoiceProfile[]>`select * from outbound_engine.voice_profiles where id = ${voiceId}` : [];
    return { b, history: history.reverse(), channel, voice, lastInbound };
  });
  if (!ctx || !ctx.channel) return null;
  const tone = ctx.voice ? ToneRules.safeParse(ctx.voice.tone_rules) : null;
  const draft = await draftReply({
    tone: tone?.success ? tone.data : null,
    offerContext: ctx.b.campaign.offer_context,
    intent,
    history: ctx.history,
    channel: ctx.channel.type === "email" ? "email" : "whatsapp",
    company: ctx.b.lead.trade_name || ctx.b.lead.company_name,
  });
  return serviceTx(async (tx) => {
    // Um rascunho vivo por conversa.
    await tx`delete from outbound_engine.messages where campaign_lead_id = ${campaignLeadId} and is_ai_draft`;
    const [row] = await tx<{ id: string }[]>`
      insert into outbound_engine.messages
        (workspace_id, lead_id, campaign_lead_id, channel_id, direction, kind, subject, body_text, is_ai_draft, thread_ref)
      values (${ctx.b.cl.workspace_id}, ${ctx.b.lead.id}, ${campaignLeadId}, ${ctx.channel!.id}, 'outbound',
              ${ctx.channel!.type === "email" ? "email" : "wpp_text"}, ${draft.email_subject}, ${draft.bubbles.join("\n\n")}, true,
              ${ctx.lastInbound?.thread_ref ?? null})
      returning id`;
    return row?.id ?? null;
  });
}

/** Abertura / clique: conta, registra e antecipa o próximo passo (horário comercial no dispatcher). */
export async function recordEngagement(opts: {
  messageId: string;
  kind: "email_opened" | "link_clicked";
  metadata: Record<string, string | null>;
  dedupeKey: string;
}): Promise<void> {
  await serviceTx(async (tx) => {
    const [m] = await tx<Message[]>`select * from outbound_engine.messages where id = ${opts.messageId}`;
    if (!m) return;
    const inserted = await tx<{ id: string }[]>`
      insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, message_id, channel_id, event_type, metadata, dedupe_key)
      values (${m.workspace_id}, ${m.lead_id}, ${m.campaign_lead_id}, ${m.id}, ${m.channel_id}, ${opts.kind}, ${tx.json(opts.metadata)}, ${opts.dedupeKey})
      on conflict (dedupe_key) do nothing returning id`;
    if (!inserted.length || !m.campaign_lead_id) return;
    let openCount = 0;
    if (opts.kind === "email_opened") {
      const [r] = await tx<{ email_open_count: number }[]>`
        update outbound_engine.campaign_leads set email_open_count = email_open_count + 1, last_event_at = now()
         where id = ${m.campaign_lead_id} returning email_open_count`;
      openCount = r?.email_open_count ?? 0;
    }
    const b = await loadCampaignLead(tx, m.campaign_lead_id, { forUpdate: true });
    if (b) await applyCadenceEvent(tx, b, { type: "engagement", kind: opts.kind, openCount }, opsConfig());
  });
}
