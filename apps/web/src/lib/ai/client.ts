import "server-only";
import Anthropic from "@anthropic-ai/sdk";

/**
 * Camada de IA:
 * - MAIN (Claude Opus 5.5): extração factual de gargalos (Cavalo de Troia), clonagem
 *   de estilo e rascunhos de resposta, sempre com Structured Outputs (JSON Schema).
 * - FAST (Claude Haiku 5.5): triagem de intenção em tempo real nos webhooks.
 */
export const MODEL_MAIN = "claude-opus-5-5";
export const MODEL_FAST = "claude-haiku-5-5";

let client: Anthropic | null = null;
export function anthropic(): Anthropic {
  if (!client) client = new Anthropic(); // lê ANTHROPIC_API_KEY do ambiente
  return client;
}

export function aiEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

export class AiRefusalError extends Error {
  constructor(readonly category: string | null) {
    super(`IA recusou a solicitação (${category ?? "sem categoria"})`);
  }
}

/**
 * Fallback server-side para recusas do Opus 5.5 (beta): a API reexecuta a mesma
 * requisição num modelo de fallback escolhido pela categoria da recusa.
 */
export const MAIN_FALLBACK: { betas: Anthropic.Beta.AnthropicBeta[]; fallbacks: "default" } = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
};
