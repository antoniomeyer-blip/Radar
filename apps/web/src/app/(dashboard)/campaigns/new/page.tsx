import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { requireWorkspace } from "@/lib/auth/session";
import { userTx } from "@/lib/db";
import { CampaignForm } from "./form";

export const metadata: Metadata = { title: "Nova campanha" };

export default async function NewCampaignPage() {
  const { user, workspace } = await requireWorkspace();
  const voices = await userTx(user.id, (tx) => tx<{ id: string; name: string }[]>`
    select id, name from outbound_engine.voice_profiles where workspace_id = ${workspace.id} order by created_at desc`);
  return (
    <div className="max-w-4xl">
      <PageHeader title="Nova campanha" description="Defina quem prospectar, quais gatilhos usar e como a cadência reage ao comportamento do lead." />
      <CampaignForm voices={voices} />
    </div>
  );
}
