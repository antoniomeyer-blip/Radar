import "server-only";
import type { Lead, LeadLearningScore } from "@radar/db";
import { LearningItem, LearningSource, scoreLearning, verifySignals } from "@radar/shared";
import { z } from "zod";
import { aiEnabled } from "../ai/client";
import { analyzeLearning } from "../ai/learning-analyzer";
import { serviceTx } from "../db";

const Read = z.object({ status: z.string(), note: z.string().nullable().default(null), items: z.array(LearningItem).default([]) });

export type ScoreOutcome = { status: "scored" | "insufficient"; score: number | null; signals: number } | { status: "skipped" | "failed"; reason: string };

/** Texto lido pelo scraper → sinais com citação conferida → nota. Depois apaga o texto lido. */
export async function scoreLeadLearning(leadId: string): Promise<ScoreOutcome> {
  const ctx = await serviceTx(async (tx) => {
    const [lead] = await tx<Lead[]>`select * from outbound_engine.leads where id = ${leadId} and not opt_out`;
    const [row] = await tx<LeadLearningScore[]>`select * from outbound_engine.lead_learning_scores where lead_id = ${leadId} and status = 'collected'`;
    return lead && row ? { lead, row } : null;
  });
  if (!ctx) return { status: "skipped", reason: "nada coletado para este lead" };

  const fail = async (reason: string): Promise<ScoreOutcome> => {
    // o texto lido e a nota anterior saem também quando a análise falha
    await serviceTx((tx) => tx`
      update outbound_engine.lead_learning_scores
         set status = 'failed', error = ${reason}, score = null, history_score = null, intent_score = null, band = null, confidence = null,
             summary = null, signals = '[]'::jsonb, sources = ${tx.json(strip(reads) as never)}
       where lead_id = ${leadId} and status = 'collected'`);
    return { status: "failed", reason };
  };

  const reads = LearningSource.options.map((source) => {
    const p = Read.safeParse(ctx.row.sources[source]);
    return { source, ...(p.success ? p.data : { status: "error", note: "leitura inválida", items: [] }) };
  });
  const items = reads.flatMap((r) => r.items);
  let signals: ReturnType<typeof verifySignals> = [];
  let summary = "Nenhuma rede do lead pôde ser lida.";
  let meta: Record<string, unknown> = {};
  if (items.length) {
    if (!aiEnabled()) return fail("Falta a chave ANTHROPIC_API_KEY no app.");
    try {
      const r = await analyzeLearning({ company: ctx.lead.trade_name || ctx.lead.company_name, decisionMaker: ctx.lead.decision_maker_name, items });
      signals = verifySignals(r.analysis.signals, items);
      // se a conferência derrubou todos os sinais, o resumo da IA não se sustenta
      summary = r.analysis.signals.length && !signals.length ? "Nenhum indício confirmado nos textos lidos." : r.analysis.summary;
      meta = { ...r.meta, signals_returned: r.analysis.signals.length, signals_verified: signals.length };
    } catch (err) {
      console.error("learning-score", leadId, err);
      return fail("A análise da IA falhou. Tente avaliar de novo.");
    }
  }
  const s = scoreLearning(signals, reads.filter((r) => r.items.length).map((r) => r.source));
  const status = s.score === null ? "insufficient" : "scored";
  await serviceTx((tx) => tx`
    update outbound_engine.lead_learning_scores
       set status = ${status}, score = ${s.score}, history_score = ${s.history}, intent_score = ${s.intent}, band = ${s.band},
           confidence = ${s.confidence}, summary = ${summary}, signals = ${tx.json(signals as never)}, sources = ${tx.json(strip(reads) as never)},
           model_meta = ${tx.json(meta as never)}, error = null, scored_at = now()
     where lead_id = ${leadId} and status = 'collected'`);
  return { status, score: s.score, signals: signals.length };
}

function strip(reads: Array<{ source: string; status: string; note: string | null; items: unknown[] }>) {
  return Object.fromEntries(reads.map((r) => [r.source, { status: r.status, note: r.note, items: r.items.length }]));
}
