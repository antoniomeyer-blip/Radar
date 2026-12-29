import { LogOut, Radar } from "lucide-react";
import { Nav } from "@/components/nav";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { logoutAction } from "../(auth)/actions";
import { leaveDemoAction } from "./teste/actions";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, workspace } = await requireWorkspace();
  const [c] = await userTx(user.id, (tx) => tx<{ approvals: number; inbox: number }[]>`
    select
      (select count(*)::int from outbound_engine.campaign_leads where workspace_id = ${workspace.id} and state = 'pending_approval') as approvals,
      (select count(*)::int from outbound_engine.campaign_leads where workspace_id = ${workspace.id}
          and state = 'replied_human' and intent_classification in ('hot','objection','positive_permission')) as inbox`);
  const demo = workspace.settings.demo === true;
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col bg-zinc-950 p-3 text-white">
        <div className="mb-6 flex items-center gap-2 px-3 pt-2">
          <Radar className="h-5 w-5" />
          <div className="min-w-0">
            <div className="text-sm font-semibold">Radar</div>
            <div className="truncate text-[11px] text-zinc-500">{workspace.name}</div>
          </div>
        </div>
        <Nav counts={{ "/approvals": c?.approvals ?? 0, "/inbox": c?.inbox ?? 0 }} />
        <div className="mt-auto border-t border-zinc-800 px-3 pt-3">
          <div className="truncate text-xs text-zinc-400">{user.displayName ?? user.email}</div>
          <div className="mt-2 flex items-center justify-between">
            <a href="/trocar-senha" className="text-[11px] text-zinc-500 hover:text-white">Trocar senha</a>
            <form action={logoutAction}>
              <button className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-white" title="Sair">
                <LogOut className="h-3 w-3" /> Sair
              </button>
            </form>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-8 py-8">
        {demo ? (
          <form action={leaveDemoAction} className="mb-6 flex items-center justify-between rounded-md bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <span>Demonstração: empresas, pessoas e mensagens são fictícias.</span>
            <button className="font-medium underline">Voltar para a área real</button>
          </form>
        ) : null}
        {children}
      </main>
    </div>
  );
}
