"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { Field, Input } from "@/components/ui/input";
import { changePasswordAction, type AuthState } from "../actions";

export function ChangePasswordForm() {
  const [state, action] = useActionState<AuthState, FormData>(changePasswordAction, {});
  return (
    <form action={action} className="space-y-4">
      <Field label="Senha atual (a temporária)">
        <Input name="current" type="password" autoComplete="current-password" required />
      </Field>
      <Field label="Nova senha" hint="Mínimo de 10 caracteres, com letras e números.">
        <Input name="password" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      <Field label="Repita a nova senha">
        <Input name="confirm" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      {state.error ? <p className="text-sm text-danger">{state.error}</p> : null}
      <SubmitButton className="w-full">Salvar nova senha</SubmitButton>
    </form>
  );
}
