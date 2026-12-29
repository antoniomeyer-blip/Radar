"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** Assina o SSE /api/realtime e faz router.refresh() quando um tópico muda. */
export function RealtimeRefresh({ topics }: { topics: Array<"inbox" | "approvals" | "channels" | "queue" | "leads"> }) {
  const router = useRouter();
  const [live, setLive] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const key = topics.join(",");
  useEffect(() => {
    const es = new EventSource(`/api/realtime?topics=${key}`);
    es.addEventListener("ready", () => setLive(true));
    es.addEventListener("change", () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), 250);
    });
    es.onerror = () => setLive(false);
    return () => es.close();
  }, [key, router]);
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground" title="Atualização em tempo real">
      <span className={`h-2 w-2 rounded-full ${live ? "bg-green-500" : "bg-zinc-300"}`} />
      {live ? "ao vivo" : "reconectando"}
    </span>
  );
}
