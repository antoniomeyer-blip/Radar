/**
 * Tipos das tabelas do schema outbound_engine (migrations 001 a 004).
 * Mantidos à mão porque o banco é Neon (sem `supabase gen types`).
 * Regra: toda coluna nova numa migration entra aqui no mesmo commit.
 */
import type {
  AuditType,
  CampaignLeadState,
  CampaignStatus,
  ChannelStatus,
  ChannelType,
  EmailStatus,
  Intent,
  LeadEventType,
  MessageKind,
  PhoneSource,
  QueuePayload,
  QueueStatus,
  WorkspaceRole,
} from "@radar/shared";

export type Uuid = string;
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export interface AuthUser {
  id: Uuid;
  email: string | null;
  password_hash: string | null;
  display_name: string | null;
  must_change_password: boolean;
  session_version: number;
  failed_attempts: number;
  locked_until: Date | null;
  last_sign_in_at: Date | null;
  created_at: Date;
}

export interface Workspace {
  id: Uuid;
  name: string;
  slug: string | null;
  timezone: string;
  settings: Record<string, Json>;
  created_by: Uuid;
  created_at: Date;
  updated_at: Date;
}

export interface WorkspaceMember {
  workspace_id: Uuid;
  user_id: Uuid;
  role: WorkspaceRole;
  created_at: Date;
}

