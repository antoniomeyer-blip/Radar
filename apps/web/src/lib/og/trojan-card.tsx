import type { DetectedGap } from "@radar/shared";

/**
 * Card PNG 1080x1350 do diagnóstico (Satori / @vercel/og via next/og).
 * Satori só entende flexbox: todo <div> com mais de um filho precisa de display:flex.
 */
export interface TrojanCardProps {
  company: string;
  city?: string | null;
  gaps: DetectedGap[];
  screenshotDataUrl?: string | null;
  checkedAt: Date;
  brand?: string;
}

const SEVERITY = {
  high: { label: "CRÍTICO", color: "#ef4444", bg: "rgba(239,68,68,0.14)" },
  medium: { label: "ATENÇÃO", color: "#f59e0b", bg: "rgba(245,158,11,0.14)" },
} as const;

export const CARD_SIZE = { width: 1080, height: 1350 } as const;

export function TrojanCard({ company, city, gaps, screenshotDataUrl, checkedAt, brand = "Radar" }: TrojanCardProps) {
  const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(checkedAt);
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "#0b0f17", color: "#f8fafc", padding: 64, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", fontSize: 26, letterSpacing: 4, color: "#94a3b8" }}>DIAGNÓSTICO RÁPIDO</div>
        <div style={{ display: "flex", fontSize: 60, fontWeight: 700, marginTop: 12, lineHeight: 1.1 }}>{company}</div>
        {city ? <div style={{ display: "flex", fontSize: 28, color: "#94a3b8", marginTop: 8 }}>{city}</div> : null}
      </div>

      <div style={{ display: "flex", flex: 1, marginTop: 48, gap: 40 }}>
        <div style={{ display: "flex", width: 400, height: 820, borderRadius: 48, border: "10px solid #1e293b", overflow: "hidden", background: "#111827", alignItems: "center", justifyContent: "center" }}>
          {screenshotDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={screenshotDataUrl} width={380} height={800} style={{ objectFit: "cover", objectPosition: "top" }} alt="" />
          ) : (
            <div style={{ display: "flex", fontSize: 26, color: "#475569", padding: 40, textAlign: "center" }}>Screenshot mobile indisponível</div>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", flex: 1, gap: 28 }}>
          {gaps.slice(0, 2).map((g, i) => {
            const s = SEVERITY[g.severity];
            return (
              <div key={i} style={{ display: "flex", flexDirection: "column", background: s.bg, border: `3px solid ${s.color}`, borderRadius: 28, padding: 32 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <div style={{ display: "flex", width: 52, height: 52, borderRadius: 26, background: s.color, color: "#0b0f17", fontSize: 32, fontWeight: 800, alignItems: "center", justifyContent: "center" }}>
                    {i + 1}
                  </div>
                  <div style={{ display: "flex", fontSize: 22, letterSpacing: 3, color: s.color, fontWeight: 700 }}>{s.label}</div>
                </div>
                <div style={{ display: "flex", fontSize: 38, fontWeight: 700, marginTop: 20, lineHeight: 1.2 }}>{g.title}</div>
                <div style={{ display: "flex", fontSize: 28, color: "#cbd5e1", marginTop: 14, lineHeight: 1.35 }}>{g.detail}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 40, fontSize: 22, color: "#64748b" }}>
        <div style={{ display: "flex" }}>Verificado em {date} (testes automáticos de links e páginas)</div>
        <div style={{ display: "flex", fontWeight: 700, color: "#94a3b8" }}>{brand}</div>
      </div>
    </div>
  );
}
