"use server";

import { resolveTxt } from "node:dns/promises";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Channel } from "@radar/db";
import { createWhatsAppProvider, type WhatsAppCredentials } from "@radar/providers";
import { decryptJson, encryptJson, loadKey, normalizeBrPhone, stageForLimit } from "@radar/shared";
import { aiEnabled } from "@/lib/ai/client";
import { cloneVoice, lastConversations, parseWhatsappExport } from "@/lib/ai/voice-cloner";
import { isAdmin, requireWorkspace } from "@/lib/auth/session";
import { serviceTx, userTx } from "@/lib/db";
import { env } from "@/lib/env";

export interface ActionState {
  error?: string;
  ok?: string;
  channelId?: string;
  qr?: string | null;
  pairingCode?: string | null;
}

/** Perfis de aquecimento: estágio → limite diário inicial. */
const WARMUP: Record<string, { stage: number; limit: number }> = {
  novo: { stage: 1, limit: 15 },
  aquecendo: { stage: 4, limit: 30 },
  maduro: { stage: 8, limit: 60 },
};

async function adminContext() {
  const ctx = await requireWorkspace();
  if (!isAdmin(ctx.role)) throw new Error("Só administradores conectam canais.");
  return ctx;
}

function webhookUrl(provider: string): string {
  const e = env();
  if (provider === "evolution") return `${e.APP_URL}/api/webhooks/whatsapp/evolution?token=${encodeURIComponent(e.WEBHOOK_SECRET_EVOLUTION ?? "")}`;
  return `${e.APP_URL}/api/webhooks/whatsapp/waha?token=${encodeURIComponent(e.WEBHOOK_SECRET_WAHA ?? "")}`;
}

export async function connectWhatsappAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let ctx;
  try {
    ctx = await adminContext();
  } catch (e) {
    return { error: (e as Error).message };
  }
  const e = env();
  const provider = z.enum(["evolution", "waha", "cloud_api"]).parse(form.get("provider"));
  const number = normalizeBrPhone(String(form.get("number") ?? "")) ?? String(form.get("number") ?? "").replace(/[^\d+]/g, "");
  if (!/^\+\d{10,15}$/.test(number)) return { error: "Número inválido. Use DDD + número." };
  const warm = WARMUP[String(form.get("warmup") ?? "novo")] ?? WARMUP.novo!;
  const key = loadKey(e.OE_CREDENTIALS_KEY);

  const [row] = await serviceTx((tx) => tx<{ id: string }[]>`
    insert into outbound_engine.channels (workspace_id, type, identifier, display_name, provider, daily_limit, warmup_stage, warmup_auto, status)
    values (${ctx.workspace.id}, ${provider === "cloud_api" ? "whatsapp_official" : "whatsapp_unofficial"}, ${number},
            ${String(form.get("display_name") ?? "").trim() || null}, ${provider}, ${warm.limit}, ${warm.stage}, true,
            ${provider === "cloud_api" ? "active" : "disconnected"})
    on conflict (workspace_id, type, identifier) do update set provider = excluded.provider
    returning id`);
  const channelId = row!.id;

  let creds: WhatsAppCredentials;
  if (provider === "cloud_api") {
    const accessToken = String(form.get("access_token") ?? "").trim();
    const phoneNumberId = String(form.get("phone_number_id") ?? "").trim();
    if (!accessToken || !phoneNumberId) return { error: "Informe o token e o Phone Number ID da Cloud API." };
    creds = { provider, accessToken, phoneNumberId, wabaId: String(form.get("waba_id") ?? "").trim() || undefined };
  } else {
    const baseUrl = String(form.get("base_url") ?? "").trim() || (provider === "evolution" ? e.EVOLUTION_BASE_URL : e.WAHA_BASE_URL);
    const apiKey = String(form.get("api_key") ?? "").trim() || (provider === "evolution" ? e.EVOLUTION_API_KEY : e.WAHA_API_KEY);
    if (!baseUrl) return { error: `Configure a URL do servidor ${provider === "evolution" ? "Evolution" : "WAHA"}.` };
    // Instância/sessão = id do canal: os webhooks chegam identificados.
    creds = provider === "evolution" ? { provider, baseUrl, apiKey: apiKey ?? "", instance: channelId } : { provider, baseUrl, apiKey: apiKey || undefined, session: channelId };
  }
  const { provider: _p, ...secret } = creds;
  await serviceTx((tx) => tx`update outbound_engine.channels set credentials_encrypted = ${encryptJson(secret, key)} where id = ${channelId}`);
  revalidatePath("/channels");

  if (provider === "cloud_api") return { ok: "Canal oficial conectado. Configure o webhook da Meta para /api/webhooks/whatsapp/cloud.", channelId };
  try {
    const wa = createWhatsAppProvider(creds);
    const qr = await wa.connect!(webhookUrl(provider));
    return { ok: qr.state === "open" ? "Já conectado." : "Escaneie o QR Code no WhatsApp do chip.", channelId, qr: qr.qrDataUrl, pairingCode: qr.pairingCode ?? null };
  } catch (err) {
    return { error: `Não consegui falar com o servidor de WhatsApp: ${(err as Error).message}`, channelId };
  }
}

