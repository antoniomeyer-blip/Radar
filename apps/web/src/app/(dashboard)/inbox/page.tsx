import type { Metadata } from "next";
import Link from "next/link";
import { Eye, Mail, MailOpen, MessageCircle, MousePointerClick, XCircle } from "lucide-react";
import { CHANNEL_PUBLIC_COLUMNS, type ChannelPublic, type LeadEvent, type Message } from "@radar/db";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { cn, fmtDateTime, timeAgo } from "@/lib/utils";
import { Copilot } from "./copilot";

export const metadata: Metadata = { title: "Inbox" };

const FILTERS = [
  { key: "hot", label: "Quente 🔥", intents: ["hot"] },
  { key: "permission", label: "Permissão Recebida", intents: ["positive_permission"] },
  { key: "doubt", label: "Dúvida", intents: ["objection"] },
  { key: "later", label: "Depois", intents: ["later", "not_interested"] },
  { key: "optout", label: "Opt-out", intents: ["opt_out"] },
  { key: "all", label: "Todas", intents: null },
] as const;

const INTENT: Record<string, { label: string; tone: "hot" | "ok" | "warn" | "danger" | "neutral" | "info" }> = {
  hot: { label: "Quente 🔥", tone: "hot" },
  positive_permission: { label: "Permissão", tone: "ok" },
  objection: { label: "Dúvida", tone: "warn" },
  later: { label: "Depois", tone: "info" },
  not_interested: { label: "Sem interesse", tone: "neutral" },
  opt_out: { label: "Opt-out", tone: "danger" },
};

