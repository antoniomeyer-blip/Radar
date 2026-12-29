import type { LearningSignalKind, LearningSource } from "@radar/shared";

/**
 * Dados fictícios da demonstração. Empresas, pessoas e perfis são inventados:
 * sites e e-mails usam o domínio reservado ".example" e os canais são simulados.
 */
export type DemoSignal = [kind: LearningSignalKind, source: LearningSource, monthsAgo: number, text: string, theme?: "personal" | "professional"];

export interface DemoGap {
  title: string;
  detail: string;
  evidence_ref: string;
  severity: "high" | "medium";
}

/** [quem, há quantos minutos, texto]. "ia" = rascunho do Copiloto. */
export type DemoMessage = ["radar" | "lead" | "ia", number, string];

export interface DemoLead {
  company: string;
  person: string;
  role: string;
  city: string;
  uf: string;
  campaign: 0 | 1 | 2;
  state: "pending_approval" | "scheduled" | "waiting_event" | "awaiting_permission" | "replied_ai" | "replied_human" | "completed" | "opted_out";
  intent?: "hot" | "positive_permission" | "objection" | "later" | "not_interested" | "opt_out";
  confidence?: number;
  context?: string;
  /** Ausente = ainda sem avaliação. Lista vazia = redes lidas, sem sinal. */
  signals?: DemoSignal[];
  summary?: string;
  gaps?: DemoGap[];
  /** Card já desenhado em public/demo, para não depender do scraper-worker na apresentação. */
  card?: string;
  hook?: string[];
  chat?: DemoMessage[];
}

export const DEMO_CAMPAIGNS = [
  { name: "Clínicas e consultórios · São Paulo", status: "active", trojan: true, term: "clínica odontológica", city: "São Paulo", uf: "SP", found: 84, kept: 41, daysAgo: 12 },
  { name: "Escritórios e consultorias · Campinas", status: "active", trojan: true, term: "escritório de contabilidade", city: "Campinas", uf: "SP", found: 62, kept: 28, daysAgo: 8 },
  { name: "Academias e estúdios · Curitiba", status: "paused", trojan: false, term: "estúdio de pilates", city: "Curitiba", uf: "PR", found: 47, kept: 19, daysAgo: 21 },
] as const;

const H = 60;
const D = 24 * H;

