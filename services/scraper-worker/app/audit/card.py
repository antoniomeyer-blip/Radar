"""Card PNG 1080x1350 do Cavalo de Troia, desenhado no Chromium do scraper-worker.

Mesmo layout do apps/web/src/lib/og/trojan-card.tsx (que continua como fallback em Node).
"""

import base64
import html
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

SEVERITY = {
    "high": ("CRÍTICO", "#ef4444", "rgba(239,68,68,0.14)"),
    "medium": ("ATENÇÃO", "#f59e0b", "rgba(245,158,11,0.14)"),
}


def card_html(*, company: str, city: str | None, gaps: list[dict[str, Any]], screenshot_png: bytes | None,
              checked_at: datetime, brand: str = "Radar") -> str:
    e = html.escape
    when = checked_at.astimezone(ZoneInfo("America/Sao_Paulo")).strftime("%d/%m/%Y, %H:%M")
    shot = (
        f'<img src="data:image/png;base64,{base64.b64encode(screenshot_png).decode()}" alt="">'
        if screenshot_png else '<div class="noshot">Screenshot mobile indisponível</div>'
    )
    items = []
    for i, g in enumerate(gaps[:2]):
        label, color, bg = SEVERITY.get(str(g.get("severity")), SEVERITY["high"])
        items.append(
            f'<div class="gap" style="background:{bg};border-color:{color}">'
            f'<div class="head"><div class="n" style="background:{color}">{i + 1}</div>'
            f'<div class="sev" style="color:{color}">{label}</div></div>'
            f'<div class="title">{e(str(g.get("title", "")))}</div>'
            f'<div class="detail">{e(str(g.get("detail", "")))}</div></div>'
        )
    return f"""<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>
*{{box-sizing:border-box;margin:0}}
body{{width:1080px;height:1350px;background:#0b0f17;color:#f8fafc;font-family:Inter,'Segoe UI',Roboto,Arial,sans-serif;
  padding:64px;display:flex;flex-direction:column}}
.kicker{{font-size:26px;letter-spacing:4px;color:#94a3b8}}
.company{{font-size:60px;font-weight:700;margin-top:12px;line-height:1.1}}
.city{{font-size:28px;color:#94a3b8;margin-top:8px}}
.main{{display:flex;flex:1;margin-top:48px;gap:40px;min-height:0}}
.phone{{width:400px;height:820px;border-radius:48px;border:10px solid #1e293b;overflow:hidden;background:#111827;
  display:flex;align-items:center;justify-content:center;flex-shrink:0}}
.phone img{{width:380px;height:800px;object-fit:cover;object-position:top}}
.noshot{{font-size:26px;color:#475569;padding:40px;text-align:center}}
.gaps{{display:flex;flex-direction:column;flex:1;gap:28px}}
.gap{{border:3px solid;border-radius:28px;padding:32px}}
.head{{display:flex;align-items:center;gap:16px}}
.n{{width:52px;height:52px;border-radius:26px;color:#0b0f17;font-size:32px;font-weight:800;display:flex;align-items:center;justify-content:center}}
.sev{{font-size:22px;letter-spacing:3px;font-weight:700}}
.title{{font-size:38px;font-weight:700;margin-top:20px;line-height:1.2}}
.detail{{font-size:28px;color:#cbd5e1;margin-top:14px;line-height:1.35}}
.foot{{display:flex;justify-content:space-between;margin-top:40px;font-size:22px;color:#64748b}}
.brand{{font-weight:700;color:#94a3b8}}
</style></head><body>
<div class="kicker">DIAGNÓSTICO RÁPIDO</div>
<div class="company">{e(company)}</div>
{f'<div class="city">{e(city)}</div>' if city else ''}
<div class="main"><div class="phone">{shot}</div><div class="gaps">{''.join(items)}</div></div>
<div class="foot"><div>Verificado em {when} (testes automáticos de links e páginas)</div><div class="brand">{e(brand)}</div></div>
</body></html>"""
