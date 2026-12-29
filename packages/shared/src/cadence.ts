import type { CadenceRules, CampaignLeadState, Intent } from "./schemas";

/**
 * Máquina de estados da Cadência Líquida (pura, sem I/O).
 * Quem aplica no banco: apps/web/src/lib/cadence/engine.ts (webhooks) e o
 * cadence-ticker do outbound-dispatcher (passos vencidos).
 */
export type CadenceEvent =
  | { type: "approved" }
  | { type: "step_sent"; stepIndex: number; trojanHook: boolean }
  | { type: "trojan_delivered" }
  | { type: "inbound"; intent: Intent }
  | { type: "engagement"; kind: "email_opened" | "link_clicked"; openCount: number }
  | { type: "manual_reply_sent" }
  | { type: "send_failed_permanently" };

export type CadenceAction =
  | { type: "enqueue_step"; stepIndex: number }
  | { type: "deliver_trojan" }
  | { type: "draft_reply" }
  | { type: "mark_opt_out" }
  | { type: "accelerate" };

export interface CadenceSnapshot {
  state: CampaignLeadState;
  currentStep: number;
  nextActionAt: Date | null;
}

export interface CadenceResult {
  state: CampaignLeadState;
  currentStep: number;
  /** undefined = não mexe; null = limpa. */
  nextActionAt?: Date | null;
  actions: CadenceAction[];
}

const TERMINAL: CampaignLeadState[] = ["completed", "opted_out"];

export function transition(
  snap: CadenceSnapshot,
  ev: CadenceEvent,
  rules: CadenceRules,
  now: Date = new Date(),
): CadenceResult {
  const keep: CadenceResult = { state: snap.state, currentStep: snap.currentStep, actions: [] };
  if (TERMINAL.includes(snap.state) && ev.type !== "inbound") return keep;
  if (snap.state === "opted_out") return keep;

  switch (ev.type) {
    case "approved":
      if (snap.state !== "pending_approval") return keep;
      return { state: "scheduled", currentStep: 0, nextActionAt: null, actions: [{ type: "enqueue_step", stepIndex: 0 }] };

    case "step_sent": {
      if (snap.state === "replied_human" || snap.state === "replied_ai") {
        return { ...keep, currentStep: Math.max(snap.currentStep, ev.stepIndex) };
      }
      if (ev.trojanHook) {
        return { state: "awaiting_permission", currentStep: ev.stepIndex, nextActionAt: delayed(rules, ev.stepIndex + 1, now), actions: [] };
      }
      return { state: "waiting_event", currentStep: ev.stepIndex, nextActionAt: delayed(rules, ev.stepIndex + 1, now), actions: [] };
    }

    case "trojan_delivered":
      return { state: "waiting_event", currentStep: snap.currentStep, nextActionAt: delayed(rules, snap.currentStep + 1, now), actions: [] };

    case "inbound":
      switch (ev.intent) {
        case "opt_out":
          return { state: "opted_out", currentStep: snap.currentStep, nextActionAt: null, actions: [{ type: "mark_opt_out" }] };
        case "positive_permission":
          if (snap.state === "awaiting_permission") {
            return { state: "replied_ai", currentStep: snap.currentStep, nextActionAt: null, actions: [{ type: "deliver_trojan" }] };
          }
          return { state: "replied_human", currentStep: snap.currentStep, nextActionAt: null, actions: [{ type: "draft_reply" }] };
        case "later":
          return {
            state: "waiting_event",
            currentStep: snap.currentStep,
            nextActionAt: new Date(now.getTime() + rules.later_snooze_days * 86_400_000),
            actions: [{ type: "draft_reply" }],
          };
        case "not_interested":
          return { state: "completed", currentStep: snap.currentStep, nextActionAt: null, actions: [{ type: "draft_reply" }] };
        case "hot":
        case "objection":
          return { state: "replied_human", currentStep: snap.currentStep, nextActionAt: null, actions: [{ type: "draft_reply" }] };
      }
      return keep;

    case "engagement": {
      if (snap.state !== "waiting_event" || !snap.nextActionAt) return keep;
      const triggered =
        (ev.kind === "link_clicked" && rules.accelerate_on.click) ||
        (ev.kind === "email_opened" && ev.openCount >= rules.accelerate_on.opens);
      if (!triggered || snap.nextActionAt.getTime() <= now.getTime()) return keep;
      // Antecipa para "agora"; o dispatcher aplica o horário comercial do canal.
      return { ...keep, nextActionAt: now, actions: [{ type: "accelerate" }] };
    }

    case "manual_reply_sent":
      return { state: "replied_human", currentStep: snap.currentStep, nextActionAt: null, actions: [] };

    case "send_failed_permanently":
      return { state: "completed", currentStep: snap.currentStep, nextActionAt: null, actions: [] };
  }
}

/** Data do próximo passo (ou null se acabou a cadência). */
function delayed(rules: CadenceRules, nextIndex: number, now: Date): Date | null {
  const step = rules.steps[nextIndex];
  if (!step) return null;
  return new Date(now.getTime() + step.delay_h * 3_600_000);
}
