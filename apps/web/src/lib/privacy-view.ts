import type { Lead, LegalBasis } from "@radar/db";

export const LEGAL_BASIS_LABEL: Record<LegalBasis, string> = {
  legitimate_interest: "Legítimo interesse",
  consent: "Consentimento",
  contract: "Contrato ou negociação em andamento",
};

export interface LeadOrigin {
  field: string;
  source: string;
  url?: string;
}

export type OriginInput = Pick<Lead, "email" | "whatsapp_e164" | "phone_source" | "website_url" | "instagram_handle" | "enrichment_data">;

const PHONE_SOURCE: Record<NonNullable<Lead["phone_source"]>, string> = {
  google_maps: "Google Maps",
  instagram_bio: "bio do Instagram",
  website: "site da empresa",
  cnpj_filtered: "cadastro do CNPJ",
};

const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\//.test(v) ? v : undefined);

/** De onde veio cada dado do lead, a partir do que a captação guardou. */
export function leadOrigins(l: OriginInput): LeadOrigin[] {
  const e = l.enrichment_data as Record<string, unknown>;
  if (e.demo) return [{ field: "Todos os dados", source: "fictícios, criados para a demonstração" }];
  if (e.test_lead) return [{ field: "Todos os dados", source: "digitados no Modo Teste" }];
  const maps = e.google_maps as { googleMapsUri?: unknown } | null | undefined;
  const out: LeadOrigin[] = [];
  if (maps) out.push({ field: "Empresa", source: "Google Maps", url: httpsUrl(maps.googleMapsUri) });
  if (e.cnpj) out.push({ field: "CNPJ e decisor", source: "cadastro público da Receita Federal" });
  if (l.whatsapp_e164) out.push({ field: "WhatsApp", source: l.phone_source ? PHONE_SOURCE[l.phone_source] : "não registrado" });
  if (l.email) out.push({ field: "E-mail", source: e.site ? "site da empresa" : "não registrado", url: e.site ? httpsUrl(l.website_url) : undefined });
  if (l.instagram_handle) out.push({ field: "Instagram", source: "perfil público", url: `https://www.instagram.com/${encodeURIComponent(l.instagram_handle)}/` });
  return out.length ? out : [{ field: "Todos os dados", source: "não registrado" }];
}

const OPT_OUT_SOURCE: Record<string, string> = {
  unsubscribe_link: "pelo link do e-mail",
  inbox: "pela Inbox",
  leads: "pela tela Leads",
};

export const optOutSourceLabel = (s: string | null) => (s && OPT_OUT_SOURCE[s] ? `, ${OPT_OUT_SOURCE[s]}` : "");
