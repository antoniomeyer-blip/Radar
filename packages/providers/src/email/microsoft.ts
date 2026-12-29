import { fetchJson } from "../http";
import { refreshAccessToken } from "./oauth";
import type { EmailProvider, EmailSendResult, OAuthCredentials, OutgoingEmail } from "./types";

function addr(a: string): { emailAddress: { address: string; name?: string } } {
  const m = /^(.*)<([^>]+)>\s*$/.exec(a);
  return m ? { emailAddress: { address: m[2]!.trim(), name: m[1]!.trim() || undefined } } : { emailAddress: { address: a.trim() } };
}

/** Microsoft 365 / Outlook via Graph (Mail.Send). Cria rascunho para obter o Message-ID e envia. */
export class MicrosoftProvider implements EmailProvider {
  readonly name = "microsoft" as const;
  constructor(private readonly c: OAuthCredentials & { clientId: string; clientSecret: string }) {}

  async send(msg: OutgoingEmail): Promise<EmailSendResult> {
    const token = await refreshAccessToken({
      provider: "microsoft",
      ...this.c,
      scope: "offline_access https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.ReadWrite",
    });
    const headers = { authorization: `Bearer ${token}` };
    const customHeaders = Object.entries(msg.headers ?? {})
      .filter(([k]) => /^x-/i.test(k))
      .map(([name, value]) => ({ name, value }));
    const draft = await fetchJson<{ id: string; internetMessageId: string }>("https://graph.microsoft.com/v1.0/me/messages", {
      provider: "microsoft",
      headers,
      body: {
        subject: msg.subject,
        body: { contentType: "HTML", content: msg.html },
        toRecipients: [addr(msg.to)],
        ...(customHeaders.length ? { internetMessageHeaders: customHeaders } : {}),
        ...(msg.inReplyTo ? { singleValueExtendedProperties: [{ id: "String 0x1042", value: msg.inReplyTo }] } : {}),
      },
    });
    await fetchJson(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(draft.id)}/send`, {
      provider: "microsoft",
      headers,
      method: "POST",
      rawBody: "",
    });
    return { providerMessageId: draft.id, messageIdHeader: draft.internetMessageId };
  }
}
