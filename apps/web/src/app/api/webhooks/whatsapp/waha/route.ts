import { after, NextResponse, type NextRequest } from "next/server";
import { storeInbound, triageInbound } from "@/lib/cadence/engine";
import { env } from "@/lib/env";
import { channelById, hmacHex, jidToE164, recordConnectionState, recordDeliveryStatus, safeEqual } from "@/lib/webhooks/common";

/** Webhook do WAHA. Sessão = id do canal. Autenticação por ?token= ou HMAC (X-Webhook-Hmac). */
interface WahaEvent {
  event: string;
  session: string;
  payload: {
    id?: string;
    from?: string;
    fromMe?: boolean;
    body?: string;
    hasMedia?: boolean;
    timestamp?: number;
    ack?: number;
    status?: string;
    _data?: { type?: string };
  };
}

export async function POST(req: NextRequest) {
  const secret = env().WEBHOOK_SECRET_WAHA;
  const raw = await req.text();
  const hmac = req.headers.get("x-webhook-hmac");
  const ok = secret && (safeEqual(req.nextUrl.searchParams.get("token"), secret) || (hmac && safeEqual(hmac, hmacHex(secret, raw).toString())));
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = JSON.parse(raw || "{}") as WahaEvent;
  const channel = await channelById(body.session);
  if (!channel) return NextResponse.json({ ok: true, ignored: "canal desconhecido" });

  if (body.event === "message") {
    const p = body.payload;
    if (p.fromMe) return NextResponse.json({ ok: true });
    const from = jidToE164(p.from);
    const text = p.body || (p.hasMedia ? "[mídia]" : "");
    if (!from || !text) return NextResponse.json({ ok: true });
    const stored = await storeInbound({
      channel,
      from: { e164: from },
      text,
      kind: p.hasMedia ? "wpp_image" : "wpp_text",
      providerMessageId: p.id ?? null,
      threadRef: p.from ?? null,
      occurredAt: p.timestamp ? new Date(p.timestamp * 1000) : new Date(),
    });
    if (stored) after(() => triageInbound(stored, text).catch((err: unknown) => console.error("triagem falhou", err)));
    return NextResponse.json({ ok: true, stored: Boolean(stored) });
  }
  if (body.event === "message.ack" && body.payload.id) {
    const ack = body.payload.ack ?? 0;
    const status = ack < 0 ? "failed" : ack >= 3 ? "read" : ack === 2 ? "delivered" : null;
    if (status) await recordDeliveryStatus(channel, body.payload.id, status, { ack });
    return NextResponse.json({ ok: true });
  }
  if (body.event === "session.status") {
    const s = body.payload.status;
    const state = s === "WORKING" ? "open" : s === "FAILED" || s === "STOPPED" ? "close" : "connecting";
    await recordConnectionState(channel, state, body.payload);
  }
  return NextResponse.json({ ok: true });
}
