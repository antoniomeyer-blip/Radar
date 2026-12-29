"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Tx } from "@radar/db";
import { canWrite, requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { optOutLead } from "@/lib/privacy";

export interface LeadFormState {
  ok?: string;
  error?: string;
}

const BATCH = 50;

const Input = z.object({
  lead_id: z.string().uuid(),
  linkedin_url: z
    .string()
    .trim()
    .transform((v) => v.replace(/[?#].*$/, "").replace(/^http:/, "https:"))
    .refine((v) => v === "" || /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#\s]+\/?$/.test(v)),
  linkedin_text: z.string().trim().max(20_000),
});

/** Enfileira a leitura, sem duplicar uma que já esteja na fila. */
const enqueue = (tx: Tx, workspaceId: string, leadIds: string[]) => tx`
  insert into outbound_engine.scrape_jobs (workspace_id, lead_id, kind, input)
  select l.workspace_id, l.id, 'profile', '{}'::jsonb from outbound_engine.leads l
   where l.workspace_id = ${workspaceId} and l.id in ${tx(leadIds)} and not l.opt_out
     and not exists (select 1 from outbound_engine.scrape_jobs j where j.lead_id = l.id and j.kind = 'profile' and j.status = 'queued')`;

export async function evaluateLeadAction(_prev: LeadFormState, form: FormData): Promise<LeadFormState> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return { error: "Seu papel é somente leitura." };
  const p = Input.safeParse({ lead_id: form.get("lead_id"), linkedin_url: form.get("linkedin_url") ?? "", linkedin_text: form.get("linkedin_text") ?? "" });
  if (!p.success) return { error: "Confira o LinkedIn: o link deve ser como https://www.linkedin.com/in/nome e o texto pode ter até 20 mil caracteres." };
  const { lead_id, linkedin_url, linkedin_text } = p.data;
  const found = await userTx(user.id, async (tx) => {
    const [lead] = await tx`select 1 from outbound_engine.leads where id = ${lead_id} and workspace_id = ${workspace.id} and not opt_out`;
    if (!lead) return false;
    await tx`
      insert into outbound_engine.lead_learning_scores (lead_id, workspace_id, linkedin_url, linkedin_text)
      values (${lead_id}, ${workspace.id}, ${linkedin_url || null}, ${linkedin_text || null})
      on conflict (lead_id) do update set linkedin_url = excluded.linkedin_url, linkedin_text = excluded.linkedin_text`;
    await enqueue(tx, workspace.id, [lead_id]);
    return true;
  });
  revalidatePath("/leads");
  return found ? { ok: "Avaliação na fila." } : { error: "Lead não encontrado ou com opt-out." };
}

/** Avalia até 50 leads que ainda não têm nota. */
export async function evaluatePendingAction(): Promise<void> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return;
  await userTx(user.id, async (tx) => {
    const rows = await tx<{ id: string }[]>`
      select l.id from outbound_engine.leads l
        left join outbound_engine.lead_learning_scores s on s.lead_id = l.id
       where l.workspace_id = ${workspace.id} and not l.opt_out and s.lead_id is null
         and not exists (select 1 from outbound_engine.scrape_jobs j where j.lead_id = l.id and j.kind = 'profile' and j.status in ('queued', 'running'))
       order by l.created_at desc limit ${BATCH}`;
    if (rows.length) await enqueue(tx, workspace.id, rows.map((r) => r.id));
  });
  revalidatePath("/leads");
}

const Basis = z.object({
  lead_id: z.string().uuid(),
  legal_basis: z.enum(["legitimate_interest", "consent", "contract"]),
  legal_basis_note: z.string().trim().max(500),
});

export async function saveLegalBasisAction(_prev: LeadFormState, form: FormData): Promise<LeadFormState> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return { error: "Seu papel é somente leitura." };
  const p = Basis.safeParse({ lead_id: form.get("lead_id"), legal_basis: form.get("legal_basis"), legal_basis_note: form.get("legal_basis_note") ?? "" });
  if (!p.success) return { error: "Confira a base legal: a anotação pode ter até 500 caracteres." };
  const { lead_id, legal_basis, legal_basis_note } = p.data;
  if (legal_basis === "consent" && !legal_basis_note) return { error: "Anote quando e como o lead deu o consentimento." };
  const rows = await userTx(user.id, (tx) => tx`
    update outbound_engine.leads set legal_basis = ${legal_basis}, legal_basis_note = ${legal_basis_note || null}
     where id = ${lead_id} and workspace_id = ${workspace.id} returning id`);
  revalidatePath("/leads");
  return rows.length ? { ok: "Base legal salva." } : { error: "Lead não encontrado." };
}

export async function optOutLeadAction(leadId: string): Promise<LeadFormState> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return { error: "Seu papel é somente leitura." };
  if (!z.string().uuid().safeParse(leadId).success) return { error: "Lead inválido." };
  const done = await optOutLead(user.id, workspace.id, leadId, "leads");
  revalidatePath("/leads");
  return done ? { ok: "Lead descadastrado." } : { error: "Lead não encontrado ou já descadastrado." };
}
