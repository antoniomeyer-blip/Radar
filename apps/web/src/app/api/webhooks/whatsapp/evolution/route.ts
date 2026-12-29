import { after, NextResponse, type NextRequest } from "next/server";
import { storeInbound, triageInbound } from "@/lib/cadence/engine";
import { env } from "@/lib/env";
import { channelById, jidToE164, recordConnectionState, recordDeliveryStatus, safeEqual } from "@/lib/webhooks/common";

/**
 * Webhook da Evolution API v2. Configurado na criação da instância com
 * ?token=WEBHOOK_SECRET_EVOLUTION. O nome da instância é o id do canal.
 */
interface EvolutionEvent {
  event: string;
  instance: string;
  data: Record<string, unknown> & {
    key?: { remoteJid?: string; fromMe?: boolean; id?: string };
    message?: Record<string, { text?: string; caption?: string } | string | undefined> & { conversation?: string };
    messageType?: string;
    messageTimestamp?: number | string;
    keyId?: string;
    status?: string;
    state?: "open" | "close" | "connecting";
  };
}

function textOf(m: EvolutionEvent["data"]["message"]): { text: string; kind: "wpp_text" | "wpp_image" | "wpp_audio" | "wpp_document" } {
  if (!m) return { text: "", kind: "wpp_text" };
  if (typeof m.conversation === "string") return { text: m.conversation, kind: "wpp_text" };
  const ext = m.extendedTextMessage as { text?: string } | undefined;
  if (ext?.text) return { text: ext.text, kind: "wpp_text" };
  const img = m.imageMessage as { caption?: string } | undefined;
  if (img) return { text: img.caption ?? "[imagem]", kind: "wpp_image" };
  if (m.audioMessage) return { text: "[áudio]", kind: "wpp_audio" };
  const doc = m.documentMessage as { caption?: string } | undefined;
  if (doc) return { text: doc.caption ?? "[documento]", kind: "wpp_document" };
  const btn = (m.buttonsResponseMessage ?? m.listResponseMessage) as { selectedDisplayText?: string; title?: string } | undefined;
  if (btn) return { text: btn.selectedDisplayText ?? btn.title ?? "", kind: "wpp_text" };
  return { text: "", kind: "wpp_text" };
}

export async function POST(req: NextRequest) {
  const secret = env().WEBHOOK_SECRET_EVOLUTION;
  if (!secret || !safeEqual(req.nextUrl.searchParams.get("token"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as EvolutionEvent | null;
  if (!body?.event) return NextResponse.json({ ok: true });
  const channel = await channelById(body.instance);
  if (!channel) return NextResponse.json({ ok: true, ignored: "canal desconhecido" });
  const ev = body.event.toLowerCase().replace(/_/g, ".");

  if (ev === "messages.upsert") {
    const d = body.data;
    if (d.key?.fromMe) return NextResponse.json({ ok: true });
    const from = jidToE164(d.key?.remoteJid);
    const { text, kind } = textOf(d.message);
    if (!from || !text) return NextResponse.json({ ok: true });
    const ts = Number(d.messageTimestamp);
    const stored = await storeInbound({
      channel,
      from: { e164: from },
      text,
      kind,
      providerMessageId: d.key?.id ?? null,
      threadRef: d.key?.remoteJid ?? null,
      occurredAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(),
    });
    if (stored) after(() => triageInbound(stored, text).catch((err: unknown) => console.error("triagem falhou", err)));
    return NextResponse.json({ ok: true, stored: Boolean(stored) });
  }

  if (ev === "messages.update") {
    const id = body.data.keyId ?? body.data.key?.id;
    const st = String(body.data.status ?? "").toUpperCase();
    const map: Record<string, "delivered" | "read" | "failed"> = { DELIVERY_ACK: "delivered", READ: "read", PLAYED: "read", ERROR: "failed" };
    if (id && map[st]) await recordDeliveryStatus(channel, id, map[st]!, { status: st });
    return NextResponse.json({ ok: true });
  }

  if (ev === "connection.update" && body.data.state) {
    await recordConnectionState(channel, body.data.state, body.data);
  }
  return NextResponse.json({ ok: true });
}
