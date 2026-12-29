import { signToken } from "./crypto";

export interface TrackingContext {
  baseUrl: string; // APP_URL do BFF (ex.: https://radar.exemplo.com)
  secret: string; // OE_TRACKING_SECRET
  messageId: string;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * Reescreve links http(s) para o redirect de clique e adiciona o pixel de abertura.
 * Não reescreve mailto:, tel:, âncoras nem o link de descadastro.
 */
export function instrumentEmailHtml(html: string, ctx: TrackingContext): string {
  const base = ctx.baseUrl.replace(/\/$/, "");
  const rewritten = html.replace(/href\s*=\s*"(https?:\/\/[^"]+)"/gi, (full, url: string) => {
    if (url.startsWith(base)) return full;
    const decoded = url.replace(/&amp;/g, "&");
    const token = signToken({ m: ctx.messageId, u: decoded }, ctx.secret);
    return `href="${escapeAttr(`${base}/api/t/c/${token}`)}"`;
  });
  const pixelToken = signToken({ m: ctx.messageId }, ctx.secret);
  const pixel = `<img src="${base}/api/t/o/${pixelToken}" width="1" height="1" alt="" style="display:none;border:0" />`;
  return /<\/body>/i.test(rewritten) ? rewritten.replace(/<\/body>/i, `${pixel}</body>`) : rewritten + pixel;
}

export function unsubscribeUrl(baseUrl: string, secret: string, leadId: string, workspaceId: string): string {
  const token = signToken({ l: leadId, w: workspaceId }, secret);
  return `${baseUrl.replace(/\/$/, "")}/api/t/u/${token}`;
}

/** Converte texto simples em HTML mínimo (parágrafos + links). */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const linked = esc.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111">${linked
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("")}</body></html>`;
}
