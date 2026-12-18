import "server-only";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { Intent } from "@radar/shared";
import { AiRefusalError, anthropic, MODEL_FAST } from "./client";

export const IntentResult = z.object({
  intent: Intent,
  confidence: z.number().min(0).max(1),
  /** Resumo de 1 frase do que o lead quer, para a Inbox. */
  summary: z.string().max(240),
});
export type IntentResult = z.infer<typeof IntentResult>;

const SYSTEM = `Classifique a ÚLTIMA mensagem do lead numa conversa de prospecção B2B (português do Brasil).
Intenções:
- opt_out: pede para parar, sair da lista, "não me mande mais", reclama de spam, ameaça denunciar.
- positive_permission: autoriza receber o material/diagnóstico prometido ("pode mandar", "manda sim", "ok", "quero ver").
- hot: quer comprar, pede preço/proposta/reunião, demonstra urgência.
- objection: dúvida ou objeção (preço, confiança, "quem é você?", "já tenho fornecedor").
- later: pede para falar depois / em outro momento.
- not_interested: recusa educada sem pedir para parar de vez.
Na dúvida entre opt_out e not_interested, prefira opt_out se houver qualquer pedido para não ser contatado.`;

/** Regras determinísticas antes da IA: opt-out explícito nunca depende do modelo. */
const OPT_OUT_RE = /\b(sair|remover|remova|descadastr|pare de|para de me|não (me )?(mande|envie|chame)|nao (me )?(mande|envie|chame)|spam|bloquear|denunciar|stop|unsubscribe)\b/i;

export async function classifyIntent(opts: {
  lastMessage: string;
  history: Array<{ direction: "inbound" | "outbound"; text: string }>;
  awaitingPermission: boolean;
}): Promise<IntentResult> {
  if (OPT_OUT_RE.test(opts.lastMessage)) {
    return { intent: "opt_out", confidence: 0.99, summary: "Pediu para não ser mais contatado." };
  }
  const transcript = opts.history
    .slice(-12)
    .map((m) => `${m.direction === "inbound" ? "LEAD" : "VENDEDOR"}: ${m.text}`)
    .join("\n");
  const res = await anthropic().messages.parse({
    model: MODEL_FAST,
    max_tokens: 1024,
    output_config: { effort: "low", format: zodOutputFormat(IntentResult) },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `${opts.awaitingPermission ? "Contexto: o vendedor pediu permissão para enviar um diagnóstico gratuito e aguarda a resposta.\n" : ""}Conversa:\n${transcript}\n\nÚltima mensagem do lead:\n${opts.lastMessage}`,
      },
    ],
  });
  if (res.stop_reason === "refusal") throw new AiRefusalError(res.stop_details?.category ?? null);
  if (!res.parsed_output) throw new Error("intent-classifier: saída sem JSON válido");
  return res.parsed_output;
}
