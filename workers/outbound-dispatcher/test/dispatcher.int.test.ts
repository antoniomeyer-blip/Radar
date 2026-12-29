/**
 * Teste de integração contra Postgres real com as migrations 000–002 aplicadas.
 * OE_TEST_DATABASE_URL=postgres://postgres@localhost:5433/radar pnpm test
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyCadenceEvent, asService, createDb, loadCampaignLead, type OutboundJob } from "@radar/db";
import { ProviderError, type WhatsAppProvider } from "@radar/providers";
import { encryptJson } from "@radar/shared";
import { pino } from "pino";
import { processJob, type ProcessDeps } from "../src/job/process-job";
import { sweepEmailBreakers } from "../src/circuit-breaker/email";
import { closeWarmupDays } from "../src/scheduler/warmup";

const url = process.env.OE_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

const KEY = Buffer.alloc(32, 3);
const ALWAYS_OPEN = { tz: "America/Sao_Paulo", days: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((k) => [k, [["00:00", "23:59"]]])) };

d("outbound-dispatcher (integração)", () => {
  const db = createDb(url ?? "postgres://x@localhost/x", { max: 4 });
  const log = pino({ level: "silent" });
  let ws: string;
  let wpp: string;
  let email: string;
  let email2: string;

  const calls: string[] = [];
  let failMode = false;
  const fakeWa: WhatsAppProvider = {
    name: "evolution",
    async sendPresence(_to, p, ms) {
      calls.push(`presence:${p}:${ms}`);
    },
    async sendText(_to, text) {
      if (failMode) throw new ProviderError("evolution: HTTP 500", { provider: "evolution", status: 500, retryable: true });
      calls.push(`text:${text}`);
      return { providerMessageId: `m-${calls.length}` };
    },
    async sendImage(_to, url) {
      calls.push(`image:${url}`);
      return { providerMessageId: `i-${calls.length}` };
    },
    async sendAudio() {
      return { providerMessageId: "a" };
    },
    async checkNumberStatus(n) {
      calls.push("check");
      return n.map((number) => ({ number, exists: true }));
    },
  };

  const deps = (): ProcessDeps => ({
    db,
    log,
    credentialsKey: KEY,
    ops: { appUrl: "https://app.test", signingSecret: "test-secret-1234567890" },
    emailEnv: {},
    composing: { minMs: 1500, maxMs: 6000, msPerChar: 40 },
    makeWhatsApp: () => fakeWa,
    sleepFn: async () => {},
  });

  async function claim(channel: string): Promise<OutboundJob | null> {
    const rows = await asService(db, (tx) => tx<OutboundJob[]>`select * from outbound_engine.claim_next_job(${channel}, 'test')`);
    return rows[0] ?? null;
  }

  async function newCampaignLead(opts: { trojan: boolean; phone: string; emailAddr?: string }) {
    return asService(db, async (tx) => {
      const [c] = await tx<{ id: string }[]>`
        insert into outbound_engine.campaigns (workspace_id, name, trojan_enabled, status, cadence_rules)
        values (${ws}, 'Teste', ${opts.trojan}, 'active', ${tx.json({ steps: [{ channel: "whatsapp", delay_h: 0, bubbles: ["Oi {{first_name}}!", "Vi a {{company}} no Maps."] }, { channel: "email", delay_h: 48, email_subject: "Oi", email_body: "Seguindo" }] })})
        returning id`;
      const [l] = await tx<{ id: string }[]>`
        insert into outbound_engine.leads (workspace_id, company_name, decision_maker_name, whatsapp_e164, email, email_status)
        values (${ws}, 'Clínica Sorriso', 'ana souza', ${opts.phone}, ${opts.emailAddr ?? null}, 'valid') returning id`;
      const [a] = await tx<{ id: string }[]>`
        insert into outbound_engine.trojan_audits (workspace_id, lead_id, campaign_id, audit_type, hook_bubbles, delivery_bubbles, detected_gaps)
        values (${ws}, ${l!.id}, ${c!.id}, 'broken_funnel', ${tx.json(["Oi {{first_name}}, achei 2 furos no agendamento da {{company}}.", "Posso te mandar o print?"])},
                ${tx.json(["Aqui está:"])}, ${tx.json([{ title: "wa.me quebrado", detail: "404", evidence_ref: "x", severity: "high" }])})
        returning id`;
      const [cl] = await tx<{ id: string }[]>`
        insert into outbound_engine.campaign_leads (workspace_id, campaign_id, lead_id, trojan_audit_id)
        values (${ws}, ${c!.id}, ${l!.id}, ${a!.id}) returning id`;
      return cl!.id;
    });
  }

  beforeAll(async () => {
    await asService(db, async (tx) => {
      const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`t${Date.now()}@radar.test`}) returning id`;
      const [w] = await tx<{ id: string }[]>`insert into outbound_engine.workspaces (name, created_by) values ('WS teste', ${u!.id}) returning id`;
      ws = w!.id;
      const creds = encryptJson({ baseUrl: "https://evo", apiKey: "k", instance: "i" }, KEY);
      const [c] = await tx<{ id: string }[]>`
        insert into outbound_engine.channels (workspace_id, type, identifier, provider, credentials_encrypted, business_hours, daily_limit)
        values (${ws}, 'whatsapp_unofficial', '+5511900000001', 'evolution', ${creds}, ${tx.json(ALWAYS_OPEN)}, 40) returning id`;
      wpp = c!.id;
      const [e] = await tx<{ id: string }[]>`
        insert into outbound_engine.channels (workspace_id, type, identifier, provider, business_hours)
        values (${ws}, 'email', 'a@radar.test', 'smtp_resend', ${tx.json(ALWAYS_OPEN)}) returning id`;
      email = e!.id;
      const [e2] = await tx<{ id: string }[]>`
        insert into outbound_engine.channels (workspace_id, type, identifier, provider, business_hours)
        values (${ws}, 'email', 'b@radar.test', 'smtp_resend', ${tx.json(ALWAYS_OPEN)}) returning id`;
      email2 = e2!.id;
    });
  });

  afterAll(async () => {
    await asService(db, (tx) => tx`delete from outbound_engine.workspaces where id = ${ws}`);
    await db.end();
  });

  it("aprovação → gancho Troia com digitando por balão → awaiting_permission → permissão → entrega do card", async () => {
    const clId = await newCampaignLead({ trojan: true, phone: "+5511987650001" });
    await asService(db, async (tx) => {
      const b = (await loadCampaignLead(tx, clId))!;
      await applyCadenceEvent(tx, b, { type: "approved" }, deps().ops);
    });
    const job = await claim(wpp);
    expect(job?.payload.origin).toBe("trojan_hook");
    // segundo claim no mesmo canal não pega nada (concorrência 1)
    expect(await claim(wpp)).toBeNull();

    calls.length = 0;
    expect(await processJob(job!, deps())).toBe("sent");
    const hook = "Oi Ana, achei 2 furos no agendamento da Clínica Sorriso.";
    expect(calls).toEqual(["check", `presence:composing:${Math.min(6000, Math.max(1500, hook.length * 40))}`, `text:${hook}`, "presence:composing:1500", "text:Posso te mandar o print?"]);

    const after = await asService(db, (tx) => loadCampaignLead(tx, clId));
    expect(after!.cl.state).toBe("awaiting_permission");

    // Lead responde "pode mandar": entrega com prioridade alta
    await asService(db, async (tx) => {
      const b = (await loadCampaignLead(tx, clId))!;
      await tx`insert into outbound_engine.messages (workspace_id, lead_id, campaign_lead_id, channel_id, direction, kind, body_text)
               values (${ws}, ${b.lead.id}, ${clId}, ${wpp}, 'inbound', 'wpp_text', 'pode mandar')`;
      const fresh = (await loadCampaignLead(tx, clId))!;
      await applyCadenceEvent(tx, fresh, { type: "inbound", intent: "positive_permission" }, deps().ops);
    });
    const delivery = await claim(wpp);
    expect(delivery?.priority).toBe(10);
    expect(delivery?.payload.image_url).toMatch(/^https:\/\/app\.test\/api\/og\/trojan-card\/.+\.png$/);
    calls.length = 0;
    expect(await processJob(delivery!, deps())).toBe("sent");
    expect(calls.some((c) => c.startsWith("image:"))).toBe(true);
    const done = await asService(db, (tx) => loadCampaignLead(tx, clId));
    expect(done!.audit!.asset_delivered).toBe(true);
    expect(done!.cl.state).toBe("waiting_event");
  });

  it("resposta inbound cancela jobs queued do lead", async () => {
    const clId = await newCampaignLead({ trojan: false, phone: "+5511987650002" });
    await asService(db, async (tx) => {
      const b = (await loadCampaignLead(tx, clId))!;
      await applyCadenceEvent(tx, b, { type: "approved" }, deps().ops);
      await tx`insert into outbound_engine.messages (workspace_id, lead_id, campaign_lead_id, direction, kind, body_text)
               values (${ws}, ${b.lead.id}, ${clId}, 'inbound', 'wpp_text', 'quem é?')`;
    });
    const [q] = await asService(db, (tx) => tx<{ status: string; cancelled_reason: string }[]>`select status, cancelled_reason from outbound_engine.outbound_queue where campaign_lead_id = ${clId}`);
    expect(q).toEqual({ status: "cancelled", cancelled_reason: "lead_replied" });
  });

  it("fora do horário comercial: reagenda sem enviar", async () => {
    const clId = await newCampaignLead({ trojan: false, phone: "+5511987650003" });
    await asService(db, async (tx) => {
      await tx`update outbound_engine.channels set business_hours = ${tx.json({ tz: "America/Sao_Paulo", days: { mon: [["08:30", "18:00"]] } })} where id = ${wpp}`;
      const b = (await loadCampaignLead(tx, clId))!;
      await applyCadenceEvent(tx, b, { type: "approved" }, deps().ops);
    });
    const job = await claim(wpp);
    calls.length = 0;
    const sat = new Date("2026-12-19T15:00:00Z"); // sábado
    expect(await processJob(job!, { ...deps(), now: () => sat })).toBe("rescheduled");
    expect(calls).toEqual([]);
    const [q] = await asService(db, (tx) => tx<{ status: string; scheduled_for: Date }[]>`select status, scheduled_for from outbound_engine.outbound_queue where id = ${job!.id}`);
    expect(q!.status).toBe("queued");
    expect(q!.scheduled_for.toISOString() >= "2026-12-21T11:30:00.000Z").toBe(true); // seg 08:30 BRT
    expect(q!.scheduled_for.toISOString() < "2026-12-21T12:30:00.000Z").toBe(true);
    await asService(db, async (tx) => {
      await tx`update outbound_engine.channels set business_hours = ${tx.json(ALWAYS_OPEN)} where id = ${wpp}`;
      await tx`update outbound_engine.outbound_queue set status = 'cancelled' where id = ${job!.id}`;
    });
  });

  it("3 falhas seguidas no WhatsApp: limite pela metade e pausa de 4h", async () => {
    failMode = true;
    for (let i = 0; i < 3; i++) {
      const clId = await newCampaignLead({ trojan: false, phone: `+551198765010${i}` });
      await asService(db, async (tx) => {
        const b = (await loadCampaignLead(tx, clId))!;
        await applyCadenceEvent(tx, b, { type: "approved" }, deps().ops);
      });
      const job = await claim(wpp);
      expect(job).not.toBeNull();
      expect(await processJob(job!, deps())).toBe("retry");
    }
    failMode = false;
    const [c] = await asService(db, (tx) => tx<{ daily_limit: number; paused_until: Date | null; consecutive_failures: number }[]>`select daily_limit, paused_until, consecutive_failures from outbound_engine.channels where id = ${wpp}`);
    expect(c!.daily_limit).toBe(20);
    expect(c!.paused_until!.getTime()).toBeGreaterThan(Date.now() + 3.9 * 3_600_000);
    expect(c!.consecutive_failures).toBe(0);
    expect(await claim(wpp)).toBeNull(); // pausado
    const [alert] = await asService(db, (tx) => tx`select kind from outbound_engine.channel_alerts where channel_id = ${wpp}`);
    expect(alert!.kind).toBe("wpp_failure_breaker");
  });

  it("e-mail: 2 hard bounces nos últimos 50 → paused_risk e redistribuição", async () => {
    const clId = await newCampaignLead({ trojan: false, phone: "+5511987650200", emailAddr: "x@cliente.com" });
    await asService(db, async (tx) => {
      const b = (await loadCampaignLead(tx, clId))!;
      for (let i = 0; i < 10; i++) {
        const [m] = await tx<{ id: string }[]>`insert into outbound_engine.messages (workspace_id, lead_id, channel_id, direction, kind, subject)
                       values (${ws}, ${b.lead.id}, ${email}, 'outbound', 'email', 's') returning id`;
        if (i < 2) {
          await tx`insert into outbound_engine.lead_events (workspace_id, lead_id, message_id, channel_id, event_type, metadata)
                   values (${ws}, ${b.lead.id}, ${m!.id}, ${email}, 'email_bounced', ${tx.json({ bounce_type: "hard" })})`;
        }
      }
      await tx`insert into outbound_engine.outbound_queue (workspace_id, campaign_lead_id, channel_id, channel_type, idempotency_key)
               values (${ws}, ${clId}, ${email}, 'email', ${`t-${clId}`})`;
    });
    expect(await sweepEmailBreakers(db, log)).toBeGreaterThanOrEqual(1);
    const [c] = await asService(db, (tx) => tx<{ status: string }[]>`select status from outbound_engine.channels where id = ${email}`);
    expect(c!.status).toBe("paused_risk");
    const [q] = await asService(db, (tx) => tx<{ channel_id: string }[]>`select channel_id from outbound_engine.outbound_queue where idempotency_key = ${`t-${clId}`}`);
    expect(q!.channel_id).toBe(email2);
  });

  it("aquecimento: sobe com dias bons, recua após disjuntor e fecha cada dia uma vez só", async () => {
    const add = (identifier: string, good: number, auto = true) => asService(db, async (tx) => {
      const [c] = await tx<{ id: string }[]>`
        insert into outbound_engine.channels (workspace_id, type, identifier, provider, daily_limit, warmup_stage, sent_today, warmup_auto, warmup_good_days, warmup_checked_at)
        values (${ws}, 'whatsapp_unofficial', ${identifier}, 'evolution', 30, 4, 25, ${auto}, ${good}, now() - interval '1 day') returning id`;
      return c!.id;
    });
    const up = await add("+5511900000011", 1);
    const down = await add("+5511900000012", 1);
    const manual = await add("+5511900000013", 1, false);
    await asService(db, (tx) => tx`insert into outbound_engine.channel_alerts (workspace_id, channel_id, kind) values (${ws}, ${down}, 'wpp_failure_breaker')`);
    const limits = async () => {
      const rows = await asService(db, (tx) => tx<{ id: string; daily_limit: number }[]>`select id, daily_limit from outbound_engine.channels where id = any(${[up, down, manual]}::uuid[])`);
      return [up, down, manual].map((id) => rows.find((r) => r.id === id)!.daily_limit);
    };
    await asService(db, (tx) => closeWarmupDays(tx, log));
    expect(await limits()).toEqual([37, 25, 30]);
    await asService(db, (tx) => closeWarmupDays(tx, log));
    expect(await limits()).toEqual([37, 25, 30]);
  });
});