interface ConvRow {
  id: string;
  company: string;
  decision_maker_name: string | null;
  intent_classification: string | null;
  intent_confidence: number | null;
  context_summary: string | null;
  state: string;
  last_at: Date;
  preview: string | null;
  preview_dir: "inbound" | "outbound";
}

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ f?: string; c?: string }> }) {
  const { user, workspace } = await requireWorkspace();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.f) ?? FILTERS[0];
  const intents = filter.intents ? [...filter.intents] : null;

  const data = await userTx(user.id, async (tx) => {
    const list = await tx<ConvRow[]>`
      select cl.id, coalesce(l.trade_name, l.company_name) as company, l.decision_maker_name, cl.intent_classification,
             cl.intent_confidence, cl.context_summary, cl.state, lm.occurred_at as last_at, lm.body_text as preview, lm.direction as preview_dir
        from outbound_engine.campaign_leads cl
        join outbound_engine.leads l on l.id = cl.lead_id
        join lateral (select occurred_at, coalesce(body_text, subject) as body_text, direction from outbound_engine.messages
                       where campaign_lead_id = cl.id and not is_ai_draft order by occurred_at desc limit 1) lm on true
       where cl.workspace_id = ${workspace.id}
         and exists (select 1 from outbound_engine.messages mi where mi.campaign_lead_id = cl.id and mi.direction = 'inbound')
         and (${intents}::text[] is null or cl.intent_classification::text = any(${intents}::text[]))
       order by lm.occurred_at desc
       limit 100`;
    const selectedId = sp.c ?? list[0]?.id;
    if (!selectedId) return { list, selected: null };
    const [head] = await tx<Array<ConvRow & { lead_id: string; email: string | null; whatsapp_e164: string | null; city: string | null; opt_out: boolean; wpp_channel: string | null; email_channel: string | null }>>`
      select cl.id, cl.lead_id, coalesce(l.trade_name, l.company_name) as company, l.decision_maker_name, l.email, l.whatsapp_e164, l.city, l.opt_out,
             cl.intent_classification, cl.intent_confidence, cl.context_summary, cl.state, cl.assigned_wpp_channel_id as wpp_channel,
             cl.assigned_email_channel_id as email_channel
        from outbound_engine.campaign_leads cl join outbound_engine.leads l on l.id = cl.lead_id
       where cl.id = ${selectedId} and cl.workspace_id = ${workspace.id}`;
    if (!head) return { list, selected: null };
    const messages = await tx<Message[]>`
      select * from outbound_engine.messages where lead_id = ${head.lead_id} order by occurred_at`;
    const events = await tx<LeadEvent[]>`
      select * from outbound_engine.lead_events
       where lead_id = ${head.lead_id} and event_type in ('email_opened','link_clicked','wpp_read','email_bounced','wpp_failed','opt_out')
       order by occurred_at`;
    const channels = await tx<ChannelPublic[]>`
      select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels
       where workspace_id = ${workspace.id} and status = 'active' order by type`;
    return { list, selected: { head, messages, events, channels } };
  });

  const sel = data.selected;
  type Item = { at: Date; kind: "msg"; m: Message } | { at: Date; kind: "ev"; e: LeadEvent };
  const timeline: Item[] = sel
    ? [
        ...sel.messages.filter((m) => !m.is_ai_draft).map((m) => ({ at: new Date(m.occurred_at), kind: "msg" as const, m })),
        ...sel.events.map((e) => ({ at: new Date(e.occurred_at), kind: "ev" as const, e })),
      ].sort((a, b) => a.at.getTime() - b.at.getTime())
    : [];
  const draft = sel?.messages.filter((m) => m.is_ai_draft).at(-1) ?? null;
  const lastInboundChannel = sel?.messages.filter((m) => m.direction === "inbound").at(-1)?.channel_id ?? null;

  return (
    <div>
      <PageHeader title="Inbox" description="E-mail e WhatsApp numa linha do tempo só, triados pela IA." actions={<RealtimeRefresh topics={["inbox"]} />} />
      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link key={f.key} href={`/inbox?f=${f.key}`} className={cn("rounded-full border border-border px-3 py-1 text-xs", f.key === filter.key ? "bg-primary text-primary-foreground" : "bg-white hover:bg-muted")}>
            {f.label}
          </Link>
        ))}
      </div>
      <div className="grid min-h-[70vh] gap-4 xl:grid-cols-[320px_1fr_360px]">
        <Card className="overflow-hidden">
          {data.list.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">Nenhuma conversa neste filtro.</p> : null}
          <ul className="max-h-[75vh] divide-y divide-border overflow-auto">
            {data.list.map((c) => (
              <li key={c.id}>
                <Link href={`/inbox?f=${filter.key}&c=${c.id}`} className={cn("block px-4 py-3 hover:bg-muted", sel?.head.id === c.id && "bg-muted")}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{c.company}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo(c.last_at)}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    {c.intent_classification ? <Badge tone={INTENT[c.intent_classification]?.tone ?? "neutral"}>{INTENT[c.intent_classification]?.label}</Badge> : null}
                    <span className="truncate text-xs text-muted-foreground">{c.preview_dir === "outbound" ? "Você: " : ""}{c.preview}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="flex flex-col">
          {sel ? (
            <>
              <div className="border-b border-border px-5 py-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-semibold">{sel.head.company}</h2>
                  {sel.head.opt_out ? <Badge tone="danger">opt-out</Badge> : null}
                </div>
                <p className="text-xs text-muted-foreground">{[sel.head.decision_maker_name, sel.head.whatsapp_e164, sel.head.email, sel.head.city].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex-1 space-y-3 overflow-auto px-5 py-4" style={{ maxHeight: "68vh" }}>
                {timeline.map((it) =>
                  it.kind === "ev" ? (
                    <div key={`e${it.e.id}`} className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                      <EventIcon type={it.e.event_type} />
                      {EVENT_LABEL[it.e.event_type] ?? it.e.event_type} · {fmtDateTime(it.e.occurred_at)}
                    </div>
                  ) : (
                    <div key={`m${it.m.id}`} className={cn("flex", it.m.direction === "outbound" ? "justify-end" : "justify-start")}>
                      <div className={cn("max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-xs", it.m.direction === "outbound" ? (it.m.kind === "email" ? "bg-blue-50" : "bg-[#d9fdd3]") : "bg-white ring-1 ring-border")}>
                        <div className="mb-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                          {it.m.kind === "email" ? <Mail className="h-3 w-3" /> : <MessageCircle className="h-3 w-3" />}
                          {fmtDateTime(it.m.occurred_at)}
                        </div>
                        {it.m.subject ? <div className="text-xs font-semibold">{it.m.subject}</div> : null}
                        {it.m.kind === "wpp_image" && it.m.media_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={it.m.media_url} alt="" className="mt-1 max-h-60 rounded" />
                        ) : null}
                        <div className="whitespace-pre-wrap">{it.m.body_text ?? (it.m.body_html ? "[e-mail em HTML]" : "")}</div>
                      </div>
                    </div>
                  ),
                )}
              </div>
            </>
          ) : (
            <p className="m-auto text-sm text-muted-foreground">Selecione uma conversa.</p>
          )}
        </Card>

        {sel ? (
          <Copilot
            key={`${sel.head.id}:${draft?.id ?? "none"}`}
            campaignLeadId={sel.head.id}
            intent={sel.head.intent_classification ? (INTENT[sel.head.intent_classification]?.label ?? sel.head.intent_classification) : null}
            confidence={sel.head.intent_confidence}
            summary={sel.head.context_summary}
            optedOut={sel.head.opt_out}
            draft={draft ? { text: draft.body_text ?? "", subject: draft.subject, channelId: draft.channel_id } : null}
            channels={sel.channels.map((c) => ({ id: c.id, label: `${c.type === "email" ? "E-mail" : "WhatsApp"} · ${c.display_name ?? c.identifier}`, type: c.type }))}
            defaultChannelId={draft?.channel_id ?? lastInboundChannel ?? sel.head.wpp_channel ?? sel.head.email_channel ?? sel.channels[0]?.id ?? null}
          />
        ) : (
          <div />
        )}
      </div>
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = {
  email_opened: "Abriu o e-mail",
  link_clicked: "Clicou no link",
  wpp_read: "Leu no WhatsApp",
  email_bounced: "E-mail voltou (bounce)",
  wpp_failed: "Falha na entrega",
  opt_out: "Opt-out",
};

function EventIcon({ type }: { type: string }) {
  if (type === "email_opened") return <MailOpen className="h-3 w-3" />;
  if (type === "link_clicked") return <MousePointerClick className="h-3 w-3" />;
  if (type === "wpp_read") return <Eye className="h-3 w-3" />;
  return <XCircle className="h-3 w-3" />;
}
