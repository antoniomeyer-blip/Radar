import { createHmac } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { recordEngagement } from "@/lib/cadence/engine";
import { serviceTx } from "@/lib/db";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/webhooks/common";

/**
 * Eventos de entrega de e-mail:
 * - Resend (assinatura Svix: svix-id / svix-timestamp / svix-signature)
 * - AWS SES via SNS (?provider=ses&token=WEBHOOK_SECRET_SES)
 * Hard bounce vira lead_events.email_bounced (bounce_type=hard) e marca o e-mail
 * como inválido; o circuit breaker do dispatcher lê a taxa na view channel_health.
 */
function verifySvix(req: NextRequest, raw: string, secret: string): boolean {
  const id = req.headers.get("svix-id");
  const ts = req.headers.get("svix-timestamp");
  const sigs = req.headers.get("svix-signature");
  if (!id || !ts || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
  return sigs.split(" ").some((s) => safeEqual(s.split(",")[1], expected));
}

async function onBounce(providerMessageId: string, hard: boolean, meta: Record<string, unknown>, dedupe: string) {
  await serviceTx(async (tx) => {
    const [m] = await tx<{ id: string; workspace_id: string; lead_id: string; campaign_lead_id: string | null; channel_id: string | null }[]>`
      select id, workspace_id, lead_id, campaign_lead_id, channel_id from outbound_engine.messages
       where provider_message_id = ${providerMessageId} or thread_ref = ${providerMessageId} limit 1`;
    if (!m) return;
    await tx`
      insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, message_id, channel_id, event_type, metadata, dedupe_key)
      values (${m.workspace_id}, ${m.lead_id}, ${m.campaign_lead_id}, ${m.id}, ${m.channel_id}, 'email_bounced',
              ${tx.json({ ...meta, bounce_type: hard ? "hard" : "soft" } as never)}, ${dedupe})
      on conflict (dedupe_key) do nothing`;
    if (hard) await tx`update outbound_engine.leads set email_status = 'invalid' where id = ${m.lead_id}`;
  });
}

async function onDelivered(providerMessageId: string, dedupe: string) {
  await serviceTx(async (tx) => {
    const [m] = await tx<{ id: string; workspace_id: string; lead_id: string; campaign_lead_id: string | null; channel_id: string | null }[]>`
      select id, workspace_id, lead_id, campaign_lead_id, channel_id from outbound_engine.messages where provider_message_id = ${providerMessageId} limit 1`;
    if (!m) return;
    await tx`
      insert into outbound_engine.lead_events (workspace_id, lead_id, campaign_lead_id, message_id, channel_id, event_type, dedupe_key)
      values (${m.workspace_id}, ${m.lead_id}, ${m.campaign_lead_id}, ${m.id}, ${m.channel_id}, 'email_delivered', ${dedupe})
      on conflict (dedupe_key) do nothing`;
  });
}

async function messageIdByProvider(providerMessageId: string): Promise<string | null> {
  const [m] = await serviceTx((tx) => tx<{ id: string }[]>`select id from outbound_engine.messages where provider_message_id = ${providerMessageId} limit 1`);
  return m?.id ?? null;
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const provider = req.nextUrl.searchParams.get("provider") ?? "resend";

  if (provider === "ses") {
    if (!safeEqual(req.nextUrl.searchParams.get("token"), env().WEBHOOK_SECRET_SES)) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    const sns = JSON.parse(raw) as { Type: string; SubscribeURL?: string; Message?: string; MessageId?: string };
    if (sns.Type === "SubscriptionConfirmation" && sns.SubscribeURL) {
      const u = new URL(sns.SubscribeURL);
      if (u.protocol === "https:" && /^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)) await fetch(u);
      return NextResponse.json({ ok: true });
    }
    const n = JSON.parse(sns.Message ?? "{}") as {
      notificationType?: string;
      eventType?: string;
      mail?: { messageId?: string; headers?: Array<{ name: string; value: string }> };
      bounce?: { bounceType?: string; bounceSubType?: string };
    };
    const kind = n.notificationType ?? n.eventType;
    const msgId = n.mail?.messageId;
    if (!msgId) return NextResponse.json({ ok: true });
    if (kind === "Bounce") await onBounce(msgId, n.bounce?.bounceType === "Permanent", { ses: n.bounce }, `ses:${sns.MessageId}`);
    if (kind === "Complaint") await onBounce(msgId, true, { complaint: true }, `ses:${sns.MessageId}`);
    if (kind === "Delivery") await onDelivered(msgId, `ses:${sns.MessageId}`);
    return NextResponse.json({ ok: true });
  }

  const secret = env().WEBHOOK_SECRET_RESEND;
  if (!secret || !verifySvix(req, raw, secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const ev = JSON.parse(raw) as { type: string; data: { email_id: string; bounce?: { type?: string; subType?: string }; click?: { link?: string } } };
  const dedupe = `resend:${req.headers.get("svix-id")}`;
  switch (ev.type) {
    case "email.bounced":
      await onBounce(ev.data.email_id, (ev.data.bounce?.type ?? "Permanent") === "Permanent", { resend: ev.data.bounce ?? null }, dedupe);
      break;
    case "email.complained":
      await onBounce(ev.data.email_id, true, { complaint: true }, dedupe);
      break;
    case "email.delivered":
      await onDelivered(ev.data.email_id, dedupe);
      break;
    case "email.opened":
    case "email.clicked": {
      // Redundante com o pixel/redirect próprios, mas útil se o cliente bloquear imagens.
      const mid = await messageIdByProvider(ev.data.email_id);
      if (mid) {
        await recordEngagement({
          messageId: mid,
          kind: ev.type === "email.opened" ? "email_opened" : "link_clicked",
          metadata: { source: "resend", url: ev.data.click?.link ?? null },
          dedupeKey: dedupe,
        });
      }
      break;
    }
  }
  return NextResponse.json({ ok: true });
}
