export interface OutgoingEmail {
  from: string; // "Nome <email@dominio>" ou só e-mail
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** Message-ID ao qual responder (mantém o thread no cliente do lead). */
  inReplyTo?: string | null;
  references?: string[];
  headers?: Record<string, string>;
}

export interface EmailSendResult {
  providerMessageId: string;
  /** Message-ID RFC 5322 (para casar respostas inbound). */
  messageIdHeader: string;
}

export interface EmailProvider {
  readonly name: "google" | "microsoft" | "smtp_resend" | "smtp_ses";
  send(msg: OutgoingEmail): Promise<EmailSendResult>;
}

export interface OAuthCredentials {
  refreshToken: string;
  /** Opcional: por canal; senão usa OE_GOOGLE_CLIENT_ID/SECRET ou OE_MS_CLIENT_ID/SECRET. */
  clientId?: string;
  clientSecret?: string;
  tenant?: string;
}
export interface ResendCredentials {
  apiKey: string;
}
export interface SesCredentials {
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  configurationSet?: string;
}
