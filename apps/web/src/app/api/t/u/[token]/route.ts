import { NextResponse, type NextRequest } from "next/server";
import { verifyToken } from "@radar/shared";
import { serviceTx } from "@/lib/db";
import { env } from "@/lib/env";

/**
 * Descadastro. GET mostra a confirmação; POST (botão ou List-Unsubscribe-Post
 * one-click do Gmail/Outlook) aplica o opt-out, que cancela a fila e encerra as campanhas.
 */
function page(body: string): NextResponse {
  return new NextResponse(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Descadastro</title><body style="font-family:system-ui;max-width:480px;margin:15vh auto;padding:0 16px;color:#111">${body}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!verifyToken(token, env().OE_TRACKING_SECRET)) return page("<p>Link inválido.</p>");
  return page(
    `<h1 style="font-size:20px">Não quer mais receber nossas mensagens?</h1><form method="post"><button style="padding:10px 16px;font-size:15px">Confirmar descadastro</button></form>`,
  );
}

export async function POST(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const data = verifyToken<{ l: string; w: string }>(token, env().OE_TRACKING_SECRET);
  if (!data?.l) return page("<p>Link inválido.</p>");
  await serviceTx(async (tx) => {
    const rows = await tx<{ id: string }[]>`
      update outbound_engine.leads set opt_out = true where id = ${data.l} and workspace_id = ${data.w} and not opt_out returning id`;
    if (rows.length) {
      await tx`insert into outbound_engine.lead_events (workspace_id, lead_id, event_type, metadata)
               values (${data.w}, ${data.l}, 'opt_out', ${tx.json({ source: "unsubscribe_link" })})`;
    }
  });
  return page("<p>Pronto. Você não receberá mais mensagens nossas.</p>");
}
