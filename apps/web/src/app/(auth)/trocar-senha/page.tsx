import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { ChangePasswordForm } from "./form";

export const metadata: Metadata = { title: "Trocar senha" };

export default async function ChangePasswordPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight">Defina sua senha</h1>
        <p className="mb-6 mt-1 text-sm text-muted-foreground">
          {me.mustChangePassword ? "Primeiro acesso: troque a senha temporária para continuar." : "Troque sua senha de acesso."}
        </p>
        <ChangePasswordForm />
      </div>
    </main>
  );
}