export const DEMO_LEADS: DemoLead[] = [
  // --- Aprovações -----------------------------------------------------------
  {
    company: "Clínica Sorriso Vivo", person: "Marina Tavares", role: "Sócia e dentista", city: "São Paulo", uf: "SP", campaign: 0, state: "pending_approval",
    signals: [
      ["states_intent", "instagram", 1, "Em 2027 quero finalmente fazer um curso de oratória. Quem indica?"],
      ["course_done", "instagram", 4, "Certificado na mão: concluí a formação em inteligência emocional!"],
      ["degree_or_specialization", "linkedin", 14, "MBA em Gestão de Clínicas", "professional"],
    ],
    summary: "Concluiu formação em inteligência emocional e diz que quer fazer oratória em 2027.",
    card: "/demo/sorriso.jpg",
    gaps: [
      { title: "Botão de agendar leva a uma página que não abre", detail: "O botão Agende sua avaliação responde erro 404 no celular e no computador.", evidence_ref: "links.agendar.status=404", severity: "high" },
      { title: "Perfil do Google sem link de agendamento", detail: "A ficha mostra telefone e rota, mas não oferece agendamento direto.", evidence_ref: "google_maps.booking_link=null", severity: "medium" },
    ],
    hook: ["Oi, Marina! Tudo bem?", "Fui marcar uma avaliação pelo site da Sorriso Vivo e o botão de agendar abriu uma página de erro.", "Fiz um print com esse ponto e mais um detalhe. Posso te mandar?"],
  },
  {
    company: "Instituto Pele & Bem-Estar", person: "Renata Figueiredo", role: "Fundadora", city: "São Paulo", uf: "SP", campaign: 0, state: "pending_approval",
    signals: [
      ["enrolled_now", "instagram", 1, "Segunda semana do curso de liderança feminina e já mudou minha rotina."],
      ["event_attended", "instagram", 5, "Três dias de imersão em autoconhecimento. Voltei outra pessoa."],
      ["learning_habit", "linkedin", 3, "Leio um livro de desenvolvimento pessoal por mês."],
    ],
    summary: "Está cursando liderança e participou de uma imersão de autoconhecimento neste ano.",
    card: "/demo/pele.jpg",
    gaps: [{ title: "Site leva 11 segundos para abrir no celular", detail: "A primeira imagem da página inicial tem 6 MB e segura o carregamento.", evidence_ref: "mobile.lcp_ms=11200", severity: "high" }],
    hook: ["Oi, Renata!", "Abri o site do Instituto no celular e ele levou uns 11 segundos para aparecer. Muita gente desiste antes disso.", "Achei o motivo e é simples de resolver. Quer que eu te mostre?"],
  },
  {
    company: "Prisma Contabilidade", person: "Eduardo Nakamura", role: "Sócio-diretor", city: "Campinas", uf: "SP", campaign: 1, state: "pending_approval",
    signals: [
      ["course_done", "linkedin", 9, "Comunicação Assertiva para Líderes, 24 horas"],
      ["growth_goal", "linkedin", 2, "Meu foco agora é aprender a delegar e desenvolver o time."],
    ],
    summary: "Fez curso de comunicação e declara meta de aprender a delegar.",
    card: "/demo/prisma.jpg",
    gaps: [{ title: "Formulário de contato não envia", detail: "O botão Enviar não faz nada: a página chama um endereço que não existe mais.", evidence_ref: "forms.contato.action_status=410", severity: "high" }],
    hook: ["Oi, Eduardo, tudo certo?", "Preenchi o formulário de contato do site da Prisma e ele não envia. Pode ter cliente achando que vocês não responderam.", "Posso te mandar o print do erro?"],
  },
  {
    company: "Odonto Jardim", person: "Paulo Siqueira", role: "Proprietário", city: "Guarulhos", uf: "SP", campaign: 0, state: "pending_approval",
    signals: [["degree_or_specialization", "linkedin", 30, "Especialização em Implantodontia", "professional"]],
    summary: "Tem especialização técnica, sem sinal recente de curso de desenvolvimento pessoal.",
    card: "/demo/odonto.jpg",
    gaps: [{ title: "WhatsApp do site aponta para número antigo", detail: "O link do site usa um telefone diferente do que está na ficha do Google.", evidence_ref: "whatsapp.site!=google_maps.phone", severity: "medium" }],
    hook: ["Oi, Paulo!", "O WhatsApp que está no site da Odonto Jardim é diferente do que aparece no Google. Sabia disso?", "Posso te mostrar onde está cada um?"],
  },
  // --- Inbox ----------------------------------------------------------------
  {
    company: "Studio Movimento Pilates", person: "Camila Rocha", role: "Proprietária", city: "Curitiba", uf: "PR", campaign: 2, state: "replied_human", intent: "hot", confidence: 0.96,
    context: "Quer melhorar a comunicação para vender planos e perguntou preço e datas. Prefere noite.",
    signals: [
      ["states_intent", "instagram", 1, "Meta do ano: perder o medo de falar em público. Bora estudar!"],
      ["mentoring_or_community", "instagram", 3, "Mais um encontro da minha mentoria de mulheres empreendedoras."],
      ["course_done", "linkedin", 8, "Curso de Programação Neurolinguística"],
      ["event_attended", "instagram", 6, "Congresso de bem-estar em Floripa, caderno cheio de ideias."],
    ],
    summary: "Participa de mentoria, já fez curso de PNL e diz que quer falar melhor em público.",
    chat: [
      ["radar", 2 * D + 3 * H, "Oi, Camila! Vi que o Studio Movimento está com 4,9 no Google. Parabéns!"],
      ["radar", 2 * D + 3 * H - 1, "Notei que várias alunas perguntam sobre planos nos comentários e ficam sem resposta. Posso te mostrar?"],
      ["lead", D + 5 * H, "Oi! Pode sim, sou péssima pra responder comentário rs"],
      ["radar", D + 5 * H - 6, "Separei os 7 comentários do último mês. Dá para responder todos com um roteiro curto."],
      ["lead", 48, "Amei! Vocês têm algum treinamento de comunicação? Quanto custa e quando começa?"],
      ["ia", 47, "Temos sim, Camila! São 4 encontros à noite, com turma pequena. Posso te ligar hoje às 18h para explicar valores e datas?"],
    ],
  },
  {
    company: "Vértice Arquitetura", person: "Lucas Andrade", role: "Arquiteto e sócio", city: "Campinas", uf: "SP", campaign: 1, state: "replied_human", intent: "hot", confidence: 0.91,
    context: "Pediu uma conversa amanhã às 10h. Quer treinar a equipe para apresentar projetos.",
    signals: [
      ["states_intent", "linkedin", 2, "Procuro treinamento de apresentação para mim e para o time."],
      ["course_done", "linkedin", 11, "Storytelling para Negócios"],
      ["learning_habit", "instagram", 2, "Podcast de liderança no caminho da obra, todo dia."],
    ],
    summary: "Procura treinamento de apresentação e já fez curso de storytelling.",
    chat: [
      ["radar", 3 * D, "Oi, Lucas! O portfólio da Vértice está lindo, mas as fotos não abrem no celular."],
      ["lead", 2 * D + 20 * H, "Sério? Me manda o print por favor"],
      ["radar", 2 * D + 19 * H, "Aqui está. O problema é o formato das imagens, coisa rápida de ajustar."],
      ["lead", 2 * H, "Resolvido aqui, obrigado! Podemos falar amanhã às 10h? Quero treinar a equipe pra apresentar projeto."],
      ["ia", 2 * H - 1, "Fechado, Lucas! Amanhã às 10h eu te ligo. Quantas pessoas da equipe participariam?"],
    ],
  },
  {
    company: "Clínica Vida Plena", person: "Dra. Helena Prado", role: "Diretora clínica", city: "São Paulo", uf: "SP", campaign: 0, state: "replied_human", intent: "positive_permission", confidence: 0.94,
    context: "Autorizou o envio do diagnóstico.",
    signals: [
      ["course_done", "linkedin", 6, "Gestão do Tempo e Produtividade"],
      ["growth_goal", "instagram", 3, "Aprendendo a cuidar de mim para cuidar melhor dos outros."],
    ],
    summary: "Fez curso de gestão do tempo e fala em cuidar do próprio desenvolvimento.",
    chat: [
      ["radar", D + 2 * H, "Oi, Helena! Tentei marcar consulta pelo site da Vida Plena e a agenda abriu vazia."],
      ["radar", D + 2 * H - 1, "Tenho o print aqui. Posso te enviar?"],
      ["lead", 3 * H, "Pode mandar, por favor. Obrigada por avisar!"],
      ["ia", 3 * H - 1, "Segue o print, Helena. A agenda está ligada a um calendário antigo. Quer que eu te explique como trocar?"],
    ],
  },
  {
    company: "Lumen Advocacia", person: "Rodrigo Bastos", role: "Sócio", city: "Campinas", uf: "SP", campaign: 1, state: "replied_human", intent: "objection", confidence: 0.88,
    context: "Perguntou de onde veio o contato e se é golpe.",
    signals: [["degree_or_specialization", "linkedin", 20, "LL.M. em Direito Empresarial", "professional"], ["event_attended", "linkedin", 10, "Palestrante no Encontro Jurídico Regional", "professional"]],
    summary: "Investe em formação técnica; pouco sinal de desenvolvimento pessoal.",
    chat: [
      ["radar", D + 6 * H, "Oi, Rodrigo! O mapa na página de contato da Lumen aponta para o endereço antigo."],
      ["lead", 5 * H, "Quem é você e como conseguiu meu número?"],
      ["ia", 5 * H - 1, "Pergunta justa, Rodrigo. Seu número está na ficha da Lumen no Google. Se preferir, não escrevo mais. Quer que eu mande só o print do mapa?"],
    ],
  },
  {
    company: "Espaço Zen Massoterapia", person: "Aline Moura", role: "Terapeuta e dona", city: "Curitiba", uf: "PR", campaign: 2, state: "replied_ai", intent: "later", confidence: 0.9,
    context: "Pediu para retomar depois das férias, na segunda quinzena de janeiro.",
    signals: [
      ["enrolled_now", "instagram", 2, "Módulo 3 da formação em terapias integrativas."],
      ["states_intent", "instagram", 4, "Próximo passo: curso de vendas sem parecer vendedora."],
    ],
    summary: "Está em formação e já cita o próximo curso que quer fazer.",
    chat: [
      ["radar", 4 * D, "Oi, Aline! Vi que o Espaço Zen não aparece quando busco massagem no seu bairro."],
      ["lead", 3 * D + 4 * H, "Oi! Estou de férias, me chama depois do dia 15?"],
      ["radar", 3 * D + 4 * H - 5, "Combinado! Boas férias, volto a falar depois do dia 15."],
    ],
  },
  {
    company: "Contábil Horizonte", person: "Sérgio Lemos", role: "Contador", city: "Valinhos", uf: "SP", campaign: 1, state: "completed", intent: "not_interested", confidence: 0.93,
    context: "Já tem fornecedor e não quer conversar agora.",
    signals: [], summary: "Perfis lidos, sem sinal de cursos ou de vontade de fazer.",
    chat: [
      ["radar", 5 * D, "Oi, Sérgio! O certificado de segurança do site da Horizonte venceu na semana passada."],
      ["lead", 4 * D + 6 * H, "Obrigado, já temos quem cuide disso."],
    ],
  },
  {
    company: "Academia Pulso", person: "Diego Farias", role: "Gerente", city: "Curitiba", uf: "PR", campaign: 2, state: "opted_out", intent: "opt_out", confidence: 0.99,
    context: "Pediu para não receber mais mensagens. Avaliação apagada.",
    chat: [
      ["radar", 6 * D, "Oi, Diego! O horário de domingo da Pulso está diferente no site e no Google."],
      ["lead", 5 * D + 3 * H, "Não quero receber mensagem, me tira da lista."],
    ],
  },
  // --- Em cadência ----------------------------------------------------------
  {
    company: "Clínica Passo Firme", person: "Bruno Teles", role: "Fisioterapeuta", city: "Santo André", uf: "SP", campaign: 0, state: "awaiting_permission",
    signals: [["course_done", "instagram", 7, "Finalizei o curso de comunicação não violenta. Recomendo demais!"], ["learning_habit", "instagram", 2, "Domingo é dia de estudar."]],
    summary: "Concluiu curso de comunicação não violenta e mantém rotina de estudo.",
    chat: [["radar", 20 * H, "Oi, Bruno! O botão de WhatsApp do site da Passo Firme abre uma conversa sem número. Posso te mandar o print?"]],
  },
  {
    company: "Mente Leve Psicologia", person: "Patrícia Gomes", role: "Psicóloga", city: "São Paulo", uf: "SP", campaign: 0, state: "awaiting_permission",
    signals: [["states_intent", "linkedin", 3, "Quero me desenvolver como palestrante no próximo ano."], ["degree_or_specialization", "linkedin", 10, "Formação em Terapia Cognitivo-Comportamental", "professional"], ["mentoring_or_community", "instagram", 5, "Grupo de estudos toda quarta."]],
    summary: "Quer se desenvolver como palestrante e participa de grupo de estudos.",
    chat: [["radar", 22 * H, "Oi, Patrícia! Sua página de agendamento pede um cadastro que dá erro no celular. Quer ver onde trava?"]],
  },
  {
    company: "Rota Certa Consultoria", person: "Fernando Dias", role: "Consultor", city: "Campinas", uf: "SP", campaign: 1, state: "waiting_event",
    signals: [["growth_goal", "linkedin", 5, "Buscando evoluir como líder."], ["event_attended", "linkedin", 18, "Fórum de Empreendedores"]],
    summary: "Fala em evoluir como líder; evento mais antigo.",
    chat: [["radar", 2 * D, "Oi, Fernando! O link do LinkedIn no rodapé da Rota Certa leva a um perfil que não existe mais."]],
  },
  {
    company: "Ótica Bela Vista", person: "Juliana Matos", role: "Gerente", city: "Jundiaí", uf: "SP", campaign: 1, state: "waiting_event",
    signals: [], summary: "Perfis lidos, sem sinal de cursos ou de vontade de fazer.",
    chat: [["radar", 2 * D + 5 * H, "Oi, Juliana! A promoção em destaque no site da Bela Vista venceu em outubro."]],
  },
  {
    company: "Estúdio Raiz Yoga", person: "Tatiane Lopes", role: "Professora", city: "Curitiba", uf: "PR", campaign: 2, state: "waiting_event",
    signals: [["enrolled_now", "instagram", 1, "Começou hoje minha formação em meditação guiada!"], ["course_done", "instagram", 10, "200 horas de formação concluídas."], ["event_attended", "instagram", 4, "Retiro de silêncio, quarta edição."]],
    summary: "Emenda uma formação na outra: concluiu 200 horas e começou meditação guiada.",
    chat: [["radar", 3 * D + 2 * H, "Oi, Tatiane! A grade de aulas do Raiz no site ainda é a do semestre passado."]],
  },
  // --- Só captados ----------------------------------------------------------
  {
    company: "Dermacare Estética", person: "Vanessa Pires", role: "Sócia", city: "Osasco", uf: "SP", campaign: 0, state: "completed", context: "Descartado na aprovação",
    signals: [["course_done", "linkedin", 40, "Atendimento ao Cliente", "professional"]], summary: "Um curso técnico antigo, sem sinal recente.",
  },
  {
    company: "Núcleo Fiscal Assessoria", person: "Marcos Vilela", role: "Sócio", city: "Campinas", uf: "SP", campaign: 1, state: "completed", context: "Descartado na aprovação",
  },
];
