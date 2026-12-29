import { GmailProvider } from "./gmail";
import { MicrosoftProvider } from "./microsoft";
import { ResendProvider } from "./resend";
import { SesProvider } from "./ses";
import type { EmailProvider, OAuthCredentials, ResendCredentials, SesCredentials } from "./types";

export * from "./types";
export * from "./mime";
export * from "./oauth";
export { GmailProvider, MicrosoftProvider, ResendProvider, SesProvider };

export type EmailCredentials =
  | ({ provider: "google" } & OAuthCredentials)
  | ({ provider: "microsoft" } & OAuthCredentials)
  | ({ provider: "smtp_resend" } & Partial<ResendCredentials>)
  | ({ provider: "smtp_ses" } & SesCredentials);

export interface EmailEnv {
  googleClientId?: string;
  googleClientSecret?: string;
  msClientId?: string;
  msClientSecret?: string;
  resendApiKey?: string;
}

export function createEmailProvider(creds: EmailCredentials, env: EmailEnv = {}): EmailProvider {
  switch (creds.provider) {
    case "google": {
      const clientId = creds.clientId ?? env.googleClientId;
      const clientSecret = creds.clientSecret ?? env.googleClientSecret;
      if (!clientId || !clientSecret) throw new Error("Google OAuth sem client id/secret");
      return new GmailProvider({ ...creds, clientId, clientSecret });
    }
    case "microsoft": {
      const clientId = creds.clientId ?? env.msClientId;
      const clientSecret = creds.clientSecret ?? env.msClientSecret;
      if (!clientId || !clientSecret) throw new Error("Microsoft OAuth sem client id/secret");
      return new MicrosoftProvider({ ...creds, clientId, clientSecret });
    }
    case "smtp_resend": {
      const apiKey = creds.apiKey ?? env.resendApiKey;
      if (!apiKey) throw new Error("Resend sem API key");
      return new ResendProvider({ apiKey });
    }
    case "smtp_ses":
      return new SesProvider(creds);
  }
}
