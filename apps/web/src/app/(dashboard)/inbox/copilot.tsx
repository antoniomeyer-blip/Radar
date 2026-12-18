"use client";

import { useState, useTransition } from "react";
import { Ban, RefreshCw, Send, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select, Textarea } from "@/components/ui/input";
import { optOutAction, regenerateDraftAction, sendReplyAction } from "./actions";

export function Copilot(props: {
  campaignLeadId: string;
  intent: string | null;
  confidence: number | null;
  summary: string | null;
  optedOut: boolean;
  draft: { text: string; subject: string | null; channelId: string | null } | null;
  channels: Array<{ id: string; label: string; type: string }>;
  defaultChannelId: string | null;
}) {
  const [text, setText] = useState(props.draft?.text ?? "");
  const [subject, setSubject] = useState(props.draft?.subject ?? "");
  const [channelId, setChannelId] = useState(props.defaultChannelId ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const isEmail = props.channels.find((c) => c.id === channelId)?.type === "email";

  const run = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn();
      setMsg({ ok: r.ok, text: r.message });
    });

  return (
    <Card className="flex flex-col p-5">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-accent" />
        <h3 className="text-sm font-semibold">Copiloto</h3>
        {props.intent ? <Badge tone="info">{props.intent}{props.confidence != null ? ` · ${Math.round(props.confidence * 100)}%` : ""}</Badge> : null}
      </div>
      {props.summary ? <p className="mt-2 text-xs text-muted-foreground">{props.summary}</p> : null}

      {props.optedOut ? (
        <p className="mt-4 rounded-md bg-red-50 p-3 text-xs text-red-700">Este lead pediu para não ser contatado. Envio bloqueado.</p>
      ) : (
        <>
          <label className="mt-4 text-xs text-muted-foreground">Responder por</label>
          <Select value={channelId} onChange={(e) => setChannelId(e.target.value)} className="mt-1">
            {props.channels.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </Select>
          {isEmail ? <Input className="mt-2" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Assunto (vazio = Re: …)" /> : null}
          <Textarea className="mt-2 flex-1 text-sm" rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={props.draft ? "" : "Sem rascunho. Escreva ou gere um com a IA."} />
          <p className="mt-1 text-[11px] text-muted-foreground">{isEmail ? "Vai como e-mail no mesmo thread." : "Linha em branco separa balões. Sai com digitando… e respeita a fila do chip."}</p>
          <div className="mt-3 flex gap-2">
            <Button className="flex-1" disabled={pending || !text.trim() || !channelId} onClick={() => run(() => sendReplyAction(props.campaignLeadId, channelId, text, subject))}>
              <Send className="h-4 w-4" /> Enviar
            </Button>
            <Button variant="outline" disabled={pending} onClick={() => run(() => regenerateDraftAction(props.campaignLeadId))} title="Gerar outro rascunho">
              <RefreshCw className="h-4 w-4" />
            </Button>
            <Button variant="ghost" className="text-danger" disabled={pending} onClick={() => run(() => optOutAction(props.campaignLeadId))} title="Aplicar opt-out">
              <Ban className="h-4 w-4" />
            </Button>
          </div>
        </>
      )}
      {msg ? <p className={`mt-2 text-xs ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</p> : null}
    </Card>
  );
}
