"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { enqueueReply, loadCampaignLead } from "@radar/db";
import { splitIntoBubbles } from "@radar/shared";
import { aiEnabled } from "@/lib/ai/client";
import { canWrite, requireWorkspace } from "@/lib/auth/session";
import { createDraft } from "@/lib/cadence/engine";
import { userTx } from "@/lib/db";
import { optOutLead } from "@/lib/privacy";

export interface InboxResult {
  ok: boolean;
  message: string;
}

/** 1 clique: a resposta entra na mesma fila serializada do canal (prioridade alta). */
export async function sendReplyAction(campaignLeadId: string, channelId: string, text: string, subject?: string): Promise<InboxResult> {
  const { user, role } = await requireWorkspace();
  if (!canWrite(role)) return { ok: false, message: "Seu papel é somente leitura." };
  const body = z.string().trim().min(1).max(4000).safeParse(text);
  if (!body.success) return { ok: false, message: "Escreva a resposta." };
  const r = await userTx(user.id, async (tx) => {
    const b = await loadCampaignLead(tx, campaignLeadId, { forUpdate: true });
    if (!b) return { ok: false, message: "Conversa não encontrada." };
    if (b.lead.opt_out) return { ok: false, message: "Lead pediu opt-out: não é possível enviar." };
    const [lastIn] = await tx<{ thread_ref: string | null; subject: string | null }[]>`
      select thread_ref, subject from outbound_engine.messages
       where campaign_lead_id = ${b.cl.id} and direction = 'inbound' order by occurred_at desc limit 1`;
    const [ch] = await tx<{ type: string }[]>`select type from outbound_engine.channels where id = ${channelId}`;
    const bubbles = ch?.type === "email" ? [body.data] : splitIntoBubbles(body.data, 400);
    const res = await enqueueReply(tx, b, {
      channelId,
      bubbles,
      emailSubject: subject || (lastIn?.subject ? `Re: ${lastIn.subject.replace(/^re:\s*/i, "")}` : undefined),
      inReplyTo: lastIn?.thread_ref ?? null,
      origin: "manual_reply",
      key: `reply:${b.cl.id}:${Date.now()}`,
    });
    if (!res.queued) return { ok: false, message: `Não enfileirado: ${res.reason}` };
    await tx`delete from outbound_engine.messages where campaign_lead_id = ${b.cl.id} and is_ai_draft`;
    await tx`update outbound_engine.campaign_leads set state = 'replied_human' where id = ${b.cl.id} and state not in ('opted_out','completed')`;
    return { ok: true, message: "Resposta na fila do canal." };
  });
  revalidatePath("/inbox");
  return r;
}

export async function regenerateDraftAction(campaignLeadId: string): Promise<InboxResult> {
  const { user } = await requireWorkspace();
  if (!aiEnabled()) return { ok: false, message: "Configure ANTHROPIC_API_KEY para gerar rascunhos." };
  const [cl] = await userTx(user.id, (tx) => tx<{ intent_classification: string | null }[]>`
    select intent_classification from outbound_engine.campaign_leads where id = ${campaignLeadId}`);
  if (!cl) return { ok: false, message: "Conversa não encontrada." };
  await createDraft(campaignLeadId, cl.intent_classification);
  revalidatePath("/inbox");
  return { ok: true, message: "Novo rascunho gerado." };
}

export async function optOutAction(campaignLeadId: string): Promise<InboxResult> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return { ok: false, message: "Seu papel é somente leitura." };
  const [cl] = await userTx(user.id, (tx) => tx<{ lead_id: string }[]>`
    select lead_id from outbound_engine.campaign_leads where id = ${campaignLeadId} and workspace_id = ${workspace.id}`);
  if (!cl) return { ok: false, message: "Conversa não encontrada." };
  await optOutLead(user.id, workspace.id, cl.lead_id, "inbox");
  revalidatePath("/inbox");
  return { ok: true, message: "Opt-out aplicado: fila cancelada e campanhas encerradas." };
}
