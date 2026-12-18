import "server-only";
import { betaZodOutputFormat as zodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { AuditType, DetectedGap, ToneRules } from "@radar/shared";
import { AiRefusalError, anthropic, MAIN_FALLBACK, MODEL_MAIN } from "./client";

export const TrojanAnalysis = z.object({
  audit_type: AuditType,
  /** Exatamente os gargalos verificáveis encontrados (no máximo 2). */
  gaps: z.array(DetectedGap).max(2),
  /** 1º toque: curto, sem link e sem anexo, pedindo permissão para mandar o diagnóstico. */
  hook_bubbles: z.array(z.string().min(2).max(220)).min(1).max(3),
  /** Etapa 2: acompanham o card PNG depois da permissão. */
  delivery_bubbles: z.array(z.string().min(2).max(260)).min(1).max(3),
  /** Se as evidências não sustentam 2 gargalos, diga por quê (o lead pode ser descartado). */
  insufficient_evidence_reason: z.string().nullable(),
});
export type TrojanAnalysis = z.infer<typeof TrojanAnalysis>;

export interface AnalyzerInput {
  company: string;
  decisionMaker: string | null;
  city: string | null;
  offerContext: string | null;
  rawEvidence: unknown;
  screenshotPng?: Buffer | null;
  tone?: ToneRules | null;
}

const SYSTEM = `Você é o analista do "Modo Cavalo de Troia" de uma plataforma brasileira de prospecção B2B.
Recebe evidências técnicas coletadas por um robô (status HTTP de links, botões wa.me, link da bio, formulários de agendamento, presença no Google Maps, screenshot mobile) sobre uma empresa local.

Regras inegociáveis:
- Use APENAS fatos presentes nas evidências. Cada gargalo precisa de "evidence_ref" apontando a chave/URL exata da evidência que o comprova.
- No máximo 2 gargalos, os mais caros para o negócio (perda de cliente/agendamento). Se não houver 2 sustentados, devolva só os que existem e explique em insufficient_evidence_reason.
- Proibido inventar números, avaliações, concorrentes ou elogios genéricos ("adorei seu perfil").
- hook_bubbles: mensagens de WhatsApp curtas, em português do Brasil, tom humano de vendedor local; NÃO inclua link, preço nem anexo; termine pedindo permissão para enviar o print/diagnóstico.
- delivery_bubbles: acompanham a imagem do diagnóstico; expliquem em 1–2 frases o que a imagem mostra e terminem com uma pergunta leve sobre a oferta.
- Use {{first_name}} para o nome do decisor e {{company}} para a empresa quando fizer sentido.`;

export async function analyzeTrojan(input: AnalyzerInput): Promise<{ analysis: TrojanAnalysis; meta: Record<string, unknown> }> {
  const content: Array<{ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: "image/png"; data: string } }> = [];
  if (input.screenshotPng) {
    content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: input.screenshotPng.toString("base64") } });
  }
  content.push({
    type: "text",
    text: [
      `Empresa: ${input.company}`,
      `Decisor: ${input.decisionMaker ?? "desconhecido"}`,
      `Cidade: ${input.city ?? "desconhecida"}`,
      `Oferta de quem prospecta: ${input.offerContext ?? "não informada"}`,
      input.tone ? `Estilo do vendedor (siga): ${JSON.stringify(input.tone)}` : "",
      "Evidências coletadas (JSON):",
      JSON.stringify(input.rawEvidence, null, 2).slice(0, 60_000),
    ]
      .filter(Boolean)
      .join("\n"),
  });

  const res = await anthropic().beta.messages.parse({
    ...MAIN_FALLBACK,
    model: MODEL_MAIN,
    max_tokens: 16000,
    output_config: { effort: "high", format: zodOutputFormat(TrojanAnalysis) },
    system: SYSTEM,
    messages: [{ role: "user", content }],
  });
  if (res.stop_reason === "refusal") throw new AiRefusalError(res.stop_details?.category ?? null);
  if (!res.parsed_output) throw new Error("trojan-analyzer: saída sem JSON válido");
  return {
    analysis: res.parsed_output,
    meta: { model: res.model, prompt_version: "trojan-v1", input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens },
  };
}
