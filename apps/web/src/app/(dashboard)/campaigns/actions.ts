"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { CadenceRules, IcpConfig } from "@radar/shared";
import { canWrite, requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";

export interface CampaignFormState {
  error?: string;
}

const lines = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(/[\n,;]/)
    .map((s) => s.trim())
    .filter(Boolean);

export async function createCampaignAction(_prev: CampaignFormState, form: FormData): Promise<CampaignFormState> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return { error: "Seu papel é somente leitura." };

  const name = String(form.get("name") ?? "").trim();
  if (name.length < 2) return { error: "Dê um nome à campanha." };

  const icp = IcpConfig.safeParse({
    search_terms: lines(form.get("search_terms")),
    cities: lines(form.get("cities")),
    state: String(form.get("state") ?? "").trim().toUpperCase() || undefined,
    cnaes: lines(form.get("cnaes")),
    min_rating: form.get("min_rating") ? Number(form.get("min_rating")) : undefined,
    max_leads: Number(form.get("max_leads") ?? 100),
    require_website: form.get("require_website") === "on",
    instagram_lookup: form.get("instagram_lookup") === "on",
    learning_score: form.get("learning_score") === "on",
  });
  if (!icp.success) return { error: `ICP inválido: ${icp.error.issues.map((i) => i.path.join(".")).join(", ")}` };

  let stepsRaw: unknown;
  try {
    stepsRaw = JSON.parse(String(form.get("steps_json") ?? "[]"));
  } catch {
    return { error: "Passos da cadência inválidos." };
  }
  const cadence = CadenceRules.safeParse({
    steps: stepsRaw,
    accelerate_on: { opens: Number(form.get("accel_opens") ?? 2), click: form.get("accel_click") === "on" },
    stop_on_reply: true,
    later_snooze_days: Number(form.get("later_days") ?? 7),
    auto_reply_ai: false,
  });
  if (!cadence.success) return { error: `Cadência inválida: ${cadence.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };

  const trojan = form.get("trojan_enabled") === "on";
  const gapDetector = form.get("gap_detector_enabled") === "on";
  const voice = z.string().uuid().safeParse(form.get("voice_profile_id"));
  const startNow = form.get("start") === "on";

  const id = await userTx(user.id, async (tx) => {
    const [c] = await tx<{ id: string }[]>`
      insert into outbound_engine.campaigns
        (workspace_id, name, icp_config, offer_context, trojan_enabled, gap_detector_enabled, cadence_rules, voice_profile_id, status)
      values (${workspace.id}, ${name}, ${tx.json(icp.data as never)}, ${String(form.get("offer_context") ?? "").trim() || null},
              ${trojan}, ${gapDetector}, ${tx.json(cadence.data as never)}, ${voice.success ? voice.data : null},
              ${startNow ? "active" : "draft"})
      returning id`;
    if (startNow) {
      await tx`
        insert into outbound_engine.scrape_jobs (workspace_id, campaign_id, kind, input)
        values (${workspace.id}, ${c!.id}, 'collect', ${tx.json({ icp: icp.data, trojan, gap_detector: gapDetector } as never)})`;
    }
    return c!.id;
  });
  revalidatePath("/campaigns");
  redirect(`/campaigns?nova=${id}`);
}

export async function setCampaignStatusAction(form: FormData): Promise<void> {
  const { user, workspace, role } = await requireWorkspace();
  if (!canWrite(role)) return;
  const id = z.string().uuid().parse(form.get("id"));
  const status = z.enum(["active", "paused", "archived"]).parse(form.get("status"));
  await userTx(user.id, async (tx) => {
    const [c] = await tx<{ status: string; icp_config: unknown; trojan_enabled: boolean; gap_detector_enabled: boolean }[]>`
      update outbound_engine.campaigns set status = ${status} where id = ${id} and workspace_id = ${workspace.id}
      returning status, icp_config, trojan_enabled, gap_detector_enabled`;
    if (!c) return;
    if (status === "paused" || status === "archived") {
      // Pausa de verdade: nada da campanha sai da fila.
      await tx`
        update outbound_engine.outbound_queue q set status = 'cancelled', cancelled_reason = 'campaign_paused'
          from outbound_engine.campaign_leads cl
         where q.campaign_lead_id = cl.id and cl.campaign_id = ${id} and q.status = 'queued'`;
    }
    if (status === "active") {
      const [job] = await tx`select 1 from outbound_engine.scrape_jobs where campaign_id = ${id} and kind = 'collect' limit 1`;
      if (!job) {
        await tx`insert into outbound_engine.scrape_jobs (workspace_id, campaign_id, kind, input)
                 values (${workspace.id}, ${id}, 'collect', ${tx.json({ icp: c.icp_config, trojan: c.trojan_enabled, gap_detector: c.gap_detector_enabled } as never)})`;
      }
    }
  });
  revalidatePath("/campaigns");
}
