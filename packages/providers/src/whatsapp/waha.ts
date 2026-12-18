import { digitsOnly, sleep } from "@radar/shared";
import { fetchJson, ProviderError } from "../http";
import type { ConnectionState, NumberStatus, Presence, QrCodeResult, SendResult, WahaCredentials, WhatsAppProvider } from "./types";

/** WAHA (WhatsApp HTTP API) — https://waha.devlike.pro */
export class WahaProvider implements WhatsAppProvider {
  readonly name = "waha" as const;
  constructor(private readonly c: WahaCredentials) {}

  private req<T>(path: string, body?: unknown, method?: string): Promise<T> {
    return fetchJson<T>(`${this.c.baseUrl.replace(/\/$/, "")}${path}`, {
      provider: "waha",
      headers: this.c.apiKey ? { "x-api-key": this.c.apiKey } : {},
      body,
      method,
    });
  }
  private chatId(to: string): string {
    return `${digitsOnly(to)}@c.us`;
  }

  async sendPresence(to: string, presence: Presence, durationMs: number): Promise<void> {
    const chatId = this.chatId(to);
    if (presence === "composing" || presence === "recording") {
      await this.req("/api/startTyping", { session: this.c.session, chatId });
      await sleep(durationMs);
      await this.req("/api/stopTyping", { session: this.c.session, chatId });
    }
  }

  async sendText(to: string, text: string): Promise<SendResult> {
    const r = await this.req<{ id?: string | { _serialized?: string } }>("/api/sendText", {
      session: this.c.session,
      chatId: this.chatId(to),
      text,
      linkPreview: false,
    });
    return { providerMessageId: idOf(r), raw: r };
  }

  async sendImage(to: string, imageUrl: string, caption?: string | null): Promise<SendResult> {
    const r = await this.req<{ id?: string | { _serialized?: string } }>("/api/sendImage", {
      session: this.c.session,
      chatId: this.chatId(to),
      file: { url: imageUrl, mimetype: "image/png", filename: "diagnostico.png" },
      caption: caption ?? undefined,
    });
    return { providerMessageId: idOf(r), raw: r };
  }

  async sendAudio(to: string, audioUrl: string): Promise<SendResult> {
    const r = await this.req<{ id?: string | { _serialized?: string } }>("/api/sendVoice", {
      session: this.c.session,
      chatId: this.chatId(to),
      file: { url: audioUrl },
      convert: true,
    });
    return { providerMessageId: idOf(r), raw: r };
  }

  async checkNumberStatus(numbers: string[]): Promise<NumberStatus[]> {
    const out: NumberStatus[] = [];
    for (const n of numbers) {
      const r = await this.req<{ numberExists: boolean; chatId?: string }>(
        `/api/contacts/check-exists?phone=${digitsOnly(n)}&session=${encodeURIComponent(this.c.session)}`,
      );
      out.push({ number: n, exists: r.numberExists, jid: r.chatId });
    }
    return out;
  }

  async connect(webhookUrl: string): Promise<QrCodeResult> {
    try {
      await this.req("/api/sessions", {
        name: this.c.session,
        start: true,
        config: { webhooks: [{ url: webhookUrl, events: ["message", "message.ack", "session.status"] }] },
      });
    } catch (err) {
      if (!(err instanceof ProviderError) || ![409, 422].includes(err.opts.status ?? 0)) throw err;
    }
    const state = await this.connectionState();
    if (state === "open") return { qrDataUrl: null, state };
    const qr = await this.req<{ mimetype?: string; data?: string }>(`/api/${encodeURIComponent(this.c.session)}/auth/qr?format=image`);
    return { qrDataUrl: qr.data ? `data:${qr.mimetype ?? "image/png"};base64,${qr.data}` : null, state: "connecting" };
  }

  async connectionState(): Promise<ConnectionState> {
    const r = await this.req<{ status?: string }>(`/api/sessions/${encodeURIComponent(this.c.session)}`);
    if (r.status === "WORKING") return "open";
    if (r.status === "SCAN_QR_CODE" || r.status === "STARTING") return "connecting";
    if (r.status === "STOPPED" || r.status === "FAILED") return "close";
    return "unknown";
  }

  async logout(): Promise<void> {
    await this.req(`/api/sessions/${encodeURIComponent(this.c.session)}/logout`, {});
  }
}

function idOf(r: { id?: string | { _serialized?: string } }): string {
  const id = typeof r.id === "string" ? r.id : r.id?._serialized;
  if (!id) throw new ProviderError("waha: resposta sem id", { provider: "waha", retryable: false, body: r });
  return id;
}
