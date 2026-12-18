import { fetchJson } from "../http";
import { htmlToText, newMessageId } from "./mime";
import type { EmailProvider, EmailSendResult, OutgoingEmail, ResendCredentials } from "./types";

/** Resend (SMTP dedicado via API). Bounce/delivered chegam por webhook em /api/webhooks/email/events. */
export class ResendProvider implements EmailProvider {
  readonly name = "smtp_resend" as const;
  constructor(private readonly c: ResendCredentials) {}

  async send(msg: OutgoingEmail): Promise<EmailSendResult> {
    const messageIdHeader = newMessageId(msg.from);
    const r = await fetchJson<{ id: string }>("https://api.resend.com/emails", {
      provider: "smtp_resend",
      headers: { authorization: `Bearer ${this.c.apiKey}` },
      body: {
        from: msg.from,
        to: [msg.to],
        subject: msg.subject,
        html: msg.html,
        text: msg.text ?? htmlToText(msg.html),
        headers: {
          "Message-ID": messageIdHeader,
          ...(msg.inReplyTo ? { "In-Reply-To": msg.inReplyTo, References: msg.inReplyTo } : {}),
          ...msg.headers,
        },
      },
    });
    return { providerMessageId: r.id, messageIdHeader };
  }
}
