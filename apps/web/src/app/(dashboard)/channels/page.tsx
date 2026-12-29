import type { Metadata } from "next";
import { Mail, MessageCircle, ShieldCheck, Trash2 } from "lucide-react";
import { CHANNEL_PUBLIC_COLUMNS, type ChannelPublic, type VoiceProfile } from "@radar/db";
import { nextWarmupLimit, parseBusinessHours, WARMUP_GOOD_DAYS } from "@radar/shared";
import { PageHeader } from "@/components/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { isAdmin, requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { cn, timeAgo } from "@/lib/utils";
import { checkDnsAction, deleteChannelAction, updateChannelAction } from "./actions";
import { SmtpConnectForm, VoiceImportForm, WhatsappConnectForm } from "./forms";

export const metadata: Metadata = { title: "Canais" };

const STATUS_TONE = { active: "ok", paused_risk: "danger", disconnected: "neutral" } as const;
const STATUS_LABEL = { active: "ativo", paused_risk: "pausado (risco)", disconnected: "desconectado" } as const;
const DAYS: Array<[string, string]> = [["mon", "S"], ["tue", "T"], ["wed", "Q"], ["thu", "Q"], ["fri", "S"], ["sat", "S"], ["sun", "D"]];

function Light({ v, label }: { v: unknown; label: string }) {
  const color = v === "ok" ? "bg-green-500" : v === "warn" ? "bg-amber-500" : v === "fail" ? "bg-red-500" : "bg-zinc-300";
  return (
    <span className="inline-flex items-center gap-1 text-[11px]">
      <span className={cn("h-2.5 w-2.5 rounded-full", color)} />
      {label}
    </span>
  );
}

/** Resumo do aquecimento na linha do canal. */
function warmupLabel(c: ChannelPublic): string {
  if (!c.warmup_auto) return `estágio ${c.warmup_stage}`;
  if (c.status === "paused_risk") return "aquecimento parado enquanto pausado";
  const next = nextWarmupLimit(c.daily_limit, c.warmup_target);
  if (next === null) return `aquecido, na meta de ${c.warmup_target}/dia`;
  const left = Math.max(1, WARMUP_GOOD_DAYS - c.warmup_good_days);
  return `aquecendo até ${c.warmup_target}/dia, sobe para ${next} após ${left} ${left === 1 ? "dia bom" : "dias bons"}`;
}

