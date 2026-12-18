"use client";

import { useActionState, useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { SubmitButton } from "@/components/submit-button";
import { Field, Input, Select } from "@/components/ui/input";
import { connectSmtpAction, connectWhatsappAction, importVoiceAction, pollConnectionAction, type ActionState } from "./actions";

const WARMUP_OPTIONS = (
  <>
    <option value="novo">Chip/caixa novo (15/dia)</option>
    <option value="aquecendo">Aquecendo (30/dia)</option>
    <option value="maduro">Maduro (60/dia)</option>
  </>
);

export function WhatsappConnectForm() {
  const [state, action] = useActionState<ActionState, FormData>(connectWhatsappAction, {});
  const [provider, setProvider] = useState("evolution");
  const [conn, setConn] = useState<string | null>(null);

  useEffect(() => {
    if (!state.channelId || !state.qr) return;
    setConn("connecting");
    const t = setInterval(async () => {
      const r = await pollConnectionAction(state.channelId!);
      setConn(r.state);
      if (r.state === "open") clearInterval(t);
    }, 3000);
    return () => clearInterval(t);
  }, [state.channelId, state.qr]);

  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <Field label="Provedor">
        <Select name="provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="evolution">Evolution API (QR Code)</option>
          <option value="waha">WAHA (QR Code)</option>
          <option value="cloud_api">WhatsApp Cloud API (oficial)</option>
        </Select>
      </Field>
      <Field label="Número do chip">
        <Input name="number" required placeholder="(11) 98765-4321" />
      </Field>
      <Field label="Nome de exibição">
        <Input name="display_name" placeholder="Ana · Comercial" />
      </Field>
      <Field label="Perfil de aquecimento">
        <Select name="warmup" defaultValue="novo">{WARMUP_OPTIONS}</Select>
      </Field>
      {provider === "cloud_api" ? (
        <>
          <Field label="Access token (System User)" className="sm:col-span-2">
            <Input name="access_token" type="password" required />
          </Field>
          <Field label="Phone Number ID">
            <Input name="phone_number_id" required />
          </Field>
          <Field label="WABA ID (opcional)">
            <Input name="waba_id" />
          </Field>
        </>
      ) : (
        <details className="sm:col-span-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Servidor próprio (opcional: usa o padrão do ambiente)</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Input name="base_url" placeholder="https://evolution.seudominio.com" />
            <Input name="api_key" type="password" placeholder="API key" />
          </div>
        </details>
      )}
      <div className="sm:col-span-2 flex items-center gap-3">
        <SubmitButton pendingText="Conectando…">Conectar WhatsApp</SubmitButton>
        {state.error ? <span className="text-sm text-danger">{state.error}</span> : null}
        {state.ok && !state.qr ? <span className="text-sm text-ok">{state.ok}</span> : null}
      </div>
      {state.qr ? (
        <div className="sm:col-span-2 flex items-center gap-6 rounded-md border border-border p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={state.qr} alt="QR Code do WhatsApp" className="h-52 w-52" />
          <div className="text-sm">
            {conn === "open" ? (
              <p className="flex items-center gap-2 font-medium text-ok"><CheckCircle2 className="h-4 w-4" /> Conectado! O chip já entra na fila.</p>
            ) : (
              <>
                <p className="font-medium">WhatsApp → Aparelhos conectados → Conectar aparelho</p>
                {state.pairingCode ? <p className="mt-1 text-muted-foreground">Ou use o código: <b>{state.pairingCode}</b></p> : null}
                <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> aguardando leitura…</p>
              </>
            )}
          </div>
        </div>
      ) : null}
    </form>
  );
}

export function SmtpConnectForm() {
  const [state, action] = useActionState<ActionState, FormData>(connectSmtpAction, {});
  const [provider, setProvider] = useState("smtp_resend");
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <Field label="Provedor">
        <Select name="provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="smtp_resend">Resend</option>
          <option value="smtp_ses">AWS SES</option>
        </Select>
      </Field>
      <Field label="E-mail remetente">
        <Input name="email" type="email" required placeholder="ana@prospeccao.suaempresa.com.br" />
      </Field>
      <Field label="Nome do remetente">
        <Input name="display_name" placeholder="Ana Souza" />
      </Field>
      <Field label="Perfil de aquecimento">
        <Select name="warmup" defaultValue="novo">{WARMUP_OPTIONS}</Select>
      </Field>
      {provider === "smtp_resend" ? (
        <Field label="API key (vazio = padrão do ambiente)" className="sm:col-span-2">
          <Input name="api_key" type="password" placeholder="re_..." />
        </Field>
      ) : (
        <>
          <Field label="Região"><Input name="region" defaultValue="sa-east-1" /></Field>
          <Field label="Configuration set (eventos)"><Input name="configuration_set" /></Field>
          <Field label="Access key ID"><Input name="access_key_id" /></Field>
          <Field label="Secret access key"><Input name="secret_access_key" type="password" /></Field>
        </>
      )}
      <div className="sm:col-span-2 flex items-center gap-3">
        <SubmitButton>Conectar caixa</SubmitButton>
        {state.error ? <span className="text-sm text-danger">{state.error}</span> : null}
        {state.ok ? <span className="text-sm text-ok">{state.ok}</span> : null}
      </div>
    </form>
  );
}

export function VoiceImportForm() {
  const [state, action] = useActionState<ActionState, FormData>(importVoiceAction, {});
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <Field label="Exports do WhatsApp (.txt)" hint="Conversa → Mais → Exportar conversa → Sem mídia. Até 50 arquivos." className="sm:col-span-2">
        <Input name="files" type="file" accept=".txt,text/plain" multiple required className="h-auto py-1.5" />
      </Field>
      <Field label="Seu nome como aparece na conversa">
        <Input name="seller_name" required placeholder="Ana Souza" />
      </Field>
      <Field label="Nome do perfil">
        <Input name="profile_name" placeholder="Ana · tom consultivo" />
      </Field>
      <div className="sm:col-span-2 flex items-center gap-3">
        <SubmitButton pendingText="Analisando conversas…">Clonar estilo</SubmitButton>
        {state.error ? <span className="text-sm text-danger">{state.error}</span> : null}
        {state.ok ? <span className="text-sm text-ok">{state.ok}</span> : null}
      </div>
    </form>
  );
}
