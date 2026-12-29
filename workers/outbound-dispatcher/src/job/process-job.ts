import { asService, applyCadenceEvent, loadCampaignLead, type Channel, type Db, type Lead, type OpsConfig, type OutboundJob, type Tx } from "@radar/db";
import {
  createEmailProvider,
  createWhatsAppProvider,
  ProviderError,
  type EmailCredentials,
  type EmailEnv,
  type EmailProvider,
  type WhatsAppCredentials,
  type WhatsAppProvider,
} from "@radar/providers";
import {
  composingMs,
  decryptJson,
  instrumentEmailHtml,
  isWithinBusinessHours,
  nextSendSlot,
  QueuePayload,
  randomBetween,
  sleep,
  textToHtml,
  unsubscribeUrl,
  type ComposingConfig,
} from "@radar/shared";
import type { Logger } from "../logger";
import { tripWhatsappBreakerIfNeeded } from "../circuit-breaker/whatsapp";

export interface ProcessDeps {
  db: Db;
  log: Logger;
  credentialsKey: Buffer;
  ops: OpsConfig;
  emailEnv: EmailEnv;
  composing: ComposingConfig;
  /** Injetáveis para teste. */
  makeWhatsApp?: (creds: WhatsAppCredentials, channel: Channel) => WhatsAppProvider;
  makeEmail?: (creds: EmailCredentials, channel: Channel) => EmailProvider;
  now?: () => Date;
  sleepFn?: (ms: number) => Promise<void>;
  rand?: () => number;
}

export type JobOutcome = "sent" | "rescheduled" | "retry" | "failed" | "cancelled";

/** WhatsApp não verificado há mais de 30 dias é checado de novo antes do envio. */
const WPP_CHECK_TTL_MS = 30 * 86_400_000;

export async function processJob(job: OutboundJob, deps: ProcessDeps): Promise<JobOutcome> {
  const now = deps.now?.() ?? new Date();
  const wait = deps.sleepFn ?? ((ms: number) => sleep(ms));
  const log = deps.log.child({ job: job.id, channel: job.channel_id, campaign_lead: job.campaign_lead_id });

  const ctx = await asService(deps.db, async (tx) => {
    const [channel] = await tx<Channel[]>`select * from outbound_engine.channels where id = ${job.channel_id}`;
    const bundle = job.campaign_lead_id ? await loadCampaignLead(tx, job.campaign_lead_id) : null;
    return { channel, bundle };
  });
  const { channel, bundle } = ctx;
  if (!channel) return finish(deps, job, "cancelled", { reason: "canal_removido" });
  if (!bundle) return finish(deps, job, "cancelled", { reason: "campaign_lead_removido" });
  const lead = bundle.lead;

  if (lead.opt_out) return finish(deps, job, "cancelled", { reason: "opt_out" });
  if (["opted_out", "completed"].includes(bundle.cl.state) && job.payload.origin === "cadence_step") {
    return finish(deps, job, "cancelled", { reason: `estado_${bundle.cl.state}` });
  }

  // 1) Horário comercial do canal: fora dele, volta para a fila no próximo dia útil 08:30–09:30.
  if (!isWithinBusinessHours(now, channel.business_hours)) {
    const slot = nextSendSlot(now, channel.business_hours, { rand: deps.rand });
    await asService(deps.db, (tx) => tx`
      update outbound_engine.outbound_queue
         set status = 'queued', scheduled_for = ${slot}, locked_by = null, locked_at = null,
             attempts = greatest(attempts - 1, 0)
       where id = ${job.id}`);
    log.info({ slot }, "fora do horário comercial: reagendado");
    return "rescheduled";
  }

  const payload = QueuePayload.parse(job.payload);
  try {
    if (channel.type === "email") {
      await sendEmail(job, payload, channel, lead, deps);
    } else {
      const proceed = await sendWhatsApp(job, payload, channel, lead, deps, wait, log);
      if (!proceed) return "failed";
    }
  } catch (err) {
    return handleFailure(job, channel, err, deps, log);
  }

  // 2) Sucesso: contadores do canal + avanço da Cadência Líquida.
  await asService(deps.db, async (tx) => {
    await tx`
      update outbound_engine.outbound_queue
         set status = 'sent', sent_at = now(), locked_by = null
       where id = ${job.id}`;
    await tx`
      update outbound_engine.channels
         set sent_today = sent_today + 1, last_sent_at = now(), consecutive_failures = 0
       where id = ${channel.id}`;
    const fresh = await loadCampaignLead(tx, bundle.cl.id, { forUpdate: true });
    if (!fresh) return;
    if (payload.origin === "trojan_delivery") {
      if (fresh.audit) {
        await tx`update outbound_engine.trojan_audits set asset_delivered = true, delivered_at = now() where id = ${fresh.audit.id}`;
      }
      await applyCadenceEvent(tx, fresh, { type: "trojan_delivered" }, deps.ops, now);
    } else if (payload.origin === "cadence_step" || payload.origin === "trojan_hook") {
      await applyCadenceEvent(tx, fresh, { type: "step_sent", stepIndex: payload.step_index ?? 0, trojanHook: payload.origin === "trojan_hook" }, deps.ops, now);
    } else if (payload.origin === "manual_reply" || payload.origin === "ai_reply") {
      await applyCadenceEvent(tx, fresh, { type: "manual_reply_sent" }, deps.ops, now);
    }
  });
  log.info({ origin: payload.origin }, "enviado");
  return "sent";
}

