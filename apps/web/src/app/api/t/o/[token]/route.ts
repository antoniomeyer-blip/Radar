import { after, type NextRequest } from "next/server";
import { verifyToken } from "@radar/shared";
import { recordEngagement } from "@/lib/cadence/engine";
import { env } from "@/lib/env";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** Pixel de abertura. Sempre responde o GIF; o registro roda depois da resposta. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const data = verifyToken<{ m: string }>(token, env().OE_TRACKING_SECRET);
  if (data?.m) {
    const ua = req.headers.get("user-agent");
    // Dedupe por minuto: pré-carregamento de proxies (Apple/Gmail) não infla a contagem.
    const minute = Math.floor(Date.now() / 60_000);
    after(() =>
      recordEngagement({ messageId: data.m, kind: "email_opened", metadata: { ua }, dedupeKey: `open:${data.m}:${minute}` }).catch((err: unknown) =>
        console.error("tracking open falhou", err),
      ),
    );
  }
  return new Response(GIF, {
    headers: { "content-type": "image/gif", "cache-control": "no-store, no-cache, must-revalidate, private", "content-length": String(GIF.length) },
  });
}
