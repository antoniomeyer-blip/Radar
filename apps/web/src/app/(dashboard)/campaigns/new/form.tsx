"use client";

import { useActionState, useState } from "react";
import { Mail, MessageCircle, Plus, Trash2 } from "lucide-react";
import type { CadenceStep } from "@radar/shared";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { createCampaignAction, type CampaignFormState } from "../actions";

const DEFAULT_STEPS: CadenceStep[] = [
  { channel: "whatsapp", delay_h: 0, bubbles: ["Oi {{first_name}}, tudo bem?", "Vi a {{company}} no Google e reparei numa coisa no agendamento de vocês. Posso te mandar um print rápido?"] },
  { channel: "email", delay_h: 48, bubbles: [], email_subject: "{{company}}: o print que comentei", email_body: "Oi {{first_name}},\n\nTentei falar pelo WhatsApp. Fiz um diagnóstico rápido do site e do Instagram da {{company}} e achei dois pontos que estão fazendo vocês perderem agendamentos.\n\nPosso te mandar?" },
  { channel: "whatsapp", delay_h: 72, bubbles: ["{{first_name}}, só pra não deixar passar: quer que eu te mande o diagnóstico?"] },
];

export function CampaignForm({ voices }: { voices: Array<{ id: string; name: string }> }) {
  const [state, action] = useActionState<CampaignFormState, FormData>(createCampaignAction, {});
  const [steps, setSteps] = useState<CadenceStep[]>(DEFAULT_STEPS);
  const update = (i: number, patch: Partial<CadenceStep>) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="steps_json" value={JSON.stringify(steps)} />
      <Card>
        <CardHeader title="1. ICP e região" description="O scraper busca no Google Maps, filtra contadores e fixos e enriquece pelo CNPJ." />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome da campanha" className="sm:col-span-2">
            <Input name="name" required placeholder="Clínicas odontológicas · Campinas" />
          </Field>
          <Field label="Termos de busca" hint="Um por linha ou separados por vírgula">
            <Textarea name="search_terms" required rows={3} placeholder={"clínica odontológica\nimplante dentário"} />
          </Field>
          <Field label="Cidades" hint="Uma por linha">
            <Textarea name="cities" required rows={3} placeholder={"Campinas\nValinhos"} />
          </Field>
          <Field label="UF">
            <Input name="state" maxLength={2} placeholder="SP" />
          </Field>
          <Field label="CNAEs (opcional)" hint="Filtra pelo CNPJ quando encontrado">
            <Input name="cnaes" placeholder="8630-5/04" />
          </Field>
          <Field label="Nota mínima no Maps">
            <Input name="min_rating" type="number" step="0.1" min={0} max={5} placeholder="3.5" />
          </Field>
          <Field label="Máximo de leads">
            <Input name="max_leads" type="number" min={1} max={2000} defaultValue={100} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="require_website" /> Só empresas com site
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="instagram_lookup" defaultChecked /> Buscar Instagram e link da bio
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="learning_score" defaultChecked /> Dar nota de interesse em cursos (Instagram, LinkedIn e Google)
          </label>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="2. Gatilhos ativos" description="Entrega de valor antes da venda, com fatos verificáveis." />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="trojan_enabled" defaultChecked className="mt-1" />
            <span>
              <b>Modo Cavalo de Troia</b>
              <span className="block text-xs text-muted-foreground">1º toque pede permissão; o card PNG com 2 gargalos só vai depois do &quot;pode mandar&quot;.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="gap_detector_enabled" defaultChecked className="mt-1" />
            <span>
              <b>Detector de furo operacional</b>
              <span className="block text-xs text-muted-foreground">Testa wa.me, link da bio e agendamento (HTTP 200 ou quebrado) e tira screenshot mobile.</span>
            </span>
          </label>
          <Field label="Sua oferta (contexto para a IA)" className="sm:col-span-2">
            <Textarea name="offer_context" rows={3} placeholder="Agência que monta agendamento online pelo WhatsApp para clínicas. Ticket R$ 900/mês." />
          </Field>
          <Field label="Voz (Modo Sombra)" hint="Perfis criados em Canais → Modo Sombra">
            <Select name="voice_profile_id" defaultValue="">
              <option value="">Tom padrão</option>
              {voices.map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </Select>
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="3. Cadência Líquida" description="Resposta cancela tudo na hora. Abertura dupla ou clique antecipa o próximo passo para o horário comercial." />
        <CardBody className="space-y-3">
          {steps.map((s, i) => (
            <div key={i} className="rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-semibold text-muted-foreground">Passo {i + 1}</span>
                <Select value={s.channel} onChange={(e) => update(i, { channel: e.target.value as CadenceStep["channel"] })} className="w-36">
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">E-mail</option>
                </Select>
                {s.channel === "whatsapp" ? <MessageCircle className="h-4 w-4 text-green-600" /> : <Mail className="h-4 w-4 text-blue-600" />}
                <span className="text-xs text-muted-foreground">{i === 0 ? "após aprovação +" : "após o passo anterior +"}</span>
                <Input type="number" min={0} value={s.delay_h} onChange={(e) => update(i, { delay_h: Number(e.target.value) })} className="w-20" />
                <span className="text-xs text-muted-foreground">horas</span>
                <Button type="button" variant="ghost" size="icon" className="ml-auto" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} disabled={steps.length === 1}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {s.channel === "whatsapp" ? (
                <Textarea
                  className="mt-2"
                  rows={3}
                  value={s.bubbles.join("\n\n")}
                  onChange={(e) => update(i, { bubbles: e.target.value.split(/\n{2,}/) })}
                  placeholder="Um balão por parágrafo. Use {{first_name}}, {{company}}, {{city}}"
                />
              ) : (
                <div className="mt-2 grid gap-2">
                  <Input value={s.email_subject ?? ""} onChange={(e) => update(i, { email_subject: e.target.value })} placeholder="Assunto" />
                  <Textarea rows={4} value={s.email_body ?? ""} onChange={(e) => update(i, { email_body: e.target.value })} placeholder="Corpo do e-mail" />
                </div>
              )}
              {i === 0 ? <p className="mt-1 text-[11px] text-muted-foreground">Com Cavalo de Troia ativo, o passo 1 usa os balões gerados pela IA a partir da auditoria.</p> : null}
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => setSteps((s) => [...s, { channel: "whatsapp", delay_h: 48, bubbles: [] }])}>
            <Plus className="h-4 w-4" /> Adicionar passo
          </Button>
          <div className="grid gap-4 pt-2 sm:grid-cols-3">
            <Field label="Antecipar após N aberturas">
              <Input name="accel_opens" type="number" min={1} defaultValue={2} />
            </Field>
            <label className="flex items-center gap-2 pt-5 text-sm">
              <input type="checkbox" name="accel_click" defaultChecked /> Antecipar em clique
            </label>
            <Field label="'Fala depois' volta em (dias)">
              <Input name="later_days" type="number" min={1} max={90} defaultValue={7} />
            </Field>
          </div>
        </CardBody>
      </Card>

      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="start" defaultChecked /> Iniciar a captação agora
        </label>
        <div className="flex items-center gap-3">
          {state.error ? <p className="text-sm text-danger">{state.error}</p> : null}
          <SubmitButton pendingText="Criando…">Criar campanha</SubmitButton>
        </div>
      </div>
    </form>
  );
}
