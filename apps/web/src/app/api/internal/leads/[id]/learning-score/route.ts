import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { scoreLeadLearning } from "@/lib/pipeline/score-learning";
import { safeEqual } from "@/lib/webhooks/common";

/** Chamado pelo scraper-worker quando termina de ler as redes de um lead. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!safeEqual(token, env().OE_INTERNAL_API_TOKEN)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return NextResponse.json({ error: "id inválido" }, { status: 400 });
  if (req.nextUrl.searchParams.get("sync") === "1") return NextResponse.json(await scoreLeadLearning(id.data));
  after(() => scoreLeadLearning(id.data).then((r) => console.info("learning-score", id.data, r)).catch((err: unknown) => console.error("learning-score falhou", id.data, err)));
  return NextResponse.json({ accepted: true }, { status: 202 });
}
