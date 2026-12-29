import { z } from "zod";

const Env = z.object({
  OE_INSTANCE_NAME: z.string().default("outbound-dispatcher"),
  OE_WORKER_ID: z.string().default("dispatcher-1"),
  OE_DATABASE_URL: z.string().min(1, "OE_DATABASE_URL é obrigatório"),
  OE_POLL_INTERVAL_MS: z.coerce.number().int().min(250).default(5000),
  OE_CHANNEL_REFRESH_MS: z.coerce.number().int().min(1000).default(30_000),
  OE_JITTER_MIN_MS: z.coerce.number().int().min(0).default(45_000),
  OE_JITTER_MAX_MS: z.coerce.number().int().min(0).default(180_000),
  OE_EMAIL_JITTER_MIN_MS: z.coerce.number().int().min(0).default(20_000),
  OE_EMAIL_JITTER_MAX_MS: z.coerce.number().int().min(0).default(90_000),
  OE_COMPOSING_MIN_MS: z.coerce.number().int().default(1500),
  OE_COMPOSING_MAX_MS: z.coerce.number().int().default(6000),
  OE_COMPOSING_MS_PER_CHAR: z.coerce.number().int().default(40),
  OE_CREDENTIALS_KEY: z.string().min(1, "OE_CREDENTIALS_KEY é obrigatório"),
  OE_APP_URL: z.string().url(),
  OE_TRACKING_SECRET: z.string().min(16, "OE_TRACKING_SECRET precisa de 16+ caracteres"),
  OE_GOOGLE_CLIENT_ID: z.string().optional(),
  OE_GOOGLE_CLIENT_SECRET: z.string().optional(),
  OE_MS_CLIENT_ID: z.string().optional(),
  OE_MS_CLIENT_SECRET: z.string().optional(),
  OE_RESEND_API_KEY: z.string().optional(),
  OE_LOG_LEVEL: z.string().default("info"),
});
export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = Env.safeParse(env);
  if (!r.success) {
    throw new Error(`Config inválida do outbound-dispatcher:\n${r.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }
  return r.data;
}
