import { after, NextResponse, type NextRequest } from "next/server";
import { verifyToken } from "@radar/shared";
import { recordEngagement } from "@/lib/cadence/engine";
import { env } from "@/lib/env";

/** Redirect de clique. Só redireciona para URLs assinadas pelo próprio sistema. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const data = verifyToken<{ m: string; u: string }>(token, env().OE_TRACKING_SECRET);
  if (!data?.u || !/^https?:\/\//.test(data.u)) return new NextResponse("Link inválido", { status: 404 });
  const ua = req.headers.get("user-agent");
  const second = Math.floor(Date.now() / 1000);
  after(() =>
    recordEngagement({ messageId: data.m, kind: "link_clicked", metadata: { url: data.u, ua }, dedupeKey: `click:${data.m}:${data.u}:${second}` }).catch(
      (err: unknown) => console.error("tracking click falhou", err),
    ),
  );
  return NextResponse.redirect(data.u, 302);
}
