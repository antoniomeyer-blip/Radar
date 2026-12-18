import { digitsOnly } from "@radar/shared";
import { fetchJson, ProviderError } from "../http";
import type { ConnectionState, EvolutionCredentials, NumberStatus, Presence, QrCodeResult, SendResult, WhatsAppProvider } from "./types";

interface EvolutionKey {
  key?: { id?: string };
}

/** Evolution API v2 (Baileys) — https://doc.evolution-api.com */
export class EvolutionProvider implements WhatsAppProvider {
  readonly name = "evolution" as const;
  constructor(private readonly c: EvolutionCredentials) {}

  private url(path: string): string {
    return `${this.c.baseUrl.replace(/\/$/, "")}${path}/${encodeURIComponent(this.c.instance)}`;
  }
  private req<T>(path: string, body?: unknown, method?: string): Promise<T> {
    return fetchJson<T>(this.url(path), { provider: "evolution", headers: { apikey: this.c.apiKey }, body, method });
  }

  async sendPresence(to: string, presence: Presence, durationMs: number): Promise<void> {
    // A Evolution mantém o "digitando…" pelo `delay` e só responde depois dele.
    await this.req("/chat/sendPresence", { number: digitsOnly(to), presence, delay: durationMs });
  }

  async sendText(to: string, text: string): Promise<SendResult> {
    const r = await this.req<EvolutionKey>("/message/sendText", { number: digitsOnly(to), text, linkPreview: false });
    return { providerMessageId: idOf(r), raw: r };
  }

  async sendImage(to: string, imageUrl: string, caption?: string | null): Promise<SendResult> {
    const r = await this.req<EvolutionKey>("/message/sendMedia", {
      number: digitsOnly(to),
      mediatype: "image",
      mimetype: "image/png",
      media: imageUrl,
      fileName: "diagnostico.png",
      caption: caption ?? "",
    });
    return { providerMessageId: idOf(r), raw: r };
  }

  async sendAudio(to: string, audioUrl: string): Promise<SendResult> {
    const r = await this.req<EvolutionKey>("/message/sendWhatsAppAudio", { number: digitsOnly(to), audio: audioUrl });
    return { providerMessageId: idOf(r), raw: r };
  }

  async checkNumberStatus(numbers: string[]): Promise<NumberStatus[]> {
    const r = await this.req<Array<{ exists: boolean; jid?: string; number: string }>>("/chat/whatsappNumbers", {
      numbers: numbers.map(digitsOnly),
    });
    return numbers.map((n) => {
      const hit = r.find((x) => digitsOnly(x.number) === digitsOnly(n) || x.jid?.startsWith(digitsOnly(n)));
      return { number: n, exists: hit?.exists ?? false, jid: hit?.jid };
    });
  }

  async connect(webhookUrl: string): Promise<QrCodeResult> {
    try {
      await fetchJson(`${this.c.baseUrl.replace(/\/$/, "")}/instance/create`, {
        provider: "evolution",
        headers: { apikey: this.c.apiKey },
        body: {
          instanceName: this.c.instance,
          integration: "WHATSAPP-BAILEYS",
          qrcode: true,
          webhook: {
            url: webhookUrl,
            byEvents: false,
            base64: false,
            events: ["MESSAGES_UPSERT", "MESSAGES_UPDATE", "CONNECTION_UPDATE", "SEND_MESSAGE"],
          },
        },
      });
    } catch (err) {
      // 403/409: instância já existe — segue para /instance/connect.
      if (!(err instanceof ProviderError) || ![400, 403, 409].includes(err.opts.status ?? 0)) throw err;
    }
    const r = await this.req<{ base64?: string; pairingCode?: string; instance?: { state?: string } }>("/instance/connect", undefined, "GET");
    return {
      qrDataUrl: r.base64 ? (r.base64.startsWith("data:") ? r.base64 : `data:image/png;base64,${r.base64}`) : null,
      pairingCode: r.pairingCode ?? null,
      state: r.base64 ? "connecting" : normalizeState(r.instance?.state),
    };
  }

  async connectionState(): Promise<ConnectionState> {
    const r = await this.req<{ instance?: { state?: string } }>("/instance/connectionState", undefined, "GET");
    return normalizeState(r.instance?.state);
  }

  async logout(): Promise<void> {
    await this.req("/instance/logout", undefined, "DELETE");
  }
}

function idOf(r: EvolutionKey): string {
  const id = r?.key?.id;
  if (!id) throw new ProviderError("evolution: resposta sem key.id", { provider: "evolution", retryable: false, body: r });
  return id;
}

function normalizeState(s?: string): ConnectionState {
  if (s === "open" || s === "connecting" || s === "close") return s;
  return "unknown";
}
