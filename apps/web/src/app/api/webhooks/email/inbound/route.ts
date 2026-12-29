import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { storeInbound, triageInbound } from "@/lib/cadence/engine";
import { env } from "@/lib/env";
import { channelByIdentifier, safeEqual, stripQuoted } from "@/lib/webhooks/common";

/**
 * E-mail recebido (resposta do lead). Formato JSON genérico, compatível com
 * Cloudflare Email Workers, Resend Inbound ou um poller IMAP/Gmail:
 * Authorization: Bearer WEBHOOK_SECRET_EMAIL_INBOUND
 */
const Inbound = z.object({
  to: z.string(),
  from: z.string(),
  subject: z.string().default(""),
  text: z.string().default(""),
  html: z.string().nullable().optional(),
  message_id: z.string().nullable().optional(),
  in_reply_to: z.string().nullable().optional(),
  references: z.union([z.string(), z.array(z.string())]).nullable().optional(),
  date: z.string().nullable().optional(),
});

const addr = (s: string) => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim().toLowerCase();

export async function POST(req: NextRequest) {
  const secret = env().WEBHOOK_SECRET_EMAIL_INBOUND;
  const auth = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!secret || !safeEqual(auth, secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const parsed = Inbound.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 });
  const e = parsed.data;

  const channel = await channelByIdentifier("email", addr(e.to));
  if (!channel) return NextResponse.json({ ok: true, ignored: "caixa desconhecida" });
  const refs = [e.in_reply_to, ...(Array.isArray(e.references) ? e.references : (e.references ?? "").split(/\s+/))].filter((x): x is string => !!x);
  const text = stripQuoted(e.text) || e.subject;
  const stored = await storeInbound({
    channel,
    from: { email: addr(e.from) },
    text,
    subject: e.subject,
    html: e.html ?? null,
    kind: "email",
    providerMessageId: e.message_id ?? null,
    threadRef: e.message_id ?? null,
    inReplyTo: refs,
    occurredAt: e.date ? new Date(e.date) : new Date(),
  });
  if (stored) after(() => triageInbound(stored, text).catch((err: unknown) => console.error("triagem falhou", err)));
  return NextResponse.json({ ok: true, stored: Boolean(stored) });
}
