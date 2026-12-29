"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, FlaskConical, Inbox, Layers, Megaphone, Radio, Users } from "lucide-react";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/approvals", label: "Aprovações", icon: Layers },
  { href: "/leads", label: "Leads", icon: Users },
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/campaigns", label: "Campanhas", icon: Megaphone },
  { href: "/channels", label: "Canais", icon: Radio },
  { href: "/health", label: "Saúde", icon: Activity },
  { href: "/teste", label: "Modo Teste", icon: FlaskConical },
];

export function Nav({ counts }: { counts: Partial<Record<string, number>> }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-0.5">
      {ITEMS.map(({ href, label, icon: Icon }) => {
        const active = path === href || path.startsWith(`${href}/`);
        const n = counts[href];
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-white",
              active && "bg-zinc-800 text-white",
            )}
          >
            <Icon className="h-4 w-4" />
            <span className="flex-1">{label}</span>
            {n ? <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-white">{n}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
