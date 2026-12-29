import { serviceTx, userTx } from "@/lib/db";

/**
 * Descadastra o lead em nome do usuário (RLS decide se ele pode) e registra quem fez.
 * O banco cancela a fila, encerra as campanhas, apaga a avaliação e bloqueia o contato.
 */
export async function optOutLead(userId: string, workspaceId: string, leadId: string, source: "inbox" | "leads"): Promise<boolean> {
  const rows = await userTx(userId, (tx) => tx`
    update outbound_engine.leads set opt_out = true
     where id = ${leadId} and workspace_id = ${workspaceId} and not opt_out returning id`);
  if (!rows.length) return false;
  await serviceTx((tx) => tx`
    insert into outbound_engine.lead_events (workspace_id, lead_id, event_type, metadata)
    values (${workspaceId}, ${leadId}, 'opt_out', ${tx.json({ source, user_id: userId })})`);
  return true;
}
