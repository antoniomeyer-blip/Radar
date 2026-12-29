import { digitsOnly } from "@radar/shared";
import { fetchJson, ProviderError } from "../http";
import type { CloudApiCredentials, NumberStatus, Presence, SendResult, WhatsAppProvider } from "./types";

/**
 * WhatsApp Cloud API oficial (Meta). Observações:
 * - Primeiro contato fora da janela de 24h exige template aprovado (sendTemplate).
 * - "digitando…" só existe como resposta a uma mensagem recebida (typing_indicator),
 *   então sendPresence é no-op sem `lastInboundMessageId`.
 * - Não há verificação de número: checkNumberStatus devolve exists = null.
 */
export class CloudApiProvider implements WhatsAppProvider {
  readonly name = "cloud_api" as const;
  lastInboundMessageId: string | null = null;
  constructor(private readonly c: CloudApiCredentials) {}

  private async post(body: Record<string, unknown>): Promise<SendResult> {
    const v = this.c.apiVersion ?? "v23.0";
    const r = await fetchJson<{ messages?: Array<{ id: string }>; error?: { code?: number } }>(
      `https://graph.facebook.com/${v}/${this.c.phoneNumberId}/messages`,
      { provider: "cloud_api", headers: { authorization: `Bearer ${this.c.accessToken}` }, body: { messaging_product: "whatsapp", ...body } },
    ).catch((err: unknown) => {
      if (err instanceof ProviderError) {
        const code = (err.opts.body as { error?: { code?: number } } | undefined)?.error?.code;
        // 131026 = destinatário não pode receber; 131047 = fora da janela de 24h
        if (code === 131026 || code === 131047) {
          throw new ProviderError(err.message, { ...err.opts, retryable: false, deliveryFailure: true });
        }
      }
      throw err;
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new ProviderError("cloud_api: resposta sem id", { provider: "cloud_api", retryable: false, body: r });
    return { providerMessageId: id, raw: r };
  }

  async sendPresence(_to: string, _presence: Presence, _durationMs: number): Promise<void> {
    if (!this.lastInboundMessageId) return;
    const v = this.c.apiVersion ?? "v23.0";
    await fetchJson(`https://graph.facebook.com/${v}/${this.c.phoneNumberId}/messages`, {
      provider: "cloud_api",
      headers: { authorization: `Bearer ${this.c.accessToken}` },
      body: { messaging_product: "whatsapp", status: "read", message_id: this.lastInboundMessageId, typing_indicator: { type: "text" } },
    });
  }

  sendText(to: string, text: string): Promise<SendResult> {
    return this.post({ to: digitsOnly(to), type: "text", text: { body: text, preview_url: false } });
  }
  sendImage(to: string, imageUrl: string, caption?: string | null): Promise<SendResult> {
    return this.post({ to: digitsOnly(to), type: "image", image: { link: imageUrl, ...(caption ? { caption } : {}) } });
  }
  sendAudio(to: string, audioUrl: string): Promise<SendResult> {
    return this.post({ to: digitsOnly(to), type: "audio", audio: { link: audioUrl } });
  }
  sendTemplate(to: string, name: string, language = "pt_BR", bodyParams: string[] = []): Promise<SendResult> {
    return this.post({
      to: digitsOnly(to),
      type: "template",
      template: {
        name,
        language: { code: language },
        components: bodyParams.length ? [{ type: "body", parameters: bodyParams.map((t) => ({ type: "text", text: t })) }] : [],
      },
    });
  }
  async checkNumberStatus(numbers: string[]): Promise<NumberStatus[]> {
    return numbers.map((number) => ({ number, exists: null }));
  }
}
