import { after, NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { analyzeAudit } from "@/lib/pipeline/analyze-audit";
import { safeEqual } from "@/lib/webhooks/common";

/** Chamado pelo scraper-worker quando termina a auditoria de um lead. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!safeEqual(token, env().OE_INTERNAL_API_TOKEN)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (req.nextUrl.searchParams.get("sync") === "1") return NextResponse.json(await analyzeAudit(id));
  after(() => analyzeAudit(id).then((r) => console.info("analyze", id, r)).catch((err: unknown) => console.error("analyze falhou", id, err)));
  return NextResponse.json({ accepted: true }, { status: 202 });
}
