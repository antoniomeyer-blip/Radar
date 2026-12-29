import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { ProviderError } from "../http";
import { buildMime, newMessageId } from "./mime";
import type { EmailProvider, EmailSendResult, OutgoingEmail, SesCredentials } from "./types";

/** AWS SES v2 (raw MIME). Bounces via SNS → /api/webhooks/email/events?provider=ses. */
export class SesProvider implements EmailProvider {
  readonly name = "smtp_ses" as const;
  private readonly client: SESv2Client;
  constructor(private readonly c: SesCredentials) {
    this.client = new SESv2Client({
      region: c.region,
      ...(c.accessKeyId && c.secretAccessKey
        ? { credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } }
        : {}),
    });
  }

  async send(msg: OutgoingEmail): Promise<EmailSendResult> {
    const messageIdHeader = newMessageId(msg.from);
    try {
      const r = await this.client.send(
        new SendEmailCommand({
          Content: { Raw: { Data: Buffer.from(buildMime(msg, messageIdHeader), "utf8") } },
          ...(this.c.configurationSet ? { ConfigurationSetName: this.c.configurationSet } : {}),
        }),
      );
      return { providerMessageId: r.MessageId ?? messageIdHeader, messageIdHeader };
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number }; message?: string };
      const status = e.$metadata?.httpStatusCode;
      throw new ProviderError(`ses: ${e.name ?? "erro"} ${e.message ?? ""}`, {
        provider: "smtp_ses",
        status,
        retryable: status === undefined || status === 429 || status >= 500,
        deliveryFailure: e.name === "MessageRejected",
      });
    }
  }
}
