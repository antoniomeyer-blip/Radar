import "server-only";
import { betaZodOutputFormat as zodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ToneRules } from "@radar/shared";
import { AiRefusalError, anthropic, MAIN_FALLBACK, MODEL_MAIN } from "./client";

/**
 * Modo Sombra: extrai o estilo do vendedor das últimas 50 conversas reais
 * (export .txt do WhatsApp) e escreve respostas nesse estilo.
 */

export interface ChatLine {
  at: string;
  author: string;
  text: string;
}

/** Lê export do WhatsApp ("[18/12/2026, 10:31:02] Fulano: msg" ou "18/12/2026 10:31 - Fulano: msg"). */
export function parseWhatsappExport(raw: string): ChatLine[] {
  const re = /^\[?(\d{1,2}\/\d{1,2}\/\d{2,4})[, ]+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*(?:-\s*)?([^:]{1,60}):\s?(.*)$/;
  const out: ChatLine[] = [];
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const m = re.exec(line.replace(/^\u200e/, ""));
    if (m) {
      out.push({ at: `${m[1]} ${m[2]}`, author: m[3]!.trim(), text: m[4]!.trim() });
    } else if (out.length && line.trim()) {
      out[out.length - 1]!.text += `\n${line.trim()}`;
    }
  }
  return out.filter((l) => !/^<(Mídia oculta|Media omitted)>$/i.test(l.text) && l.text !== "");
}

/** Agrupa em conversas (silêncio > 6h separa) e devolve as últimas `max`. */
export function lastConversations(lines: ChatLine[], max = 50): ChatLine[][] {
  const toTs = (at: string) => {
    const [d, t] = at.split(" ");
    const [dd, mm, yy] = (d ?? "").split("/").map(Number);
    const [h, mi] = (t ?? "0:0").split(":").map(Number);
    return Date.UTC((yy ?? 0) < 100 ? 2000 + (yy ?? 0) : (yy ?? 0), (mm ?? 1) - 1, dd ?? 1, h ?? 0, mi ?? 0);
  };
  const convs: ChatLine[][] = [];
  let prev = 0;
  for (const l of lines) {
    const ts = toTs(l.at);
    if (!convs.length || ts - prev > 6 * 3_600_000) convs.push([]);
    convs[convs.length - 1]!.push(l);
    prev = ts;
  }
  return convs.slice(-max);
}

export async function cloneVoice(opts: { sellerName: string; conversations: ChatLine[][] }): Promise<{ tone: ToneRules; sampleSize: number }> {
  const transcript = opts.conversations
    .map((c, i) => `### Conversa ${i + 1}\n${c.map((l) => `${l.author === opts.sellerName ? "VENDEDOR" : "CLIENTE"}: ${l.text}`).join("\n")}`)
    .join("\n\n")
    .slice(0, 400_000);
  const res = await anthropic().beta.messages.parse({
    ...MAIN_FALLBACK,
    model: MODEL_MAIN,
    max_tokens: 8000,
    output_config: { effort: "medium", format: zodOutputFormat(ToneRules) },
    system:
      "Extraia o estilo de escrita do VENDEDOR (nunca do cliente) a partir de conversas reais de WhatsApp. Meça tamanho médio do balão em caracteres e quantos balões ele manda por vez. Liste saudações, despedidas, gírias e regionalismos que ele realmente usa, a taxa de emojis (0–1), a formalidade e como ele quebra objeções. Em examples, copie até 8 balões curtos e representativos do vendedor, sem dados pessoais de clientes.",
    messages: [{ role: "user", content: transcript }],
  });
  if (res.stop_reason === "refusal") throw new AiRefusalError(res.stop_details?.category ?? null);
  if (!res.parsed_output) throw new Error("voice-cloner: saída sem JSON válido");
  return { tone: res.parsed_output, sampleSize: opts.conversations.length };
}

const Draft = z.object({ bubbles: z.array(z.string().min(1).max(400)).min(1).max(4), email_subject: z.string().nullable() });

/** Rascunho de resposta para a Inbox no estilo clonado do vendedor. */
export async function draftReply(opts: {
  tone: ToneRules | null;
  offerContext: string | null;
  intent: string | null;
  history: Array<{ direction: "inbound" | "outbound"; text: string }>;
  channel: "whatsapp" | "email";
  company: string;
}): Promise<z.infer<typeof Draft>> {
  const res = await anthropic().beta.messages.parse({
    ...MAIN_FALLBACK,
    model: MODEL_MAIN,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(Draft) },
    system: [
      "Você escreve a PRÓXIMA resposta do vendedor numa conversa de prospecção B2B em português do Brasil.",
      "Seja breve, humano e específico ao que o lead disse. Não invente fatos, preços ou promessas que não estejam na oferta.",
      opts.channel === "whatsapp" ? "Formato WhatsApp: 1 a 3 balões curtos; email_subject = null." : "Formato e-mail: um único bloco em bubbles[0] (parágrafos separados por linha em branco) e um assunto curto começando com 'Re: '.",
      opts.tone ? `Imite este estilo do vendedor: ${JSON.stringify(opts.tone)}` : "Tom: cordial e direto.",
      opts.intent === "opt_out" ? "O lead pediu para sair: confirme a remoção em uma frase e não venda nada." : "",
    ]
      .filter(Boolean)
      .join("\n"),
    messages: [
      {
        role: "user",
        content: `Empresa do lead: ${opts.company}\nOferta: ${opts.offerContext ?? "não informada"}\nIntenção detectada: ${opts.intent ?? "?"}\n\nConversa:\n${opts.history
          .slice(-16)
          .map((m) => `${m.direction === "inbound" ? "LEAD" : "VENDEDOR"}: ${m.text}`)
          .join("\n")}`,
      },
    ],
  });
  if (res.stop_reason === "refusal") throw new AiRefusalError(res.stop_details?.category ?? null);
  if (!res.parsed_output) throw new Error("draftReply: saída sem JSON válido");
  return res.parsed_output;
}