export default async function ChannelsPage({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { user, workspace, role } = await requireWorkspace();
  const admin = isAdmin(role);
  const q = await searchParams;
  const { channels, voices } = await userTx(user.id, async (tx) => ({
    channels: await tx<ChannelPublic[]>`
      select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels
       where workspace_id = ${workspace.id} order by type, created_at`,
    voices: await tx<VoiceProfile[]>`select * from outbound_engine.voice_profiles where workspace_id = ${workspace.id} order by created_at desc`,
  }));

  return (
    <div className="space-y-6">
      <PageHeader title="Canais" description="Chips de WhatsApp e caixas de e-mail. Cada canal tem fila própria, um envio por vez." actions={<RealtimeRefresh topics={["channels"]} />} />
      {q.ok ? <p className="rounded-md bg-green-50 px-4 py-2 text-sm text-green-700">Caixa conectada.</p> : null}
      {q.erro ? <p className="rounded-md bg-red-50 px-4 py-2 text-sm text-red-700">Falha na conexão: {q.erro}</p> : null}

      <Card>
        <CardHeader title="Canais conectados" description="Com o aquecimento automático, o limite sobe um degrau a cada 2 dias bons e recua se houver risco de bloqueio." />
        <div className="divide-y divide-border">
          {channels.length === 0 ? <p className="px-5 py-8 text-center text-sm text-muted-foreground">Nenhum canal ainda.</p> : null}
          {channels.map((c) => {
            const bh = parseBusinessHours(c.business_hours);
            const firstDay = Object.values(bh.days)[0]?.[0] ?? ["08:30", "18:00"];
            const dns = c.dns_health as Record<string, string | null>;
            return (
              <details key={c.id} className="group px-5 py-3">
                <summary className="flex cursor-pointer list-none items-center gap-3">
                  {c.type === "email" ? <Mail className="h-4 w-4 text-blue-600" /> : <MessageCircle className="h-4 w-4 text-green-600" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{c.display_name ? `${c.display_name} · ` : ""}{c.identifier}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {c.provider} · {warmupLabel(c)} · último envio {timeAgo(c.last_sent_at)}
                      {c.paused_until && new Date(c.paused_until) > new Date() ? ` · pausado até ${new Date(c.paused_until).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}
                    </div>
                  </div>
                  {c.type === "email" ? (
                    <span className="flex gap-2"><Light v={dns.spf} label="SPF" /><Light v={dns.dkim} label="DKIM" /><Light v={dns.dmarc} label="DMARC" /></span>
                  ) : null}
                  <span className="w-24 text-right text-xs tabular-nums">{c.sent_today}/{c.daily_limit} hoje</span>
                  <span className="w-12 text-right text-xs tabular-nums" title="health score">{c.health_score}</span>
                  <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
                </summary>
                {admin ? (
                  <div className="mt-3 flex flex-wrap items-end gap-4 rounded-md bg-muted/60 p-3">
                    <form action={updateChannelAction} className="flex flex-wrap items-end gap-3">
                      <input type="hidden" name="id" value={c.id} />
                      <label className="text-xs">Limite/dia<Input name="daily_limit" type="number" defaultValue={c.daily_limit} disabled={c.warmup_auto} className="w-20" /></label>
                      <label className="text-xs">Estágio<Input name="warmup_stage" type="number" min={0} max={10} defaultValue={c.warmup_stage} disabled={c.warmup_auto} className="w-16" /></label>
                      <label className="flex h-9 items-center gap-2 text-xs"><input type="checkbox" name="warmup_auto" defaultChecked={c.warmup_auto} /> Aquecer sozinho</label>
                      <label className="text-xs">Meta/dia<Input name="warmup_target" type="number" min={1} max={1000} defaultValue={c.warmup_target} className="w-20" /></label>
                      <div className="text-xs">
                        Dias
                        <div className="flex gap-1 pt-2">
                          {DAYS.map(([d, l]) => (
                            <label key={d} className="flex flex-col items-center text-[10px]">
                              <input type="checkbox" name={`day_${d}`} defaultChecked={Boolean(bh.days[d as keyof typeof bh.days])} />
                              {l}
                            </label>
                          ))}
                        </div>
                      </div>
                      <label className="text-xs">Início<Input name="start" type="time" defaultValue={firstDay[0]} className="w-28" /></label>
                      <label className="text-xs">Fim<Input name="end" type="time" defaultValue={firstDay[1]} className="w-28" /></label>
                      <label className="text-xs">Status
                        <Select name="status" defaultValue={c.status === "disconnected" ? "active" : c.status} className="w-32">
                          <option value="active">ativo</option>
                          <option value="paused_risk">pausado</option>
                        </Select>
                      </label>
                      <label className="text-xs">Voz
                        <Select name="voice_clone_id" defaultValue={c.voice_clone_id ?? ""} className="w-40">
                          <option value="">padrão da campanha</option>
                          {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                        </Select>
                      </label>
                      <Button size="sm" type="submit">Salvar</Button>
                    </form>
                    {c.type === "email" ? (
                      <form action={checkDnsAction.bind(null, c.id)}>
                        <Button size="sm" variant="outline" type="submit"><ShieldCheck className="h-3.5 w-3.5" /> Checar DNS</Button>
                      </form>
                    ) : null}
                    <form action={deleteChannelAction} className="ml-auto">
                      <input type="hidden" name="id" value={c.id} />
                      <Button size="sm" variant="ghost" className="text-danger" type="submit"><Trash2 className="h-3.5 w-3.5" /> Remover</Button>
                    </form>
                  </div>
                ) : null}
              </details>
            );
          })}
        </div>
      </Card>

      {admin ? (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader title="Conectar WhatsApp" description="QR Code (Evolution/WAHA) com digitando por balão, ou a API oficial da Meta." />
            <CardBody><WhatsappConnectForm /></CardBody>
          </Card>
          <Card>
            <CardHeader title="Conectar e-mail" description="OAuth do Google/Microsoft ou SMTP dedicado (Resend/SES)." />
            <CardBody className="space-y-4">
              <div className="flex gap-2">
                <a href="/api/oauth/google/start" className={buttonVariants({ variant: "outline" })}>Google Workspace</a>
                <a href="/api/oauth/microsoft/start" className={buttonVariants({ variant: "outline" })}>Microsoft 365</a>
              </div>
              <SmtpConnectForm />
            </CardBody>
          </Card>
        </div>
      ) : null}

      <Card>
        <CardHeader title="Modo Sombra" description="A IA aprende seu jeito de escrever com suas últimas 50 conversas reais e usa nos rascunhos da Inbox." />
        <CardBody className="grid gap-6 xl:grid-cols-2">
          <div className="space-y-2">
            {voices.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum perfil de voz ainda.</p> : null}
            {voices.map((v) => {
              const t = v.tone_rules as { greetings?: string[]; avg_bubble_chars?: number; formality?: string; examples?: string[] };
              return (
                <div key={v.id} className="rounded-md border border-border p-3 text-sm">
                  <div className="font-medium">{v.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {v.source_sample_size} conversas · {t.formality ?? "?"} · ~{Math.round(t.avg_bubble_chars ?? 0)} caracteres por balão · saudações: {(t.greetings ?? []).slice(0, 3).join(", ")}
                  </div>
                  {t.examples?.[0] ? <div className="mt-2 inline-block rounded-xl bg-[#d9fdd3] px-3 py-1 text-xs">{t.examples[0]}</div> : null}
                </div>
              );
            })}
          </div>
          {admin ? <VoiceImportForm /> : null}
        </CardBody>
      </Card>
    </div>
  );
}
