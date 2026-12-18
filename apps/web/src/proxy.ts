import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "./lib/auth/jwt";

/**
 * Barreira de autenticação das páginas. Webhooks, tracking, cards assinados,
 * rotas internas e o login ficam de fora. A checagem completa (session_version,
 * workspace, RLS) acontece no servidor em requireUser()/requireWorkspace().
 */
export async function proxy(req: NextRequest) {
  const secret = process.env.AUTH_SECRET ?? "";
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value, secret);
  if (!session) {
    if (req.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "não autenticado" }, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = req.nextUrl.pathname === "/" ? "" : `?next=${encodeURIComponent(req.nextUrl.pathname)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!login|trocar-senha|_next/|favicon\\.ico|api/webhooks/|api/t/|api/og/|api/internal/|api/oauth/|api/health).*)",
  ],
};
