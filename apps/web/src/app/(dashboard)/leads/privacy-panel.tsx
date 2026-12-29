"use client";

import { useActionState, useState, useTransition } from "react";
import type { LegalBasis } from "@radar/db";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { LEGAL_BASIS_LABEL, type LeadOrigin } from "@/lib/privacy-view";
import { optOutLeadAction, saveLegalBasisAction, type LeadFormState } from "./actions";

export function PrivacyPanel(props: {
  leadId: string;
  writable: boolean;
  origins: LeadOrigin[];
  collectedAt: string;
  legalBasis: LegalBasis;
  note: string | null;
  optOut: string | null;
}) {
  const [state, action] = useActionState<LeadFormState, FormData>(saveLegalBasisAction, {});
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const editable = props.writable && !props.optOut;
  return (
    <section className="border-t border-border pt-4 lg:col-span-2">
      <h3 className="text-xs font-semibold">Privacidade (LGPD)</h3>
      <div className="mt-2 grid gap-5 lg:grid-cols-2">
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>Captado em {props.collectedAt}</p>
          {props.origins.map((o) => (
            <p key={o.field}>
              {o.field}:{" "}
              {o.url ? <a className="underline" href={o.url} target="_blank" rel="noreferrer">{o.source}</a> : o.source}
            </p>
          ))}
          {editable ? null : (
            <p>Base legal: {LEGAL_BASIS_LABEL[props.legalBasis]}{props.note ? ` (${props.note})` : ""}</p>
          )}
          {props.optOut ? <p className="font-medium text-danger">{props.optOut}. O e-mail e o telefone não voltam a ser contatados.</p> : null}
        </div>
        {editable ? (
          <div className="space-y-3">
            <form action={action} className="space-y-3">
              <input type="hidden" name="lead_id" value={props.leadId} />
              <Field label="Base legal">
                <Select name="legal_basis" defaultValue={props.legalBasis}>
                  {Object.entries(LEGAL_BASIS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="Anotação" hint="No consentimento, diga quando e como o lead autorizou.">
                <Input name="legal_basis_note" maxLength={500} defaultValue={props.note ?? ""} />
              </Field>
              <div className="flex items-center gap-3">
                <SubmitButton size="sm" variant="outline" pendingText="Salvando…">Salvar base legal</SubmitButton>
                {state.ok ? <span className="text-xs text-ok">{state.ok}</span> : null}
                {state.error ? <span className="text-xs text-danger">{state.error}</span> : null}
              </div>
            </form>
            {confirming ? (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span>Descadastrar encerra as campanhas e bloqueia o contato. Não dá para desfazer aqui.</span>
                <Button size="sm" variant="outline" className="text-danger" disabled={pending} onClick={() => start(async () => setError((await optOutLeadAction(props.leadId)).error))}>
                  {pending ? "Descadastrando…" : "Confirmar"}
                </Button>
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Cancelar</Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirming(true)}>Descadastrar lead</Button>
            )}
            {error ? <p className="text-xs text-danger">{error}</p> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