function credentialsOf<T>(channel: Channel, deps: ProcessDeps): T {
  if (!channel.credentials_encrypted) throw new ProviderError("canal sem credenciais", { provider: channel.provider, retryable: false });
  return decryptJson<T>(channel.credentials_encrypted, deps.credentialsKey);
}

// -----------------------------------------------------------------------------
// WhatsApp: validação pré-disparo, "digitando…" por balão, mídia
// -----------------------------------------------------------------------------
async function sendWhatsApp(
  job: OutboundJob,
  payload: QueuePayload,
  channel: Channel,
  lead: Lead,
  deps: ProcessDeps,
  wait: (ms: number) => Promise<void>,
  log: Logger,
): Promise<boolean> {
  const to = lead.whatsapp_e164;
  if (!to) {
    await finish(deps, job, "failed", { reason: "lead_sem_whatsapp" });
    return false;
  }
  // O simulador não fala com a rede, então não tem credencial.
  const secret = channel.provider === "simulator" ? {} : credentialsOf<Record<string, unknown>>(channel, deps);
  const creds = { provider: channel.provider, ...secret } as WhatsAppCredentials;
  const wa = deps.makeWhatsApp?.(creds, channel) ?? createWhatsAppProvider(creds);

  // checkNumberStatus antes de agendar/enviar (não conta para o circuit breaker).
  const stale = !lead.whatsapp_checked_at || (deps.now?.() ?? new Date()).getTime() - new Date(lead.whatsapp_checked_at).getTime() > WPP_CHECK_TTL_MS;
  if (lead.whatsapp_valid !== true || stale) {
    const [status] = await wa.checkNumberStatus([to]);
    const exists = status?.exists ?? null;
    await asService(deps.db, (tx) => tx`
      update outbound_engine.leads set whatsapp_valid = ${exists}, whatsapp_checked_at = now() where id = ${lead.id}`);
    if (exists === false) {
      log.warn("número sem WhatsApp: job descartado");
      await finish(deps, job, "failed", { reason: "numero_sem_whatsapp" });
      return false;
    }
  }

  const ids: string[] = [];
  for (const [i, text] of payload.bubbles.entries()) {
    const ms = composingMs(text, deps.composing);
    await wa.sendPresence(to, "composing", ms);
    // Evolution segura o delay no servidor e WAHA dorme entre start/stopTyping; a Cloud API não tem
    // "digitando…" para primeiro contato, então só respeitamos o mesmo ritmo.
    if (wa.name === "cloud_api" || wa.name === "simulator") await wait(ms);
    const r = await wa.sendText(to, text);
    ids.push(r.providerMessageId);
    await recordMessage(deps, job, channel, lead, { kind: "wpp_text", body_text: text, provider_message_id: r.providerMessageId, thread_ref: to });
    if (i < payload.bubbles.length - 1) await wait(randomBetween(600, 1800, deps.rand));
  }
  if (payload.image_url) {
    await wa.sendPresence(to, "composing", deps.composing.minMs);
    const r = await wa.sendImage(to, payload.image_url, payload.image_caption ?? null);
    ids.push(r.providerMessageId);
    await recordMessage(deps, job, channel, lead, { kind: "wpp_image", media_url: payload.image_url, body_text: payload.image_caption ?? null, provider_message_id: r.providerMessageId, thread_ref: to });
  }
  if (payload.audio_url) {
    await wa.sendPresence(to, "recording", deps.composing.maxMs);
    const r = await wa.sendAudio(to, payload.audio_url);
    ids.push(r.providerMessageId);
    await recordMessage(deps, job, channel, lead, { kind: "wpp_audio", media_url: payload.audio_url, provider_message_id: r.providerMessageId, thread_ref: to });
  }
  await asService(deps.db, (tx) => tx`update outbound_engine.outbound_queue set provider_message_ids = ${ids} where id = ${job.id}`);
  return true;
}

