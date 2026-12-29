export type Presence = "composing" | "recording" | "paused" | "available";

export interface NumberStatus {
  /** E.164 consultado. */
  number: string;
  exists: boolean | null; // null = provedor não sabe dizer (Cloud API)
  jid?: string;
  isBusiness?: boolean;
}

export interface SendResult {
  providerMessageId: string;
  raw?: unknown;
}

export type ConnectionState = "open" | "connecting" | "close" | "unknown";

export interface QrCodeResult {
  /** data:image/png;base64,... */
  qrDataUrl: string | null;
  pairingCode?: string | null;
  state: ConnectionState;
}

/**
 * Adapter de WhatsApp. Implementações: Evolution API, WAHA (QR Code) e Cloud API oficial.
 * Todos os números entram em E.164 (+5511...).
 */
export interface WhatsAppProvider {
  readonly name: "evolution" | "waha" | "cloud_api" | "simulator";
  /** Dispara presence (ex.: "composing") por `durationMs`. Pode ser no-op. */
  sendPresence(to: string, presence: Presence, durationMs: number): Promise<void>;
  sendText(to: string, text: string): Promise<SendResult>;
  sendImage(to: string, imageUrl: string, caption?: string | null): Promise<SendResult>;
  sendAudio(to: string, audioUrl: string): Promise<SendResult>;
  checkNumberStatus(numbers: string[]): Promise<NumberStatus[]>;
  /** Só canais por QR (Evolution/WAHA). */
  connect?(webhookUrl: string): Promise<QrCodeResult>;
  connectionState?(): Promise<ConnectionState>;
  logout?(): Promise<void>;
}

export interface EvolutionCredentials {
  baseUrl: string;
  apiKey: string;
  instance: string;
}
export interface WahaCredentials {
  baseUrl: string;
  apiKey?: string;
  session: string;
}
export interface CloudApiCredentials {
  accessToken: string;
  phoneNumberId: string;
  wabaId?: string;
  apiVersion?: string;
}