export interface VoiceProfile {
  id: Uuid;
  workspace_id: Uuid;
  owner_user_id: Uuid | null;
  name: string;
  tone_rules: Record<string, Json>;
  source_sample_size: number;
  trained_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface Channel {
  id: Uuid;
  workspace_id: Uuid;
  type: ChannelType;
  identifier: string;
  display_name: string | null;
  provider: ChannelProvider;
  credentials_encrypted: Uint8Array | null;
  daily_limit: number;
  sent_today: number;
  warmup_stage: number;
  warmup_auto: boolean;
  warmup_target: number;
  warmup_good_days: number;
  warmup_checked_at: Date;
  health_score: number;
  status: ChannelStatus;
  paused_until: Date | null;
  consecutive_failures: number;
  business_hours: Record<string, Json>;
  voice_clone_id: Uuid | null;
  dns_health: Record<string, Json>;
  last_sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
export type ChannelProvider = "evolution" | "waha" | "cloud_api" | "google" | "microsoft" | "smtp_resend" | "smtp_ses" | "simulator";
/** Colunas que `authenticated` pode ler (sem credentials_encrypted). */
export type ChannelPublic = Omit<Channel, "credentials_encrypted">;

export type LegalBasis = "legitimate_interest" | "consent" | "contract";

export interface Lead {
  id: Uuid;
  workspace_id: Uuid;
  cnpj: string | null;
  cnpj_root: string | null;
  company_name: string;
  trade_name: string | null;
  decision_maker_name: string | null;
  role: string | null;
  email: string | null;
  email_status: EmailStatus;
  whatsapp_e164: string | null;
  whatsapp_valid: boolean | null;
  whatsapp_checked_at: Date | null;
  phone_source: PhoneSource | null;
  website_url: string | null;
  instagram_handle: string | null;
  city: string | null;
  state: string | null;
  enrichment_data: Record<string, Json>;
  opt_out: boolean;
  opt_out_at: Date | null;
  legal_basis: LegalBasis;
  legal_basis_note: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface Campaign {
  id: Uuid;
  workspace_id: Uuid;
  name: string;
  icp_config: Record<string, Json>;
  offer_context: string | null;
  trojan_enabled: boolean;
  gap_detector_enabled: boolean;
  cadence_rules: Record<string, Json>;
  voice_profile_id: Uuid | null;
  status: CampaignStatus;
  created_by: Uuid | null;
  created_at: Date;
  updated_at: Date;
}

export interface TrojanAudit {
  id: Uuid;
  workspace_id: Uuid;
  lead_id: Uuid;
  campaign_id: Uuid | null;
  audit_type: AuditType;
  raw_evidence: Record<string, Json>;
  detected_gaps: Json[];
  screenshot_path: string | null;
  asset_image_url: string | null;
  hook_bubbles: string[];
  delivery_bubbles: string[];
  asset_delivered: boolean;
  delivered_at: Date | null;
  model_meta: Record<string, Json>;
  created_at: Date;
  updated_at: Date;
}

export interface CampaignLead {
  id: Uuid;
  workspace_id: Uuid;
  campaign_id: Uuid;
  lead_id: Uuid;
  trojan_audit_id: Uuid | null;
  assigned_email_channel_id: Uuid | null;
  assigned_wpp_channel_id: Uuid | null;
  current_step: number;
  state: CampaignLeadState;
  intent_classification: Intent | null;
  intent_confidence: number | null;
  next_action_at: Date | null;
  context_summary: string | null;
  email_open_count: number;
  last_event_at: Date | null;
  approved_by: Uuid | null;
  approved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface OutboundJob {
  id: Uuid;
  workspace_id: Uuid;
  campaign_lead_id: Uuid | null;
  channel_id: Uuid;
  channel_type: ChannelType;
  payload: QueuePayload;
  scheduled_for: Date;
  status: QueueStatus;
  priority: number;
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
  locked_by: string | null;
  locked_at: Date | null;
  error_log: Json[];
  provider_message_ids: string[] | null;
  sent_at: Date | null;
  cancelled_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface Message {
  id: Uuid;
  workspace_id: Uuid;
  lead_id: Uuid;
  campaign_lead_id: Uuid | null;
  channel_id: Uuid | null;
  queue_id: Uuid | null;
  direction: "outbound" | "inbound";
  kind: MessageKind;
  subject: string | null;
  body_text: string | null;
  body_html: string | null;
  media_url: string | null;
  provider_message_id: string | null;
  thread_ref: string | null;
  is_ai_draft: boolean;
  sent_by: Uuid | null;
  occurred_at: Date;
  created_at: Date;
}

export interface LeadEvent {
  id: Uuid;
  workspace_id: Uuid;
  lead_id: Uuid;
  campaign_lead_id: Uuid | null;
  message_id: Uuid | null;
  channel_id: Uuid | null;
  event_type: LeadEventType;
  metadata: Record<string, Json>;
  dedupe_key: string | null;
  occurred_at: Date;
  created_at: Date;
}

export interface ChannelHealth {
  channel_id: Uuid;
  workspace_id: Uuid;
  type: ChannelType;
  identifier: string;
  status: ChannelStatus;
  health_score: number;
  daily_limit: number;
  sent_today: number;
  paused_until: Date | null;
  consecutive_failures: number;
  sent_count: string; // bigint
  bounce_count: string; // bigint
  bounce_rate_last50: string | null; // numeric
}

export interface Asset {
  id: Uuid;
  workspace_id: Uuid;
  lead_id: Uuid | null;
  bucket: "outbound-audit-raw" | "outbound-audit-assets";
  kind: "mobile_screenshot" | "trojan_card" | "raw_html" | "audio" | "other";
  mime_type: string;
  byte_size: number;
  sha256: string;
  content: Uint8Array;
  created_at: Date;
}

export type ScrapeJobKind = "collect" | "audit" | "validate" | "card" | "profile";
export type ScrapeJobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export interface ScrapeJob {
  id: Uuid;
  workspace_id: Uuid;
  campaign_id: Uuid | null;
  lead_id: Uuid | null;
  kind: ScrapeJobKind;
  input: Record<string, Json>;
  status: ScrapeJobStatus;
  attempts: number;
  result: Record<string, Json>;
  error: string | null;
  locked_by: string | null;
  run_after: Date;
  started_at: Date | null;
  finished_at: Date | null;
  created_by: Uuid | null;
  created_at: Date;
  updated_at: Date;
}

export interface LeadLearningScore {
  lead_id: Uuid;
  workspace_id: Uuid;
  linkedin_url: string | null;
  linkedin_text: string | null;
  status: "pending" | "collected" | "scored" | "insufficient" | "failed";
  score: number | null;
  history_score: number | null;
  intent_score: number | null;
  band: "high" | "medium" | "low" | null;
  confidence: "high" | "medium" | "low" | null;
  summary: string | null;
  signals: Json[];
  sources: Record<string, Json>;
  model_meta: Record<string, Json>;
  error: string | null;
  collected_at: Date | null;
  scored_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ChannelAlert {
  id: Uuid;
  workspace_id: Uuid;
  channel_id: Uuid;
  kind: "email_bounce_breaker" | "wpp_failure_breaker" | "disconnected" | "dns";
  details: Record<string, Json>;
  created_at: Date;
  resolved_at: Date | null;
}

export interface WorkerHeartbeat {
  worker_id: string;
  instance: string;
  meta: Record<string, Json>;
  last_seen: Date;
}
