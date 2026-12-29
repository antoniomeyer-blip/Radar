import { fetchJson } from "../http";
import { buildMime, newMessageId } from "./mime";
import { refreshAccessToken } from "./oauth";
import type { EmailProvider, EmailSendResult, OAuthCredentials, OutgoingEmail } from "./types";

/** Google Workspace / Gmail via OAuth (gmail.send). */
export class GmailProvider implements EmailProvider {
  readonly name = "google" as const;
  constructor(private readonly c: OAuthCredentials & { clientId: string; clientSecret: string }) {}

  async send(msg: OutgoingEmail): Promise<EmailSendResult> {
    const token = await refreshAccessToken({ provider: "google", ...this.c });
    const messageIdHeader = newMessageId(msg.from);
    const raw = Buffer.from(buildMime(msg, messageIdHeader), "utf8").toString("base64url");
    const r = await fetchJson<{ id: string; threadId: string }>("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      provider: "google",
      headers: { authorization: `Bearer ${token}` },
      body: { raw },
    });
    return { providerMessageId: r.id, messageIdHeader };
  }
}