// -----------------------------------------------------------------------------
// E-mail: HTML + descadastro + pixel/links rastreados
// -----------------------------------------------------------------------------
async function sendEmail(job: OutboundJob, payload: QueuePayload, channel: Channel, lead: Lead, deps: ProcessDeps): Promise<void> {
  if (!lead.email) throw new ProviderError("lead sem e-mail", { provider: channel.provider, retryable: false, deliveryFailure: true });
  if (lead.email_status === "invalid") throw new ProviderError("e-mail inválido (MX/SMTP)", { provider: channel.provider, retryable: false, deliveryFailure: true });

  const creds = { provider: channel.provider, ...credentialsOf<Record<string, unknown>>(channel, deps) } as EmailCredentials;
  const mail = deps.makeEmail?.(creds, channel) ?? createEmailProvider(creds, deps.emailEnv);

  const unsub = unsubscribeUrl(deps.ops.appUrl, deps.ops.signingSecret, lead.id, lead.workspace_id);
  const baseHtml = payload.email_html ?? textToHtml(payload.email_text ?? payload.bubbles.join("\n\n"));
  const withFooter = baseHtml.replace(
    /<\/body>/i,
    `<p style="font-size:11px;color:#888;margin-top:24px">Não quer mais receber? <a href="${unsub}">Descadastrar</a></p></body>`,
  );

  // Registra a mensagem antes para ter o id no pixel/links.
  const messageId = await recordMessage(deps, job, channel, lead, {
    kind: "email",
    subject: payload.email_subject,
    body_html: withFooter,
    body_text: payload.email_text ?? null,
  });
  const html = instrumentEmailHtml(withFooter, { baseUrl: deps.ops.appUrl, secret: deps.ops.signingSecret, messageId });
  const from = channel.display_name ? `${channel.display_name} <${channel.identifier}>` : channel.identifier;
  try {
    const r = await mail.send({
      from,
      to: lead.email,
      subject: payload.email_subject ?? "(sem assunto)",
      html,
      text: payload.email_text ?? undefined,
      inReplyTo: payload.in_reply_to ?? null,
      headers: {
        "List-Unsubscribe": `<${unsub}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        "X-Radar-Message": messageId,
      },
    });
    await asService(deps.db, async (tx) => {
      await tx`update outbound_engine.messages set provider_message_id = ${r.providerMessageId}, thread_ref = ${r.messageIdHeader}, body_html = ${html} where id = ${messageId}`;
      await tx`update outbound_engine.outbound_queue set provider_message_ids = ${[r.providerMessageId]} where id = ${job.id}`;
    });
  } catch (err) {
    // Não deixa no histórico um e-mail que não saiu.
    await asService(deps.db, (tx) => tx`delete from outbound_engine.messages where id = ${messageId}`);
    throw err;
  }
}

async function recordMessage(
  deps: ProcessDeps,
  job: OutboundJob,
  channel: Channel,
  lead: Lead,
  m: {
    kind: "email" | "wpp_text" | "wpp_image" | "wpp_audio";
    subject?: string | null;
    body_text?: string | null;
    body_html?: string | null;
    media_url?: string | null;
    provider_message_id?: string | null;
    thread_ref?: string | null;
  },
): Promise<string> {
  return asService(deps.db, async (tx: Tx) => {
    const [row] = await tx<{ id: string }[]>`
      insert into outbound_engine.messages
        (workspace_id, lead_id, campaign_lead_id, channel_id, queue_id, direction, kind, subject, body_text, body_html,
         media_url, provider_message_id, thread_ref)
      values (${job.workspace_id}, ${lead.id}, ${job.campaign_lead_id}, ${channel.id}, ${job.id}, 'outbound', ${m.kind},
              ${m.subject ?? null}, ${m.body_text ?? null}, ${m.body_html ?? null}, ${m.media_url ?? null},
              ${m.provider_message_id ?? null}, ${m.thread_ref ?? null})
      returning id`;
    if (m.kind !== "email" || m.provider_message_id) {
      await tx`
        insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, message_id, channel_id, event_type, metadata)
        values (${job.workspace_id}, ${lead.id}, ${job.campaign_lead_id}, ${row!.id}, ${channel.id},
                ${m.kind === "email" ? "email_sent" : "wpp_sent"}, ${tx.json({ queue_id: job.id })})`;
    }
    return row!.id;
  });
}

// -----------------------------------------------------------------------------
// Falhas: retry com backoff, falha definitiva e circuit breaker do WhatsApp
// -----------------------------------------------------------------------------
async function handleFailure(job: OutboundJob, channel: Channel, err: unknown, deps: ProcessDeps, log: Logger): Promise<JobOutcome> {
  const pe = err instanceof ProviderError ? err : null;
  const message = (err as Error)?.message ?? String(err);
  const retryable = pe ? pe.opts.retryable : true;
  const canRetry = retryable && job.attempts < job.max_attempts;
  log.warn({ err: message, retryable, attempts: job.attempts }, "falha no envio");

  await asService(deps.db, async (tx) => {
    const entry = { at: new Date().toISOString(), error: message.slice(0, 500), status: pe?.opts.status ?? null, attempt: job.attempts };
    if (canRetry) {
      const backoffMs = 2 ** job.attempts * 60_000;
      await tx`
        update outbound_engine.outbound_queue
           set status = 'queued', locked_by = null, locked_at = null,
               scheduled_for = now() + ${`${Math.round(backoffMs / 1000)} seconds`}::interval,
               error_log = error_log || ${tx.json([entry])}
         where id = ${job.id}`;
    } else {
      await tx`
        update outbound_engine.outbound_queue
           set status = 'failed', locked_by = null, error_log = error_log || ${tx.json([entry])}
         where id = ${job.id}`;
    }
    if (channel.type !== "email") {
      await tx`update outbound_engine.channels set consecutive_failures = consecutive_failures + 1 where id = ${channel.id}`;
      if (job.campaign_lead_id) {
        const [cl] = await tx<{ lead_id: string }[]>`select lead_id from outbound_engine.campaign_leads where id = ${job.campaign_lead_id}`;
        if (cl) {
          await tx`
            insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, channel_id, event_type, metadata)
            values (${job.workspace_id}, ${cl.lead_id}, ${job.campaign_lead_id}, ${channel.id}, 'wpp_failed', ${tx.json({ queue_id: job.id, error: message.slice(0, 300) })})`;
        }
      }
    } else if (pe?.opts.deliveryFailure && job.campaign_lead_id) {
      await tx`update outbound_engine.leads set email_status = 'invalid'
                where id = (select lead_id from outbound_engine.campaign_leads where id = ${job.campaign_lead_id})`;
    }
  });
  if (channel.type !== "email") await tripWhatsappBreakerIfNeeded(deps.db, channel.id, deps.log);
  return canRetry ? "retry" : "failed";
}

async function finish(deps: ProcessDeps, job: OutboundJob, status: "cancelled" | "failed", info: { reason: string }): Promise<JobOutcome> {
  await asService(deps.db, (tx) =>
    status === "cancelled"
      ? tx`update outbound_engine.outbound_queue set status = 'cancelled', cancelled_reason = ${info.reason}, locked_by = null where id = ${job.id}`
      : tx`update outbound_engine.outbound_queue set status = 'failed', locked_by = null,
             error_log = error_log || ${tx.json([{ at: new Date().toISOString(), error: info.reason }])} where id = ${job.id}`,
  );
  return status;
}
