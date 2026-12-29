import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import { DetectedGap, verifyToken } from "@radar/shared";
import type { Lead, TrojanAudit } from "@radar/db";
import { onWorkers, serviceTx } from "@/lib/db";
import { env } from "@/lib/env";
import { CARD_SIZE, TrojanCard } from "@/lib/og/trojan-card";

/**
 * Card PNG do Cavalo de Troia. O normal é servir o PNG que o scraper-worker desenhou
 * (trojan_audits.asset_image_url = "asset:<id>"). Fora do Cloudflare Workers, se o
 * card ainda não existe, gera na hora com next/og (~250 ms de CPU, demais para o Workers grátis).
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
    const assetId = audit.asset_image_url?.startsWith("asset:") ? audit.asset_image_url.slice(6) : null;
    if (assetId) {
      const [card] = await tx<{ content: Uint8Array }[]>`
        select content from outbound_engine.assets where id = ${assetId} and workspace_id = ${audit.workspace_id}`;
      if (card) return { card };
    }
    // Área de demonstração: card pronto em public/demo.
    if (audit.asset_image_url?.startsWith("/demo/")) return { demo: audit.asset_image_url };
    if (onWorkers) return { pending: true as const };
    const [lead] = await tx<Lead[]>`select * from outbound_engine.leads where id = ${audit.lead_id}`;
    const [shot] = await tx<{ content: Uint8Array; mime_type: string }[]>`
      select content, mime_type from outbound_engine.assets
       where workspace_id = ${audit.workspace_id} and lead_id = ${audit.lead_id} and kind = 'mobile_screenshot'
       order by created_at desc limit 1`;
    return { audit, lead, shot };
  });
  if (found && "card" in found && found.card) {
    return new Response(Buffer.from(found.card.content), {
      headers: { "content-type": "image/png", "cache-control": "public, max-age=86400, immutable" },
    });
  }
  if (found && "demo" in found && found.demo) return Response.redirect(new URL(found.demo, env().APP_URL), 302);
  if (found && "pending" in found) return new Response("card em preparo", { status: 503, headers: { "retry-after": "60" } });
  if (!found || !("lead" in found) || !found.lead) return new Response("not found", { status: 404 });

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