/** Polling do QR: quando o provedor diz "open", o canal vira active. */
export async function pollConnectionAction(channelId: string): Promise<{ state: string; qr?: string | null }> {
  const ctx = await adminContext();
  const [c] = await serviceTx((tx) => tx<Channel[]>`select * from outbound_engine.channels where id = ${channelId} and workspace_id = ${ctx.workspace.id}`);
  if (!c?.credentials_encrypted) return { state: "unknown" };
  const creds = { provider: c.provider, ...decryptJson<Record<string, unknown>>(c.credentials_encrypted, loadKey(env().OE_CREDENTIALS_KEY)) } as WhatsAppCredentials;
  const wa = createWhatsAppProvider(creds);
  const state = (await wa.connectionState?.().catch(() => "unknown")) ?? "unknown";
  if (state === "open" && c.status === "disconnected") {
    await serviceTx((tx) => tx`update outbound_engine.channels set status = 'active' where id = ${c.id}`);
    revalidatePath("/channels");
  }
  return { state };
}

export async function connectSmtpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let ctx;
  try {
    ctx = await adminContext();
  } catch (e) {
    return { error: (e as Error).message };
  }
  const provider = z.enum(["smtp_resend", "smtp_ses"]).parse(form.get("provider"));
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!z.string().email().safeParse(email).success) return { error: "E-mail inválido." };
  const secret =
    provider === "smtp_resend"
      ? { apiKey: String(form.get("api_key") ?? "").trim() || undefined }
      : {
          region: String(form.get("region") ?? "sa-east-1").trim(),
          accessKeyId: String(form.get("access_key_id") ?? "").trim() || undefined,
          secretAccessKey: String(form.get("secret_access_key") ?? "").trim() || undefined,
          configurationSet: String(form.get("configuration_set") ?? "").trim() || undefined,
        };
  const warm = WARMUP[String(form.get("warmup") ?? "novo")] ?? WARMUP.novo!;
  const blob = encryptJson(secret, loadKey(env().OE_CREDENTIALS_KEY));
  await serviceTx((tx) => tx`
    insert into outbound_engine.channels (workspace_id, type, identifier, display_name, provider, credentials_encrypted, daily_limit, warmup_stage, warmup_auto)
    values (${ctx.workspace.id}, 'email', ${email}, ${String(form.get("display_name") ?? "").trim() || null}, ${provider}, ${blob}, ${warm.limit}, ${warm.stage}, true)
    on conflict (workspace_id, type, identifier) do update set credentials_encrypted = excluded.credentials_encrypted, provider = excluded.provider`);
  revalidatePath("/channels");
  return { ok: "Caixa conectada. Rode a checagem de DNS antes de disparar." };
}

async function txt(name: string): Promise<string[]> {
  try {
    return (await resolveTxt(name)).map((r) => r.join(""));
  } catch {
    return [];
  }
}

const DKIM_SELECTORS = ["google", "selector1", "selector2", "resend", "default", "k1", "s1", "s2", "dkim", "mail", "smtp"];

/** Semáforo SPF / DKIM / DMARC do domínio da caixa. */
export async function checkDnsAction(channelId: string): Promise<void> {
  const ctx = await adminContext();
  const [c] = await userTx(ctx.user.id, (tx) => tx<{ identifier: string }[]>`select identifier from outbound_engine.channels where id = ${channelId}`);
  if (!c) return;
  const domain = c.identifier.split("@")[1];
  if (!domain) return;
  const spf = (await txt(domain)).find((t) => t.startsWith("v=spf1")) ?? null;
  const dmarc = (await txt(`_dmarc.${domain}`)).find((t) => t.startsWith("v=DMARC1")) ?? null;
  let dkim: { selector: string; record: string } | null = null;
  for (const s of DKIM_SELECTORS) {
    const r = (await txt(`${s}._domainkey.${domain}`)).find((t) => /v=DKIM1|k=rsa|p=/.test(t));
    if (r) {
      dkim = { selector: s, record: r.slice(0, 80) };
      break;
    }
  }
  const dmarcPolicy = dmarc ? (/p=(none|quarantine|reject)/.exec(dmarc)?.[1] ?? "none") : null;
  const health = {
    spf: spf ? (/[-~]all/.test(spf) ? "ok" : "warn") : "fail",
    spf_record: spf,
    dkim: dkim ? "ok" : "fail",
    dkim_selector: dkim?.selector ?? null,
    dmarc: dmarc ? (dmarcPolicy === "none" ? "warn" : "ok") : "fail",
    dmarc_record: dmarc,
    checked_at: new Date().toISOString(),
  };
  await serviceTx(async (tx) => {
    await tx`update outbound_engine.channels set dns_health = ${tx.json(health)} where id = ${channelId} and workspace_id = ${ctx.workspace.id}`;
    if ([health.spf, health.dkim, health.dmarc].includes("fail")) {
      await tx`insert into outbound_engine.channel_alerts (workspace_id, channel_id, kind, details)
               values (${ctx.workspace.id}, ${channelId}, 'dns', ${tx.json(health)})`;
    }
  });
  revalidatePath("/channels");
}

