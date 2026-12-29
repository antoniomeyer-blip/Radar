import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Radar } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Entrar" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const me = await getCurrentUser();
  if (me) redirect(me.mustChangePassword ? "/trocar-senha" : "/approvals");
  const { next } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2">
          <Radar className="h-6 w-6" />
          <span className="text-lg font-semibold">Radar</span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Entrar</h1>
        <p className="mb-6 mt-1 text-sm text-muted-foreground">Prospecção multicanal orientada a sinais reais.</p>
        <LoginForm next={next} />
      </div>
    </main>
  );
}
