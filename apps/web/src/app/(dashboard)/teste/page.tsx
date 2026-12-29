import type { Metadata } from "next";
import Link from "next/link";
import { FlaskConical, MessageCircle, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { aiEnabled } from "@/lib/ai/client";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { cn, fmtDateTime } from "@/lib/utils";
import { addTestLeadAction, createSimulatorChannelAction, deleteTestLeadAction, openDemoAction, pauseSimulatorChannelAction, replyAsLeadAction } from "./actions";

export const metadata: Metadata = { title: "Modo Teste" };

interface TestLead {
  id: string;
  company: string;
  decision_maker_name: string | null;
  whatsapp_e164: string | null;
  email: string | null;
  website_url: string | null;
  cl_id: string | null;
  cl_state: string | null;
  intent: string | null;
  campaign: string | null;
  job_status: string | null;
  job_error: string | null;
  job_result: { analysis?: { status?: number | string; reason?: string } } | null;
  audit_analyzed: boolean | null;
  audit_reason: string | null;
  queued: number;
}

interface Msg {
  id: string;
  lead_id: string;
  direction: "inbound" | "outbound";
  kind: string;
  body_text: string | null;
  media_url: string | null;
  is_ai_draft: boolean;
  occurred_at: Date;
}

const STATE: Record<string, string> = {
  pending_approval: "esperando sua aprovação",
  scheduled: "na fila de envio",
  waiting_event: "esperando reação do lead",
  awaiting_permission: "esperando permissão do lead",
  replied_ai: "respondido pela IA",
  replied_human: "lead respondeu",
  completed: "concluído",
  opted_out: "opt-out",
};

export default async function TestModePage({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { user, workspace } = await requireWorkspace();
  const sp = await searchParams;
  const data = await userTx(user.id, async (tx) => {
    const [sim] = await tx<{ id: string; status: string }[]>`
      select id, status::text from outbound_engine.channels where workspace_id = ${workspace.id} and provider = 'simulator' limit 1`;
    const [others] = await tx<{ n: number }[]>`
      select count(*)::int as n from outbound_engine.channels
       where workspace_id = ${workspace.id} and provider <> 'simulator' and status = 'active' and type <> 'email'`;
    const campaigns = await tx<{ id: string; name: string; status: string }[]>`
      select id, name, status::text from outbound_engine.campaigns
       where workspace_id = ${workspace.id} and status <> 'archived' order by created_at desc`;
    const leads = await tx<TestLead[]>`
      select l.id, coalesce(l.trade_name, l.company_name) as company, l.decision_maker_name, l.whatsapp_e164, l.email, l.website_url,
             cl.id as cl_id, cl.state::text as cl_state, cl.intent_classification::text as intent, c.name as campaign,
             j.status::text as job_status, j.error as job_error, j.result as job_result,
             (a.model_meta <> '{}'::jsonb) as audit_analyzed, a.model_meta ->> 'insufficient_evidence_reason' as audit_reason,
             (select count(*)::int from outbound_engine.outbound_queue q where q.campaign_lead_id = cl.id and q.status in ('queued','processing')) as queued
        from outbound_engine.leads l
        left join lateral (select * from outbound_engine.campaign_leads where lead_id = l.id order by created_at desc limit 1) cl on true
        left join outbound_engine.campaigns c on c.id = cl.campaign_id
        left join lateral (select status, error, result from outbound_engine.scrape_jobs
                            where lead_id = l.id and kind = 'audit' order by created_at desc limit 1) j on true
        left join lateral (select model_meta from outbound_engine.trojan_audits
                            where lead_id = l.id order by created_at desc limit 1) a on true
       where l.workspace_id = ${workspace.id} and l.enrichment_data @> ${tx.json({ test_lead: true })}
       order by l.created_at desc`;
    const ids = leads.map((l) => l.id);
    const messages = ids.length
      ? await tx<Msg[]>`
          select id, lead_id, direction::text as direction, kind::text as kind, body_text, media_url, is_ai_draft, occurred_at
            from outbound_engine.messages where lead_id = any(${ids}::uuid[]) order by occurred_at`
      : [];
    return { sim, others: others?.n ?? 0, campaigns, leads, messages };
  });

  const simActive = data.sim?.status === "active";

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Modo Teste"
        description="Você faz o papel do lead. Tudo roda de verdade (auditoria, IA, aprovação, fila, triagem), só que o WhatsApp é simulado: nada sai para a rede."
        actions={<RealtimeRefresh topics={["inbox", "approvals", "queue"]} />}
      />

      {sp.ok ? <p className="mb-4 rounded-md bg-green-50 p-3 text-sm text-green-800">{sp.ok}</p> : null}
      {sp.erro ? <p className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{sp.erro}</p> : null}
      {!aiEnabled() ? (
        <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
          A chave da IA (ANTHROPIC_API_KEY) não está configurada no app: sem ela não sai abordagem nem rascunho.
        </p>
      ) : null}

      <Card className="mb-4">
        <CardHeader title="Demonstração para apresentar" description="Abre uma área separada com leads, conversas e notas fictícios. Cada abertura recria os dados do zero, com datas de hoje." />
        <CardBody>
          <form action={openDemoAction}>
            <SubmitButton pendingText="Montando…">Abrir demonstração</SubmitButton>
          </form>
        </CardBody>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader title="1. Canal simulador" description="Um WhatsApp de mentira, aberto 24h, que só grava as mensagens aqui." />
          <CardBody>
            <div className="flex items-center gap-2">
              <FlaskConical className="h-4 w-4" />
              <span className="text-sm">Simulador</span>
              <Badge tone={simActive ? "ok" : "neutral"}>{simActive ? "ativo" : data.sim ? "desligado" : "não criado"}</Badge>
            </div>
            {simActive && data.others > 0 ? (
              <p className="mt-2 text-xs text-amber-700">
                Você tem chip de WhatsApp real ativo: com o simulador ligado, leads reais podem cair nele. Desligue quando terminar o teste.
              </p>
            ) : null}
            <div className="mt-3 flex gap-2">
              {simActive ? (
                <form action={pauseSimulatorChannelAction}>
                  <SubmitButton variant="outline" pendingText="Desligando…">Desligar simulador</SubmitButton>
                </form>
              ) : (
                <form action={createSimulatorChannelAction}>
                  <SubmitButton pendingText="Ligando…">Ligar simulador</SubmitButton>
                </form>
              )}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="2. Você como lead" description="A IA audita o site e escreve a primeira abordagem, que vai para Aprovações." />
          <CardBody>
            {data.campaigns.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Crie uma campanha primeiro em <Link href="/campaigns/new" className="underline">Campanhas</Link> (pode deixar sem iniciar a coleta).
              </p>
            ) : (
              <form action={addTestLeadAction} className="grid gap-3">
                <Field label="Campanha">
                  <Select name="campaign_id" required defaultValue={data.campaigns[0]?.id}>
                    {data.campaigns.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}{c.status === "draft" ? " (rascunho, será ativada)" : ""}</option>
                    ))}
                  </Select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Empresa"><Input name="company_name" required placeholder="Camping Exemplo" /></Field>
                  <Field label="Seu nome"><Input name="decision_maker_name" placeholder="Antonio" /></Field>
                </div>
                <Field label="Site da empresa" hint="A IA tira os gargalos daqui."><Input name="website_url" required placeholder="https://..." /></Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="WhatsApp"><Input name="whatsapp" placeholder="(11) 99999-0000" /></Field>
                  <Field label="Cidade"><Input name="city" /></Field>
                </div>
                <Field label="E-mail (opcional)"><Input name="email" type="email" /></Field>
                <SubmitButton pendingText="Criando…">Criar lead de teste</SubmitButton>
              </form>
            )}
          </CardBody>
        </Card>
      </div>

      <h2 className="mb-3 mt-8 text-sm font-semibold">3. Conversas de teste</h2>
      {data.leads.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum lead de teste ainda.</p> : null}
      <div className="space-y-4">
        {data.leads.map((l) => {
          const msgs = data.messages.filter((m) => m.lead_id === l.id);
          const draft = msgs.filter((m) => m.is_ai_draft).at(-1);
          return (
            <Card key={l.id}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{l.company}</span>
                    {l.cl_state ? <Badge tone="info">{STATE[l.cl_state] ?? l.cl_state}</Badge> : null}
                    {l.intent ? <Badge tone="warn">{l.intent}</Badge> : null}
                    {l.queued ? <Badge tone="neutral">{l.queued} na fila</Badge> : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {[l.decision_maker_name, l.whatsapp_e164, l.email, l.website_url, l.campaign].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <form action={deleteTestLeadAction}>
                  <input type="hidden" name="lead_id" value={l.id} />
                  <SubmitButton variant="ghost" size="sm" pendingText="Apagando…" title="Apagar lead e conversa">
                    <Trash2 className="h-4 w-4" />
                  </SubmitButton>
                </form>
              </div>
              <CardBody>
                <StatusLine lead={l} />
                <div className="mt-3 space-y-2">
                  {msgs.filter((m) => !m.is_ai_draft).map((m) => (
                    <div key={m.id} className={cn("flex", m.direction === "outbound" ? "justify-end" : "justify-start")}>
                      <div className={cn("max-w-[80%] rounded-2xl px-3 py-2 text-sm", m.direction === "outbound" ? "bg-[#d9fdd3]" : "bg-white ring-1 ring-border")}>
                        <div className="mb-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                          <MessageCircle className="h-3 w-3" /> {m.direction === "outbound" ? "Radar" : "Você (lead)"} · {fmtDateTime(m.occurred_at)}
                        </div>
                        {m.kind === "wpp_image" && m.media_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={m.media_url} alt="" className="mt-1 max-h-60 rounded" />
                        ) : null}
                        <div className="whitespace-pre-wrap">{m.body_text}</div>
                      </div>
                    </div>
                  ))}
                </div>
                {draft ? (
                  <p className="mt-3 rounded-md bg-muted p-3 text-xs">
                    <span className="font-semibold">Rascunho da IA para responder você:</span> {draft.body_text}{" "}
                    <Link href={`/inbox?f=all&c=${l.cl_id}`} className="underline">abrir na Inbox</Link>
                  </p>
                ) : null}
                {l.whatsapp_e164 && msgs.some((m) => m.direction === "outbound") ? (
                  <form action={replyAsLeadAction} className="mt-3 flex gap-2">
                    <input type="hidden" name="lead_id" value={l.id} />
                    <Textarea name="text" rows={2} required placeholder="Responda como se fosse o lead…" className="flex-1 text-sm" />
                    <SubmitButton pendingText="Enviando…">Responder como lead</SubmitButton>
                  </form>
                ) : null}
              </CardBody>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function StatusLine({ lead }: { lead: TestLead }) {
  let text: React.ReactNode = null;
  const call = lead.job_result?.analysis;
  if (!lead.cl_state) {
    if (lead.job_status === "queued" || lead.job_status === "running") text = "Auditando o site… (o worker da Render pode levar um minuto para acordar)";
    else if (lead.job_status === "failed") text = `A auditoria falhou: ${lead.job_error ?? "erro desconhecido"}`;
    else if (lead.audit_analyzed) text = `A IA não achou gargalo verificável no site${lead.audit_reason ? ` (${lead.audit_reason})` : ""}. Tente outro site.`;
    else if (call && call.status !== 200 && call.status !== 202) text = `O worker não conseguiu chamar a IA do app (${call.reason ?? `HTTP ${call.status}`}).`;
    else if (lead.job_status === "done") text = "Auditoria feita; esperando a IA escrever a abordagem…";
  } else if (lead.cl_state === "pending_approval") {
    text = (
      <>
        A abordagem está pronta. <Link href="/approvals" className="underline">Aprove em Aprovações</Link> e ela sai pelo simulador em 45 s a 3 min.
      </>
    );
  } else if (lead.queued) {
    text = "Mensagem na fila: sai com o intervalo aleatório do anti-ban (45 s a 3 min).";
  }
  return text ? <p className="text-xs text-muted-foreground">{text}</p> : null;
}
