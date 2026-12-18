import { after, NextResponse, type NextRequest } from "next/server";
import { storeInbound, triageInbound } from "@/lib/cadence/engine";
import { env } from "@/lib/env";
import { channelByIdentifier, hmacHex, jidToE164, recordDeliveryStatus, safeEqual } from "@/lib/webhooks/common";

/** WhatsApp Cloud API (Meta): verificação GET + eventos assinados (X-Hub-Signature-256). */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (p.get("hub.mode") === "subscribe" && safeEqual(p.get("hub.verify_token"), env().WA_CLOUD_VERIFY_TOKEN)) {
    return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("forbidden", { status: 403 });
}

interface CloudValue {
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  messages?: Array<{ id: string; from: string; timestamp: string; type: string; text?: { body: string }; image?: { caption?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string } } }>;
  statuses?: Array<{ id: string; status: "sent" | "delivered" | "read" | "failed"; errors?: unknown[] }>;
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const secret = env().WA_CLOUD_APP_SECRET;
  const sig = req.headers.get("x-hub-signature-256")?.replace(/^sha256=/, "");
  if (!secret || !safeEqual(sig, hmacHex(secret, raw))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = JSON.parse(raw) as { entry?: Array<{ changes?: Array<{ value?: CloudValue }> }> };
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      const display = v?.metadata?.display_phone_number;
      if (!v || !display) continue;
      const channel = await channelByIdentifier("whatsapp_official", jidToE164(display) ?? `+${display}`);
      if (!channel) continue;
      for (const m of v.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.image?.caption ?? `[${m.type}]`;
        const stored = await storeInbound({
          channel,
          from: { e164: jidToE164(m.from) },
          text,
          kind: m.type === "image" ? "wpp_image" : m.type === "audio" ? "wpp_audio" : "wpp_text",
          providerMessageId: m.id,
          threadRef: m.from,
          occurredAt: new Date(Number(m.timestamp) * 1000),
        });
        if (stored) after(() => triageInbound(stored, text).catch((err: unknown) => console.error("triagem falhou", err)));
      }
      for (const s of v.statuses ?? []) {
        if (s.status === "sent") continue;
        await recordDeliveryStatus(channel, s.id, s.status, { errors: s.errors ?? null });
      }
    }
  }
  return NextResponse.json({ ok: true });
}
