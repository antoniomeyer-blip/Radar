import { z } from "zod";

// -----------------------------------------------------------------------------
// Enums espelhando os tipos do schema outbound_engine (migration 001/002)
// -----------------------------------------------------------------------------
export const ChannelType = z.enum(["email", "whatsapp_unofficial", "whatsapp_official"]);
export type ChannelType = z.infer<typeof ChannelType>;

export const ChannelStatus = z.enum(["active", "paused_risk", "disconnected"]);
export type ChannelStatus = z.infer<typeof ChannelStatus>;

export const EmailStatus = z.enum(["valid", "catch_all", "invalid", "unverified"]);
export type EmailStatus = z.infer<typeof EmailStatus>;

export const PhoneSource = z.enum(["google_maps", "instagram_bio", "website", "cnpj_filtered"]);
export type PhoneSource = z.infer<typeof PhoneSource>;

export const AuditType = z.enum(["local_presence", "website_conversion", "booking_gap", "broken_funnel"]);
export type AuditType = z.infer<typeof AuditType>;

export const CampaignStatus = z.enum(["draft", "active", "paused", "completed", "archived"]);
export type CampaignStatus = z.infer<typeof CampaignStatus>;

export const CampaignLeadState = z.enum([
  "pending_approval",
  "scheduled",
  "waiting_event",
  "awaiting_permission",
  "replied_ai",
  "replied_human",
  "completed",
  "opted_out",
]);
export type CampaignLeadState = z.infer<typeof CampaignLeadState>;

export const Intent = z.enum(["hot", "positive_permission", "objection", "later", "not_interested", "opt_out"]);
export type Intent = z.infer<typeof Intent>;

export const QueueStatus = z.enum(["queued", "processing", "sent", "failed", "cancelled"]);
export type QueueStatus = z.infer<typeof QueueStatus>;

export const MessageKind = z.enum(["email", "wpp_text", "wpp_image", "wpp_audio", "wpp_document"]);
export type MessageKind = z.infer<typeof MessageKind>;

export const LeadEventType = z.enum([
  "email_sent",
  "email_delivered",
  "email_opened",
  "link_clicked",
  "email_bounced",
  "email_replied",
  "wpp_sent",
  "wpp_delivered",
  "wpp_read",
  "wpp_replied",
  "wpp_failed",
  "opt_out",
]);
export type LeadEventType = z.infer<typeof LeadEventType>;

export const WorkspaceRole = z.enum(["owner", "admin", "member", "viewer"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

// -----------------------------------------------------------------------------
// Payload da fila outbound_engine.outbound_queue
// -----------------------------------------------------------------------------
export const Bubble = z.string().trim().min(1).max(1000);

export const QueuePayload = z.object({
  bubbles: z.array(Bubble).max(12).default([]),
  image_url: z.string().url().nullable().default(null),
  image_caption: z.string().max(1000).nullable().optional(),
  audio_url: z.string().url().nullable().default(null),
  email_subject: z.string().max(300).nullable().default(null),
  email_html: z.string().nullable().default(null),
  email_text: z.string().nullable().optional(),
  /** E-mail: Message-ID a responder (mantém o thread). */
  in_reply_to: z.string().nullable().optional(),
  /** Marca de origem: passo da cadência, entrega Troia, resposta manual etc. */
  origin: z.enum(["cadence_step", "trojan_hook", "trojan_delivery", "manual_reply", "ai_reply"]).optional(),
  step_index: z.number().int().min(0).optional(),
});
export type QueuePayload = z.infer<typeof QueuePayload>;

// -----------------------------------------------------------------------------
// Horário comercial por canal
// -----------------------------------------------------------------------------
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const Weekday = z.enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]);
export type Weekday = z.infer<typeof Weekday>;

export const BusinessHours = z.object({
  tz: z.string().default("America/Sao_Paulo"),
  days: z.partialRecord(Weekday, z.array(z.tuple([HHMM, HHMM]))).default({}),
  /** Datas YYYY-MM-DD sem envio (feriados). */
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
});
export type BusinessHours = z.infer<typeof BusinessHours>;

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  tz: "America/Sao_Paulo",
  days: {
    mon: [["08:30", "18:00"]],
    tue: [["08:30", "18:00"]],
    wed: [["08:30", "18:00"]],
    thu: [["08:30", "18:00"]],
    fri: [["08:30", "18:00"]],
  },
  holidays: [],
};

// -----------------------------------------------------------------------------
// Campanha: ICP, gatilhos e Cadência Líquida
// -----------------------------------------------------------------------------
export const IcpConfig = z.object({
  /** Busca livre no Google Maps (ex.: "clínica odontológica"). */
  search_terms: z.array(z.string().min(2)).min(1),
  cities: z.array(z.string().min(2)).min(1),
  state: z.string().length(2).optional(),
  cnaes: z.array(z.string()).default([]),
  min_rating: z.number().min(0).max(5).optional(),
  max_leads: z.number().int().min(1).max(2000).default(100),
  require_website: z.boolean().default(false),
  instagram_lookup: z.boolean().default(true),
  /** Nota de interesse em cursos (Instagram, LinkedIn e Google) para cada lead captado. */
  learning_score: z.boolean().default(true),
});
export type IcpConfig = z.infer<typeof IcpConfig>;

export const CadenceStep = z.object({
  channel: z.enum(["whatsapp", "email"]),
  /** Horas após o passo anterior (ou após a aprovação no passo 0). */
  delay_h: z.number().min(0).max(24 * 30),
  /** Balões (WhatsApp) com placeholders {{first_name}}, {{company}}, {{city}}. */
  bubbles: z.array(z.string()).default([]),
  email_subject: z.string().optional(),
  email_body: z.string().optional(),
});
export type CadenceStep = z.infer<typeof CadenceStep>;

export const CadenceRules = z.object({
  steps: z.array(CadenceStep).default([]),
  accelerate_on: z
    .object({ opens: z.number().int().min(1).default(2), click: z.boolean().default(true) })
    .default({ opens: 2, click: true }),
  stop_on_reply: z.boolean().default(true),
  /** Dias para retomar quando a intenção é "later". */
  later_snooze_days: z.number().int().min(1).max(90).default(7),
  auto_reply_ai: z.boolean().default(false),
});
export type CadenceRules = z.infer<typeof CadenceRules>;

// -----------------------------------------------------------------------------
// Cavalo de Troia & Modo Sombra
// -----------------------------------------------------------------------------
export const DetectedGap = z.object({
  title: z.string().min(3).max(90),
  detail: z.string().min(3).max(240),
  evidence_ref: z.string().min(1),
  severity: z.enum(["high", "medium"]),
});
export type DetectedGap = z.infer<typeof DetectedGap>;

export const ToneRules = z.object({
  greetings: z.array(z.string()).default([]),
  signoffs: z.array(z.string()).default([]),
  avg_bubble_chars: z.number().min(1).default(80),
  avg_bubbles_per_turn: z.number().min(1).default(2),
  slang: z.array(z.string()).default([]),
  regionalisms: z.array(z.string()).default([]),
  emoji_rate: z.number().min(0).max(1).default(0.1),
  formality: z.enum(["informal", "neutral", "formal"]).default("neutral"),
  objection_style: z.string().default(""),
  examples: z.array(z.string()).default([]),
});
export type ToneRules = z.infer<typeof ToneRules>;
