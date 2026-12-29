"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { Field, Input, Textarea } from "@/components/ui/input";
import { evaluateLeadAction, type LeadFormState } from "./actions";

export function EvaluateForm({ leadId, linkedinUrl, linkedinText, evaluated }: { leadId: string; linkedinUrl: string | null; linkedinText: string | null; evaluated: boolean }) {
  const [state, action] = useActionState<LeadFormState, FormData>(evaluateLeadAction, {});
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="lead_id" value={leadId} />
      <Field label="Link do LinkedIn do decisor (opcional)">
        <Input name="linkedin_url" defaultValue={linkedinUrl ?? ""} placeholder="https://www.linkedin.com/in/nome" />
      </Field>
      <Field label="Texto do perfil do LinkedIn (opcional)" hint="Abra o perfil, copie Sobre, Formação, Licenças e certificados e cole aqui. O Radar não entra no LinkedIn sozinho.">
        <Textarea name="linkedin_text" rows={4} maxLength={20000} defaultValue={linkedinText ?? ""} />
      </Field>
      <div className="flex items-center gap-3">
        <SubmitButton size="sm" className="shrink-0" pendingText="Enviando…">{evaluated ? "Avaliar de novo" : "Avaliar"}</SubmitButton>
        {state.ok ? <span className="text-xs text-ok">{state.ok}</span> : null}
        {state.error ? <span className="text-xs text-danger">{state.error}</span> : null}
      </div>
    </form>
  );
}
