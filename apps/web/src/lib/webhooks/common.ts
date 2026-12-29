import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { CHANNEL_PUBLIC_COLUMNS, type ChannelPublic } from "@radar/db";
import { normalizeBrPhone } from "@radar/shared";
import { serviceTx } from "../db";

export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function hmacHex(secret: string, body: string, algo: "sha256" | "sha1" = "sha256"): string {
  return createHmac(algo, secret).update(body).digest("hex");
}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** Canais por QR usam o id do canal como nome da instância/sessão no provedor. */
export async function channelById(id: string | null | undefined): Promise<ChannelPublic | null> {
  if (!id || !isUuid(id)) return null;
  const [c] = await serviceTx((tx) => tx<ChannelPublic[]>`
    select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels where id = ${id}`);
  return c ?? null;
}

export async function channelByIdentifier(type: ChannelPublic["type"], identifier: string): Promise<ChannelPublic | null> {
  const [c] = await serviceTx((tx) => tx<ChannelPublic[]>`
    select ${tx(CHANNEL_PUBLIC_COLUMNS as unknown as string[])} from outbound_engine.channels
     where type = ${type} and identifier = ${identifier} limit 1`);
  return c ?? null;
}

/** "5511987654321@s.whatsapp.net" → "+5511987654321" (internacional fora do BR mantém os dígitos). */
export function jidToE164(jid: string | null | undefined): string | null {
  if (!jid || jid.includes("@g.us") || jid.includes("@broadcast") || jid.includes("@lid")) return null;
  const digits = jid.split("@")[0]!.split(":")[0]!.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("55")) {
    const br = normalizeBrPhone(digits);
    if (br) return br;
    // Contas antigas sem o 9: +55 DDD + 8 dígitos → tenta com 9
    if (digits.length === 12) return normalizeBrPhone(`${digits.slice(0, 4)}9${digits.slice(4)}`) ?? `+${digits}`;
  }
  return `+${digits}`;
}

export type DeliveryStatus = "delivered" | "read" | "failed";

/** ack/status do provedor → lead_events + contador de falhas do canal (circuit breaker). */
export async function recordDeliveryStatus(channel: Pick<ChannelPublic, "id" | "workspace_id">, providerMessageId: string, status: DeliveryStatus, meta: Record<string, unknown> = {}): Promise<void> {
  await serviceTx(async (tx) => {
    const [m] = await tx<{ id: string; lead_id: string; campaign_lead_id: string | null }[]>`
      select id, lead_id, campaign_lead_id from outbound_engine.messages
       where channel_id = ${channel.id} and provider_message_id = ${providerMessageId} limit 1`;
    if (!m) return;
    const type = status === "delivered" ? "wpp_delivered" : status === "read" ? "wpp_read" : "wpp_failed";
    await tx`
      insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, message_id, channel_id, event_type, metadata, dedupe_key)
      values (${channel.workspace_id}, ${m.lead_id}, ${m.campaign_lead_id}, ${m.id}, ${channel.id}, ${type}, ${tx.json(meta as never)},
              ${`${channel.id}:${providerMessageId}:${type}`})
      on conflict (dedupe_key) do nothing`;
    if (status === "failed") {
      await tx`update outbound_engine.channels set consecutive_failures = consecutive_failures + 1 where id = ${channel.id}`;
    } else {
      await tx`update outbound_engine.channels set consecutive_failures = 0 where id = ${channel.id} and consecutive_failures <> 0`;
    }
  });
}

export async function recordConnectionState(channel: Pick<ChannelPublic, "id" | "workspace_id" | "status">, state: "open" | "close" | "connecting", detail: unknown): Promise<void> {
  await serviceTx(async (tx) => {
    if (state === "open" && channel.status === "disconnected") {
      await tx`update outbound_engine.channels set status = 'active' where id = ${channel.id}`;
      await tx`update outbound_engine.channel_alerts set resolved_at = now() where channel_id = ${channel.id} and kind = 'disconnected' and resolved_at is null`;
    }
    if (state === "close" && channel.status !== "disconnected") {
      await tx`update outbound_engine.channels set status = 'disconnected' where id = ${channel.id}`;
      await tx`insert into outbound_engine.channel_alerts (workspace_id, channel_id, kind, details)
               values (${channel.workspace_id}, ${channel.id}, 'disconnected', ${tx.json({ detail } as never)})`;
    }
  });
}

/** Remove o histórico citado ("Em ... escreveu:", "> ...") para classificar só a resposta. */
export function stripQuoted(text: string): string {
  const cut = text.split(/\n(?:Em .{5,120} escreveu:|On .{5,120} wrote:|-{2,}\s*Mensagem original|From: )/i)[0] ?? text;
  return cut
    .split("\n")
    .filter((l) => !l.startsWith(">"))
    .join("\n")
    .trim();
}

