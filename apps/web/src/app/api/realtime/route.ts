import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { asUser, type Db } from "@radar/db";
import { db, freshDb, onWorkers } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * "Realtime" sem Supabase: Server-Sent Events. A cada 3 s consulta (com RLS do
 * usuário) o último instante de mudança de cada tópico e avisa o browser, que
 * faz router.refresh(). Barato no Neon: 1 query agregada por ciclo.
 */
const TOPICS = ["inbox", "approvals", "channels", "queue", "leads"] as const;
type Topic = (typeof TOPICS)[number];

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return new Response("unauthorized", { status: 401 });
  const wanted = new Set((req.nextUrl.searchParams.get("topics") ?? TOPICS.join(",")).split(",").filter((t): t is Topic => (TOPICS as readonly string[]).includes(t)));

  const encoder = new TextEncoder();
  let last: Record<string, string> = {};
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      send("ready", { topics: [...wanted] });
      // Workers: uma conexão para o stream inteiro (o plano grátis limita conexões por requisição)
      const conn: Db = onWorkers ? freshDb() : db();
      const deadline = Date.now() + 5 * 60_000; // reconecta a cada 5 min (EventSource reabre sozinho)
      while (!req.signal.aborted && Date.now() < deadline) {
        try {
          const [row] = await asUser(conn, user.id, (tx) => tx<Record<Topic, string | null>[]>`
            select
              (select greatest(max(m.created_at), (select max(e.created_at) from outbound_engine.lead_events e))::text
                 from outbound_engine.messages m) as inbox,
              (select max(updated_at)::text from outbound_engine.campaign_leads) as approvals,
              (select max(updated_at)::text from outbound_engine.channels) as channels,
              (select max(updated_at)::text from outbound_engine.outbound_queue) as queue,
              (select max(updated_at)::text from outbound_engine.lead_learning_scores) as leads`);
          const changed = [...wanted].filter((t) => row && last[t] !== undefined && row[t] !== last[t]);
          if (row) last = Object.fromEntries([...wanted].map((t) => [t, row[t] ?? ""]));
          if (changed.length) send("change", { topics: changed });
          else controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          /* banco acordando (Neon suspende): tenta no próximo ciclo */
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (onWorkers) await conn.end({ timeout: 1 });
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
}
