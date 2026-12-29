import "server-only";
import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().url().default("http://localhost:3000"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET precisa de 32+ caracteres"),
  OE_CREDENTIALS_KEY: z.string().min(1),
  OE_TRACKING_SECRET: z.string().min(16),
  OE_INTERNAL_API_TOKEN: z.string().min(16).optional(),
  OE_SCRAPER_URL: z.string().default("http://127.0.0.1:8080"),
  WEBHOOK_SECRET_EVOLUTION: z.string().optional(),
  WEBHOOK_SECRET_WAHA: z.string().optional(),
  WA_CLOUD_VERIFY_TOKEN: z.string().optional(),
  WA_CLOUD_APP_SECRET: z.string().optional(),
  WEBHOOK_SECRET_RESEND: z.string().optional(),
  WEBHOOK_SECRET_EMAIL_INBOUND: z.string().optional(),
  WEBHOOK_SECRET_SES: z.string().optional(),
  EVOLUTION_BASE_URL: z.string().optional(),
  EVOLUTION_API_KEY: z.string().optional(),
  WAHA_BASE_URL: z.string().optional(),
  WAHA_API_KEY: z.string().optional(),
  OE_GOOGLE_CLIENT_ID: z.string().optional(),
  OE_GOOGLE_CLIENT_SECRET: z.string().optional(),
  OE_MS_CLIENT_ID: z.string().optional(),
  OE_MS_CLIENT_SECRET: z.string().optional(),
  OE_RESEND_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
});
export type Env = z.infer<typeof Env>;

let cached: Env | null = null;
export function env(): Env {
  if (!cached) {
    const r = Env.safeParse(process.env);
    if (!r.success) {
      throw new Error(`Variáveis de ambiente inválidas:\n${r.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
    }
    cached = { ...r.data, APP_URL: r.data.APP_URL.replace(/\/$/, "") };
  }
  return cached;
}

export function opsConfig() {
  const e = env();
  return { appUrl: e.APP_URL, signingSecret: e.OE_TRACKING_SECRET };
}
