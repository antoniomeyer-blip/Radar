import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import { DetectedGap, verifyToken } from "@radar/shared";
import type { Lead, TrojanAudit } from "@radar/db";
import { serviceTx } from "@/lib/db";
import { env } from "@/lib/env";
import { CARD_SIZE, TrojanCard } from "@/lib/og/trojan-card";

/**
 * Card PNG do Cavalo de Troia gerado sob demanda (~250 ms, sem browser).
 * URL assinada (HMAC + expiração) porque o provedor de WhatsApp busca a imagem
 * sem sessão. Formato: /api/og/trojan-card/<token>.png
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const data = verifyToken<{ a: string; w: string }>(token.replace(/\.png$/, ""), env().OE_TRACKING_SECRET);
  if (!data?.a) return new Response("not found", { status: 404 });

  const found = await serviceTx(async (tx) => {
    const [audit] = await tx<TrojanAudit[]>`select * from outbound_engine.trojan_audits where id = ${data.a} and workspace_id = ${data.w}`;
    if (!audit) return null;
    const [lead] = await tx<Lead[]>`select * from outbound_engine.leads where id = ${audit.lead_id}`;
    const [shot] = await tx<{ content: Uint8Array; mime_type: string }[]>`
      select content, mime_type from outbound_engine.assets
       where workspace_id = ${audit.workspace_id} and lead_id = ${audit.lead_id} and kind = 'mobile_screenshot'
       order by created_at desc limit 1`;
    return { audit, lead, shot };
  });
  if (!found?.lead) return new Response("not found", { status: 404 });

  const gaps = (found.audit.detected_gaps ?? []).map((g) => DetectedGap.safeParse(g)).flatMap((r) => (r.success ? [r.data] : []));
  const screenshotDataUrl = found.shot ? `data:${found.shot.mime_type};base64,${Buffer.from(found.shot.content).toString("base64")}` : null;

  return new ImageResponse(
    <TrojanCard
      company={found.lead.trade_name || found.lead.company_name}
      city={found.lead.city}
      gaps={gaps}
      screenshotDataUrl={screenshotDataUrl}
      checkedAt={new Date(found.audit.created_at)}
    />,
    { ...CARD_SIZE, headers: { "cache-control": "public, max-age=86400, immutable" } },
  );
}
