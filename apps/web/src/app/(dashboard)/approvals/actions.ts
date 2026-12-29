"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { applyCadenceEvent, loadCampaignLead } from "@radar/db";
import { canWrite, requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { opsConfig } from "@/lib/env";

export interface ApproveResult {
  ok: boolean;
  message: string;
}

const Bubbles = z.array(z.string().trim().min(1).max(1000)).min(1).max(8);

/** Enter: aprova e enfileira o 1º toque (com os balões editados, se houver). */
export async function approveAction(campaignLeadId: string, editedBubbles?: string[]): Promise<ApproveResult> {
  const { user, role } = await requireWorkspace();
  if (!canWrite(role)) return { ok: false, message: "Seu papel é somente leitura." };
  const edited = editedBubbles ? Bubbles.safeParse(editedBubbles) : null;
  if (edited && !edited.success) return { ok: false, message: "Balões inválidos." };

  const r = await userTx(user.id, async (tx) => {
    const b = await loadCampaignLead(tx, campaignLeadId, { forUpdate: true });
    if (!b) return { ok: false, message: "Lead não encontrado." };
    if (b.cl.state !== "pending_approval") return { ok: false, message: "Esse lead já foi revisado." };
    if (edited?.success && b.audit) {
      await tx`update outbound_engine.trojan_audits set hook_bubbles = ${tx.json(edited.data)} where id = ${b.audit.id}`;
      b.audit.hook_bubbles = edited.data;
    }
    const applied = await applyCadenceEvent(tx, b, { type: "approved" }, opsConfig());
    await tx`update outbound_engine.campaign_leads set approved_by = ${user.id}, approved_at = now() where id = ${b.cl.id}`;
    const job = applied.enqueued[0];
    if (edited?.success && job?.jobId && !b.audit) {
      await tx`update outbound_engine.outbound_queue set payload = jsonb_set(payload, '{bubbles}', ${tx.json(edited.data)}) where id = ${job.jobId}`;
    }
    if (!job?.queued) {
      return { ok: true, message: `Aprovado, mas não enfileirado: ${job?.reason ?? "sem passo"}.` };
    }
    return { ok: true, message: "Aprovado e enfileirado." };
  });
  revalidatePath("/approvals");
  return r;
}

/** Descarta o lead desta campanha (não será contatado). */
export async function discardAction(campaignLeadId: string): Promise<ApproveResult> {
  const { user, role } = await requireWorkspace();
  if (!canWrite(role)) return { ok: false, message: "Seu papel é somente leitura." };
  await userTx(user.id, (tx) => tx`
    update outbound_engine.campaign_leads set state = 'completed', context_summary = coalesce(context_summary, 'Descartado na aprovação')
     where id = ${campaignLeadId} and state = 'pending_approval'`);
  revalidatePath("/approvals");
  return { ok: true, message: "Descartado." };
}