export async function updateChannelAction(form: FormData): Promise<void> {
  const ctx = await adminContext();
  const id = z.string().uuid().parse(form.get("id"));
  const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].filter((d) => form.get(`day_${d}`) === "on");
  const start = String(form.get("start") ?? "08:30");
  const end = String(form.get("end") ?? "18:00");
  const bh = { tz: "America/Sao_Paulo", days: Object.fromEntries(days.map((d) => [d, [[start, end]]])), holidays: [] };
  // Com o automático ligado, limite e estágio ficam travados na tela e não vêm no formulário.
  const auto = form.get("warmup_auto") === "on";
  const target = z.coerce.number().int().min(1).max(1000).parse(form.get("warmup_target"));
  const limit = form.has("daily_limit") ? z.coerce.number().int().min(0).max(1000).parse(form.get("daily_limit")) : null;
  const typed = form.has("warmup_stage") ? z.coerce.number().int().min(0).max(10).parse(form.get("warmup_stage")) : null;
  const stage = auto && limit !== null ? stageForLimit(limit) : typed;
  const status = z.enum(["active", "paused_risk"]).parse(form.get("status"));
  const voice = z.string().uuid().safeParse(form.get("voice_clone_id"));
  await userTx(ctx.user.id, (tx) => tx`
    update outbound_engine.channels
       set daily_limit = coalesce(${limit}::int, daily_limit), warmup_stage = coalesce(${stage}::int, warmup_stage),
           warmup_auto = ${auto}, warmup_target = ${target}, business_hours = ${tx.json(bh)}, status = ${status},
           voice_clone_id = ${voice.success ? voice.data : null}
     where id = ${id} and status <> 'disconnected'`);
  revalidatePath("/channels");
}

export async function deleteChannelAction(form: FormData): Promise<void> {
  const ctx = await adminContext();
  const id = z.string().uuid().parse(form.get("id"));
  const [c] = await serviceTx((tx) => tx<Channel[]>`select * from outbound_engine.channels where id = ${id} and workspace_id = ${ctx.workspace.id}`);
  if (c?.credentials_encrypted && (c.provider === "evolution" || c.provider === "waha")) {
    const creds = { provider: c.provider, ...decryptJson<Record<string, unknown>>(c.credentials_encrypted, loadKey(env().OE_CREDENTIALS_KEY)) } as WhatsAppCredentials;
    await createWhatsAppProvider(creds).logout?.().catch(() => {});
  }
  await userTx(ctx.user.id, (tx) => tx`delete from outbound_engine.channels where id = ${id}`);
  revalidatePath("/channels");
}

/** Modo Sombra: importa export .txt do WhatsApp e clona o estilo do vendedor. */
export async function importVoiceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let ctx;
  try {
    ctx = await adminContext();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!aiEnabled()) return { error: "Configure ANTHROPIC_API_KEY para clonar o estilo." };
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  const seller = String(form.get("seller_name") ?? "").trim();
  const name = String(form.get("profile_name") ?? "").trim() || seller;
  if (!files.length || !seller) return { error: "Envie pelo menos um export .txt e informe seu nome como aparece na conversa." };
  const conversations = [];
  for (const f of files.slice(0, 50)) {
    const lines = parseWhatsappExport(await f.text());
    if (!lines.some((l) => l.author === seller)) continue;
    conversations.push(...lastConversations(lines, 50));
  }
  const last50 = conversations.slice(-50);
  if (last50.length === 0) return { error: `Não achei mensagens de "${seller}" nos arquivos. Confira o nome exato.` };
  const { tone, sampleSize } = await cloneVoice({ sellerName: seller, conversations: last50 });
  await userTx(ctx.user.id, (tx) => tx`
    insert into outbound_engine.voice_profiles (workspace_id, owner_user_id, name, tone_rules, source_sample_size, trained_at)
    values (${ctx.workspace.id}, ${ctx.user.id}, ${name}, ${tx.json(tone as never)}, ${sampleSize}, now())`);
  revalidatePath("/channels");
  return { ok: `Perfil "${name}" criado a partir de ${sampleSize} conversas.` };
}
