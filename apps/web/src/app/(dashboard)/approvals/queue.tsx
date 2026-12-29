"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AlertTriangle, Building2, CheckCircle2, ExternalLink, Globe, AtSign, Mail, MessageCircle, XCircle } from "lucide-react";
import type { DetectedGap } from "@radar/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { LearningSummary } from "@/components/learning-score";
import type { LearningView } from "@/lib/learning-view";
import { approveAction, discardAction } from "./actions";

export interface ApprovalItem {
  id: string;
  campaign: string;
  lead: {
    company: string;
    decisionMaker: string | null;
    role: string | null;
    city: string;
    cnpj: string | null;
    whatsapp: string | null;
    whatsappValid: boolean | null;
    email: string | null;
    emailStatus: string;
    website: string | null;
    instagram: string | null;
    source: string | null;
    enrichment: unknown;
  };
  learning: LearningView | null;
  gaps: DetectedGap[];
  evidence: unknown;
  cardUrl: string | null;
  bubbles: string[];
}

export function ApprovalQueue({ items }: { items: ApprovalItem[] }) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const [done, setDone] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Pulados vão para o fim da fila; aprovados/descartados somem.
  const queue = useMemo(() => {
    const live = items.filter((i) => !done.includes(i.id));
    return [...live.filter((i) => !skipped.includes(i.id)), ...live.filter((i) => skipped.includes(i.id))];
  }, [items, skipped, done]);
  const current = queue[0];

  useEffect(() => {
    setEditing(false);
    setDraft(current?.bubbles.join("\n\n") ?? "");
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const approve = useCallback(() => {
    if (!current || pending) return;
    const edited = editing ? draft.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean) : undefined;
    const id = current.id;
    start(async () => {
      const r = await approveAction(id, edited);
      setFlash({ ok: r.ok, text: r.message });
      if (r.ok) setDone((d) => [...d, id]);
    });
  }, [current, pending, editing, draft]);

  const skip = useCallback(() => {
    if (!current) return;
    setSkipped((s) => [...s.filter((x) => x !== current.id), current.id]);
  }, [current]);

  const discard = useCallback(() => {
    if (!current || pending) return;
    const id = current.id;
    start(async () => {
      const r = await discardAction(id);
      setFlash({ ok: r.ok, text: r.message });
      if (r.ok) setDone((d) => [...d, id]);
    });
  }, [current, pending]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
      if (inField) {
        if (e.key === "Escape") {
          setEditing(false);
          (e.target as HTMLElement).blur();
        }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          approve();
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        approve();
      } else if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        setEditing(true);
        setTimeout(() => textRef.current?.focus(), 0);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        skip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approve, skip]);

  if (!current) {
    return (
      <Card className="flex flex-col items-center justify-center py-20 text-center">
        <CheckCircle2 className="h-10 w-10 text-ok" />
        <p className="mt-3 font-medium">Fila zerada</p>
        <p className="mt-1 text-sm text-muted-foreground">Novos leads aparecem aqui assim que o scraper e a IA terminarem a auditoria.</p>
        {flash ? <p className="mt-4 text-xs text-muted-foreground">{flash.text}</p> : null}
      </Card>
    );
  }

  const l = current.lead;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {queue.length} na fila · campanha <b className="text-foreground">{current.campaign}</b>
        </span>
        <span className="flex items-center gap-3">
          <span><kbd>Enter</kbd> aprovar</span>
          <span><kbd>E</kbd> editar</span>
          <span><kbd>⌫</kbd> pular</span>
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_360px_1fr]">
        {/* Dossiê */}
        <Card className="p-5">
          <div className="flex items-start gap-3">
            <Building2 className="mt-1 h-5 w-5 text-muted-foreground" />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold leading-tight">{l.company}</h2>
              <p className="text-sm text-muted-foreground">{[l.decisionMaker, l.role].filter(Boolean).join(" · ") || "Decisor não identificado"}</p>
              <p className="text-xs text-muted-foreground">{l.city}{l.cnpj ? ` · CNPJ ${l.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")}` : ""}</p>
            </div>
          </div>
          <dl className="mt-4 space-y-2 text-sm">
            <Row icon={<MessageCircle className="h-4 w-4" />} label={l.whatsapp ?? "sem WhatsApp"}>
              {l.whatsapp ? <Badge tone={l.whatsappValid === true ? "ok" : l.whatsappValid === false ? "danger" : "neutral"}>{l.whatsappValid === true ? "validado" : l.whatsappValid === false ? "inválido" : "a validar"}</Badge> : null}
            </Row>
            <Row icon={<Mail className="h-4 w-4" />} label={l.email ?? "sem e-mail"}>
              {l.email ? <Badge tone={l.emailStatus === "valid" ? "ok" : l.emailStatus === "invalid" ? "danger" : "warn"}>{l.emailStatus}</Badge> : null}
            </Row>
            {l.website ? (
              <Row icon={<Globe className="h-4 w-4" />} label="">
                <a href={l.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate text-accent hover:underline">
                  {l.website.replace(/^https?:\/\//, "")} <ExternalLink className="h-3 w-3" />
                </a>
              </Row>
            ) : null}
            {l.instagram ? <Row icon={<AtSign className="h-4 w-4" />} label={`@${l.instagram}`} /> : null}
            {l.source ? <Row icon={<span className="text-[10px]">src</span>} label={`telefone via ${l.source}`} /> : null}
          </dl>
          {current.learning ? (
            <div className="mt-5">
              <LearningSummary view={current.learning} max={2} />
            </div>
          ) : null}
          {current.gaps.length ? (
            <div className="mt-5 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Gargalos verificados</h3>
              {current.gaps.map((g, i) => (
                <div key={i} className="rounded-md border border-border p-3">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <AlertTriangle className={`h-4 w-4 ${g.severity === "high" ? "text-danger" : "text-warn"}`} />
                    {g.title}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{g.detail}</p>
                  <p className="mt-1 font-mono text-[10px] text-muted-foreground">evidência: {g.evidence_ref}</p>
                </div>
              ))}
            </div>
          ) : null}
          {current.evidence ? (
            <details className="mt-4 text-xs">
              <summary className="cursor-pointer text-muted-foreground">Evidência bruta</summary>
              <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 text-[10px]">{JSON.stringify(current.evidence, null, 2)}</pre>
            </details>
          ) : null}
        </Card>

        {/* Card PNG */}
        <Card className="flex items-center justify-center overflow-hidden bg-zinc-950 p-3">
          {current.cardUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={current.cardUrl} src={current.cardUrl} alt="Card do diagnóstico" className="w-full rounded" />
          ) : (
            <p className="p-8 text-center text-sm text-zinc-400">Campanha sem Cavalo de Troia ou sem gargalos: o 1º toque usa a cadência.</p>
          )}
        </Card>

        {/* Balões */}
        <Card className="flex flex-col p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">1º toque (sem link nem anexo)</h3>
          {editing ? (
            <Textarea ref={textRef} value={draft} onChange={(e) => setDraft(e.target.value)} className="mt-3 flex-1 text-sm" rows={10} placeholder="Um balão por parágrafo (linha em branco separa)" />
          ) : (
            <div className="mt-3 flex-1 space-y-2">
              {current.bubbles.length ? (
                current.bubbles.map((b, i) => (
                  <div key={i} className="ml-auto max-w-[90%] rounded-2xl rounded-tr-sm bg-[#d9fdd3] px-3 py-2 text-sm shadow-xs">
                    {b}
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">Sem balões: aperte E para escrever.</p>
              )}
            </div>
          )}
          <div className="mt-4 flex gap-2">
            <Button onClick={approve} disabled={pending} className="flex-1">
              <CheckCircle2 className="h-4 w-4" /> Aprovar
            </Button>
            <Button variant="outline" onClick={() => setEditing((v) => !v)}>{editing ? "Pronto" : "Editar"}</Button>
            <Button variant="ghost" onClick={skip}>Pular</Button>
            <Button variant="ghost" onClick={discard} title="Descartar lead" className="text-danger">
              <XCircle className="h-4 w-4" />
            </Button>
          </div>
          {flash ? <p className={`mt-2 text-xs ${flash.ok ? "text-ok" : "text-danger"}`}>{flash.text}</p> : null}
        </Card>
      </div>
    </div>
  );
}

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground">{icon}</span>
      {label ? <span className="truncate">{label}</span> : null}
      {children}
    </div>
  );
}
