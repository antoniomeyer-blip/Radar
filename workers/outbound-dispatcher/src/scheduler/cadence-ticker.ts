import { applyCadenceEvent, asService, enqueueCadenceStep, loadCampaignLead, parseRules, type Db, type OpsConfig } from "@radar/db";
import type { Logger } from "../logger";

/**
 * Cadência Líquida: passos vencidos (next_action_at <= now) viram jobs na fila.
 * O horário comercial é aplicado pelo processador do job (reagenda se preciso).
 */
export async function tickCadence(db: Db, ops: OpsConfig, log: Logger, limit = 200): Promise<number> {
  const due = await asService(db, (tx) => tx<{ id: string }[]>`
    select cl.id
      from outbound_engine.campaign_leads cl
      join outbound_engine.campaigns c on c.id = cl.campaign_id and c.status = 'active'
      join outbound_engine.leads l on l.id = cl.lead_id and not l.opt_out
     where cl.state in ('waiting_event', 'awaiting_permission')
       and cl.next_action_at is not null and cl.next_action_at <= now()
     order by cl.next_action_at
     limit ${limit}`);
  let enqueued = 0;
  for (const { id } of due) {
    await asService(db, async (tx) => {
      const b = await loadCampaignLead(tx, id, { forUpdate: true });
      if (!b || !b.cl.next_action_at || b.cl.next_action_at > new Date()) return;
      const rules = parseRules(b.campaign);
      let next = b.cl.current_step + 1;
      // Pula passos sem canal/contato possível; se acabar, conclui.
      while (next < rules.steps.length) {
        const r = await enqueueCadenceStep(tx, b, next);
        if (r.queued || r.reason === "duplicado") {
          await tx`update outbound_engine.campaign_leads set state = 'scheduled', current_step = ${next}, next_action_at = null where id = ${b.cl.id}`;
          if (r.queued) enqueued++;
          return;
        }
        log.info({ campaign_lead: id, step: next, reason: r.reason }, "passo pulado");
        next++;
      }
      await applyCadenceEvent(tx, b, { type: "send_failed_permanently" }, ops).catch(() => {});
      await tx`update outbound_engine.campaign_leads set state = 'completed', next_action_at = null where id = ${b.cl.id}`;
    }).catch((err: unknown) => log.error({ err, campaign_lead: id }, "falha no ticker de cadência"));
  }
  return enqueued;
}
