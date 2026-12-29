"use server";

import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { encryptJson, loadKey, normalizeBrPhone } from "@radar/shared";
import { canWrite, isAdmin, requireUser, requireWorkspace, WORKSPACE_COOKIE } from "@/lib/auth/session";
import { storeInbound, triageInbound } from "@/lib/cadence/engine";
import { serviceTx, userTx } from "@/lib/db";
import { seedDemo } from "@/lib/demo/seed";
import { env } from "@/lib/env";

/**
 * Modo Teste: um canal de WhatsApp simulado (não sai nada para a rede), leads cadastrados
 * à mão e uma caixa para responder como se fosse o lead. O resto (auditoria, IA,
 * aprovação, fila com jitter, triagem e rascunho do Copiloto) é o fluxo real.
 */

const SIMULATOR_IDENTIFIER = "+550000000000";
const ALWAYS_OPEN = {
  tz: "America/Sao_Paulo",
  days: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["00:00", "23:59"]]])),
  holidays: [],
};

function back(msg: string, ok = true): never {
  redirect(`/teste?${ok ? "ok" : "erro"}=${encodeURIComponent(msg)}`);
}

export async function createSimulatorChannelAction(): Promise<void> {
  const { workspace, role } = await requireWorkspace();
  if (!isAdmin(role)) back("Só administradores criam canais.", false);
  const blob = encryptJson({}, loadKey(env().OE_CREDENTIALS_KEY));
  await serviceTx((tx) => tx`
    insert into outbound_engine.channels
      (workspace_id, type, identifier, display_name, provider, credentials_encrypted, daily_limit, warmup_stage, status, business_hours)
    values (${workspace.id}, 'whatsapp_unofficial', ${SIMULATOR_IDENTIFIER}, 'Simulador (Modo Teste)', 'simulator', ${blob},
            500, 10, 'active', ${tx.json(ALWAYS_OPEN)})
    on conflict (workspace_id, type, identifier)
      do update set status = 'active', paused_until = null, consecutive_failures = 0, business_hours = excluded.business_hours`);
  revalidatePath("/teste");
  revalidatePath("/channels");
  back("Canal simulador ativo.");
}

export async function pauseSimulatorChannelAction(): Promise<void> {
  const { workspace, role } = await requireWorkspace();
  if (!isAdmin(role)) back("Só administradores mexem em canais.", false);
  await serviceTx((tx) => tx`
    update outbound_engine.channels set status = 'disconnected'
     where workspace_id = ${workspace.id} and provider = 'simulator'`);
  revalidatePath("/teste");
  back("Canal simulador desligado. Leads reais não vão mais para ele.");
}

const TestLead = z.object({
  campaign_id: z.string().uuid({ message: "Escolha a campanha." }),
  company_name: z.string().trim().min(2, { message: "Informe o nome da empresa." }).max(160),
  decision_maker_name: z.string().trim().max(120).optional(),
  website_url: z.string().trim().url({ message: "Site inválido: use https://..." }),
  city: z.string().trim().max(80).optional(),
  whatsapp: z.string().trim().optional(),
  email: z.string().trim().toLowerCase().optional(),
});

