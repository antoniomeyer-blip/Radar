import type { Metadata } from "next";
import { AlertTriangle, Mail, MessageCircle, Server } from "lucide-react";
import type { ChannelAlert, ChannelHealth, WorkerHeartbeat } from "@radar/db";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { cn, fmtDateTime, timeAgo } from "@/lib/utils";

export const metadata: Metadata = { title: "Saúde" };

interface Delivery {
  channel_id: string;
  sent_7d: number;
  delivered_7d: number;
  read_7d: number;
  failed_7d: number;
  opened_7d: number;
}

const ALERT_LABEL: Record<string, string> = {
  email_bounce_breaker: "Circuit breaker de e-mail: hard bounce acima de 3% nos últimos 50 envios",
  wpp_failure_breaker: "Circuit breaker de WhatsApp: 3 falhas seguidas, limite cortado pela metade e pausa de 4 h",
  disconnected: "Canal desconectado",
  dns: "DNS do domínio incompleto (SPF/DKIM/DMARC)",
};

export default async function HealthPage() {
  const { user, workspace } = await requireWorkspace();
  const d = await userTx(user.id, async (tx) => ({
    health: await tx<ChannelHealth[]>`select * from outbound_engine.channel_health where workspace_id = ${workspace.id} order by type, identifier`,
    delivery: await tx<Delivery[]>`
      select channel_id,
             count(*) filter (where event_type in ('wpp_sent','email_sent'))::int as sent_7d,
             count(*) filter (where event_type in ('wpp_delivered','email_delivered'))::int as delivered_7d,
             count(*) filter (where event_type = 'wpp_read')::int as read_7d,
             count(*) filter (where event_type in ('wpp_failed','email_bounced'))::int as failed_7d,
             count(distinct message_id) filter (where event_type = 'email_opened')::int as opened_7d
        from outbound_engine.lead_events
       where workspace_id = ${workspace.id} and occurred_at > now() - interval '7 days' and channel_id is not null
       group by channel_id`,
    alerts: await tx<(ChannelAlert & { identifier: string })[]>`
      select a.*, c.identifier from outbound_engine.channel_alerts a join outbound_engine.channels c on c.id = a.channel_id
       where a.workspace_id = ${workspace.id} order by a.created_at desc limit 30`,
    queue: await tx<{ status: string; n: number }[]>`
      select status::text, count(*)::int as n from outbound_engine.outbound_queue
       where workspace_id = ${workspace.id} and (status in ('queued','processing') or updated_at > now() - interval '24 hours')
       group by status`,
    workers: await tx<WorkerHeartbeat[]>`select * from outbound_engine.worker_heartbeats order by instance, worker_id`,
  }));
  const byChannel = new Map(d.delivery.map((x) => [x.channel_id, x]));
  const q = Object.fromEntries(d.queue.map((x) => [x.status, x.n]));

  return (
    <div className="space-y-6">
      <PageHeader title="Saúde" description="Consumo diário por chip e caixa, entregabilidade e alertas das instâncias de worker." actions={<RealtimeRefresh topics={["channels", "queue"]} />} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Na fila" value={q.queued ?? 0} />
        <Stat label="Enviando agora" value={q.processing ?? 0} />
        <Stat label="Enviados (24 h)" value={q.sent ?? 0} />
        <Stat label="Falhas (24 h)" value={q.failed ?? 0} danger={(q.failed ?? 0) > 0} />
      </div>

      <Card>
        <CardHeader title="Canais" description="Bounce calculado sobre os 50 últimos envios; entrega e leitura nos últimos 7 dias." />
        <table className="w-full text-sm">
          <thead className="border-b border-border text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-5 py-2 font-medium">Canal</th>
              <th className="px-3 py-2 font-medium">Consumo hoje</th>
              <th className="px-3 py-2 text-right font-medium">Health</th>
              <th className="px-3 py-2 text-right font-medium">Entrega 7d</th>
              <th className="px-3 py-2 text-right font-medium">Leitura/abertura 7d</th>
              <th className="px-3 py-2 text-right font-medium">Bounce (50)</th>
              <th className="px-5 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {d.health.map((h) => {
              const x = byChannel.get(h.channel_id);
              const pct = h.daily_limit ? Math.min(100, Math.round((100 * h.sent_today) / h.daily_limit)) : 0;
              const delivered = x && x.sent_7d ? Math.round((100 * x.delivered_7d) / x.sent_7d) : null;
              const read = x && x.sent_7d ? Math.round((100 * (h.type === "email" ? x.opened_7d : x.read_7d)) / x.sent_7d) : null;
              const bounce = h.bounce_rate_last50 != null ? Number(h.bounce_rate_last50) : null;
              const paused = h.paused_until && new Date(h.paused_until) > new Date();
              return (
                <tr key={h.channel_id} className="border-b border-border last:border-0">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2">
                      {h.type === "email" ? <Mail className="h-4 w-4 text-blue-600" /> : <MessageCircle className="h-4 w-4 text-green-600" />}
                      <span className="truncate">{h.identifier}</span>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <div className="h-2 w-32 overflow-hidden rounded-full bg-muted">
                        <div className={cn("h-full", pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warn" : "bg-ok")} style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-xs tabular-nums text-muted-foreground">{h.sent_today}/{h.daily_limit}</span>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{h.health_score}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{delivered != null ? `${delivered}%` : "—"}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{read != null ? `${read}%` : "—"}</td>
                  <td className={cn("px-3 py-3 text-right tabular-nums", bounce != null && bounce > 3 && "font-semibold text-danger")}>{h.type === "email" ? (bounce != null ? `${bounce}%` : "—") : "—"}</td>
                  <td className="px-5 py-3">
                    {paused ? (
                      <Badge tone="warn">pausado até {new Date(h.paused_until!).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}</Badge>
                    ) : (
                      <Badge tone={h.status === "active" ? "ok" : h.status === "paused_risk" ? "danger" : "neutral"}>{h.status}</Badge>
                    )}
                  </td>
                </tr>
              );
            })}
            {d.health.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-muted-foreground">Nenhum canal.</td></tr>
            ) : null}
          </tbody>
        </table>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader title="Alertas do circuit breaker" />
          <ul className="divide-y divide-border">
            {d.alerts.length === 0 ? <li className="px-5 py-6 text-sm text-muted-foreground">Nenhum alerta. 👌</li> : null}
            {d.alerts.map((a) => (
              <li key={a.id} className="flex gap-3 px-5 py-3 text-sm">
                <AlertTriangle className={cn("mt-0.5 h-4 w-4 shrink-0", a.resolved_at ? "text-muted-foreground" : "text-danger")} />
                <div className="min-w-0">
                  <div className="font-medium">{ALERT_LABEL[a.kind] ?? a.kind}</div>
                  <div className="text-xs text-muted-foreground">{a.identifier} · {fmtDateTime(a.created_at)}{a.resolved_at ? " · resolvido" : ""}</div>
                  <pre className="mt-1 overflow-auto text-[10px] text-muted-foreground">{JSON.stringify(a.details)}</pre>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Instâncias de worker" description="Heartbeat a cada minuto." />
          <ul className="divide-y divide-border">
            {d.workers.length === 0 ? <li className="px-5 py-6 text-sm text-muted-foreground">Nenhuma instância reportou ainda.</li> : null}
            {d.workers.map((w) => {
              const alive = Date.now() - new Date(w.last_seen).getTime() < 3 * 60_000;
              return (
                <li key={w.worker_id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <Server className="h-4 w-4 text-muted-foreground" />
                  <div className="flex-1">
                    <div className="font-medium">{w.instance}</div>
                    <div className="text-xs text-muted-foreground">{w.worker_id} · visto {timeAgo(w.last_seen)}</div>
                  </div>
                  <Badge tone={alive ? "ok" : "danger"}>{alive ? "vivo" : "parado"}</Badge>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function Stat({ label, value, danger }: { label: string; value: number; danger?: boolean }) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-2xl font-semibold tabular-nums", danger && "text-danger")}>{value}</div>
    </Card>
  );
}