export async function addTestLeadAction(form: FormData): Promise<void> {
  const { workspace, role } = await requireWorkspace();
  if (!canWrite(role)) back("Seu papel é somente leitura.", false);
  let site = String(form.get("website_url") ?? "").trim();
  if (site && !/^https?:\/\//i.test(site)) site = `https://${site}`;
  const parsed = TestLead.safeParse({
    campaign_id: form.get("campaign_id"),
    company_name: form.get("company_name"),
    decision_maker_name: String(form.get("decision_maker_name") ?? "") || undefined,
    website_url: site,
    city: String(form.get("city") ?? "") || undefined,
    whatsapp: String(form.get("whatsapp") ?? "") || undefined,
    email: String(form.get("email") ?? "") || undefined,
  });
  if (!parsed.success) back(parsed.error.issues[0]?.message ?? "Dados inválidos.", false);
  const d = parsed.data;
  const phone = d.whatsapp ? normalizeBrPhone(d.whatsapp) : null;
  if (d.whatsapp && !phone) back("WhatsApp inválido: use DDD + número.", false);
  if (d.email && !z.string().email().safeParse(d.email).success) back("E-mail inválido.", false);
  if (!phone && !d.email) back("Informe um WhatsApp ou e-mail.", false);

  const isReal = await serviceTx(async (tx) => {
    const [camp] = await tx<{ id: string }[]>`
      select id from outbound_engine.campaigns where id = ${d.campaign_id} and workspace_id = ${workspace.id}`;
    if (!camp) throw new Error("Campanha não encontrada.");
    const [existing] = await tx<{ id: string; is_test: boolean }[]>`
      select id, enrichment_data @> ${tx.json({ test_lead: true })} as is_test from outbound_engine.leads
       where workspace_id = ${workspace.id}
         and ((${phone}::text is not null and whatsapp_e164 = ${phone}) or (${d.email ?? null}::text is not null and email = ${d.email ?? null}))
       order by is_test limit 1`;
    // Contato de lead real: não mexe no cadastro, na conversa nem no opt-out dele.
    if (existing && !existing.is_test) return true;
    let leadId = existing?.id;
    if (leadId) {
      await tx`
        update outbound_engine.leads
           set company_name = ${d.company_name}, decision_maker_name = ${d.decision_maker_name ?? null},
               website_url = ${d.website_url}, city = ${d.city ?? null}, whatsapp_e164 = ${phone}, email = ${d.email ?? null},
               whatsapp_valid = ${phone ? true : null}, whatsapp_checked_at = ${phone ? new Date() : null},
               opt_out = false, opt_out_at = null,
               enrichment_data = enrichment_data || ${tx.json({ test_lead: true })}
         where id = ${leadId}`;
    } else {
      const [row] = await tx<{ id: string }[]>`
        insert into outbound_engine.leads
          (workspace_id, company_name, decision_maker_name, website_url, city, whatsapp_e164, email,
           whatsapp_valid, whatsapp_checked_at, enrichment_data)
        values (${workspace.id}, ${d.company_name}, ${d.decision_maker_name ?? null}, ${d.website_url}, ${d.city ?? null},
                ${phone}, ${d.email ?? null}, ${phone ? true : null}, ${phone ? new Date() : null}, ${tx.json({ test_lead: true })})
        returning id`;
      leadId = row!.id;
    }
    // Recomeça do zero: a conversa anterior deste lead nesta campanha sai.
    await tx`delete from outbound_engine.campaign_leads where campaign_id = ${d.campaign_id} and lead_id = ${leadId}`;
    await tx`delete from outbound_engine.messages where lead_id = ${leadId}`;
    await tx`update outbound_engine.campaigns set status = 'active' where id = ${d.campaign_id} and status = 'draft'`;
    await tx`
      insert into outbound_engine.scrape_jobs (workspace_id, campaign_id, lead_id, kind, input)
      values (${workspace.id}, ${d.campaign_id}, ${leadId}, 'audit', ${tx.json({ url: d.website_url, test_lead: true })})`;
    return false;
  });
  if (isReal) back("Esse contato já é de um lead real. Use outro WhatsApp ou e-mail para o teste.", false);
  revalidatePath("/teste");
  back("Lead de teste criado. O site está sendo auditado; em 1 a 3 minutos a abordagem aparece em Aprovações.");
}

export async function deleteTestLeadAction(form: FormData): Promise<void> {
  const { workspace, role } = await requireWorkspace();
  if (!canWrite(role)) back("Seu papel é somente leitura.", false);
  const id = z.string().uuid().safeParse(form.get("lead_id"));
  if (!id.success) back("Lead inválido.", false);
  await serviceTx((tx) => tx`
    delete from outbound_engine.leads
     where id = ${id.data} and workspace_id = ${workspace.id} and enrichment_data @> ${tx.json({ test_lead: true })}`);
  revalidatePath("/teste");
  back("Lead de teste apagado.");
}

/** Você no papel do lead: a mensagem entra exatamente como um webhook de WhatsApp. */
export async function replyAsLeadAction(form: FormData): Promise<void> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) back("Seu papel é somente leitura.", false);
  const leadId = z.string().uuid().safeParse(form.get("lead_id"));
  const text = z.string().trim().min(1).max(4000).safeParse(form.get("text"));
  if (!leadId.success || !text.success) back("Escreva a mensagem do lead.", false);

  const ctx = await userTx(user.id, async (tx) => {
    const [lead] = await tx<{ whatsapp_e164: string | null }[]>`
      select whatsapp_e164 from outbound_engine.leads where id = ${leadId.data} and workspace_id = ${workspace.id}`;
    const [channel] = await tx<{ id: string; workspace_id: string; type: "whatsapp_unofficial" }[]>`
      select id, workspace_id, type from outbound_engine.channels
       where workspace_id = ${workspace.id} and provider = 'simulator' limit 1`;
    return { lead, channel };
  });
  if (!ctx.channel) back("Crie o canal simulador primeiro.", false);
  if (!ctx.lead?.whatsapp_e164) back("Esse lead não tem WhatsApp: o simulador só cobre WhatsApp.", false);

  const stored = await storeInbound({
    channel: ctx.channel,
    from: { e164: ctx.lead.whatsapp_e164 },
    text: text.data,
    kind: "wpp_text",
    providerMessageId: `sim-in-${randomUUID()}`,
    threadRef: ctx.lead.whatsapp_e164,
    occurredAt: new Date(),
  });
  if (!stored) back("Não encontrei a conversa desse lead.", false);
  after(() => triageInbound(stored, text.data).catch((err: unknown) => console.error("triagem falhou", err)));
  revalidatePath("/teste");
  revalidatePath("/inbox");
  back("Resposta enviada como lead. A IA classifica e escreve o rascunho em alguns segundos.");
}

/** Cria ou recria a área de demonstração (dados fictícios, separada da real) e entra nela. */
export async function openDemoAction(): Promise<void> {
  const user = await requireUser();
  const id = await serviceTx((tx) => seedDemo(tx, user.id));
  (await cookies()).set(WORKSPACE_COOKIE, id, { httpOnly: true, secure: env().APP_URL.startsWith("https://"), sameSite: "lax", path: "/", maxAge: 86_400 });
  revalidatePath("/", "layout");
  redirect("/leads");
}

export async function leaveDemoAction(): Promise<void> {
  (await cookies()).delete(WORKSPACE_COOKIE);
  revalidatePath("/", "layout");
  redirect("/approvals");
}
