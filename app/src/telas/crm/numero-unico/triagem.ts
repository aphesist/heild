import { rotuloSetor } from '@/dados/crm'
import type { SetorIntegrante } from '@/theme/tipos'

/**
 * Triagem pelo integrante de Atendimento (04, A.5 e A.10), simulada por regra:
 * conversa como uma pessoa, sem menu nem lista, uma pergunta por vez, até ter
 * certeza do assunto; aí repassa com o resumo e avisa o cliente. Não responde
 * dúvida técnica, não informa número, valor nem prazo e não promete nada.
 * Assunto delicado vai a uma pessoa na hora.
 */
export interface Reconhecido {
  setor: SetorIntegrante
  assunto: string
  /** 0 a 1. */
  confianca: number
}

const assuntos: { setor: SetorIntegrante; assunto: string; re: RegExp; peso?: number }[] = [
  { setor: 'dp', assunto: 'férias', re: /f[eé]rias/i },
  { setor: 'dp', assunto: 'admissão', re: /admi(ss[aã]o|tir)|contrat(ei|ar|amos)( \w+)? (um|uma|dois|duas|funcion|algu[eé]m)|registrar (um |uma )?(funcion|empregad)/i },
  { setor: 'dp', assunto: 'folha de pagamento', re: /\bfolha\b|holerite|contracheque|sal[aá]rio|adiantamento|vale[- ]transporte|d[eé]cimo terceiro|13[º°]?/i },
  { setor: 'dp', assunto: 'ponto e afastamento', re: /\bponto\b|atestado|afastamento|licen[cç]a/i },
  { setor: 'dp', assunto: 'FGTS', re: /\bfgts\b|e-?social/i },
  { setor: 'dp', assunto: 'funcionário', re: /funcion[aá]ri|empregad/i, peso: 0.7 },
  { setor: 'fiscal', assunto: 'imposto', re: /\biss\b|\bdas\b|icms|pis|cofins|irpj|csll|simples nacional|imposto/i },
  { setor: 'fiscal', assunto: 'nota fiscal', re: /nota(s)? fisca|nf-?e|nfs-?e|\bxml\b/i },
  { setor: 'contabil', assunto: 'balanço e balancete', re: /balan[cç]o|balancete|\bdre\b/i },
  { setor: 'contabil', assunto: 'documentos do mês', re: /extrato|concilia|documentos? do m[eê]s/i },
  { setor: 'societario', assunto: 'alteração da empresa', re: /contrato social|altera[cç][aã]o contratual|s[oó]cio (novo|saindo|saiu)|(abrir|fechar|encerrar) (a |uma |outra )?(empresa|filial)|junta comercial|alvar[aá]/i },
  { setor: 'gestao_atendimento', assunto: 'honorários', re: /honor[aá]rio|mensalidade|segunda via do boleto|contrato com voc[eê]s/i },
  // Vagos: apontam mais de um setor e pedem outra pergunta.
  { setor: 'fiscal', assunto: 'guia', re: /\bguia/i, peso: 0.45 },
  { setor: 'contabil', assunto: 'documento', re: /documento|comprovante/i, peso: 0.4 },
  { setor: 'gestao_atendimento', assunto: 'boleto', re: /boleto/i, peso: 0.45 },
]

const delicados: { motivo: string; re: RegExp }[] = [
  { motivo: 'reclamação', re: /reclama|p[eé]ssimo|absurdo|decepcion|inaceit[aá]vel|ningu[eé]m (me )?(responde|atende|resolve)|descaso/i },
  { motivo: 'cobrança em atraso', re: /(cobran[cç]a|boleto|mensalidade|honor[aá]rio).{0,40}(atras|vencid|negativ|protest)|(atras|vencid|protest).{0,40}(cobran[cç]a|mensalidade|honor[aá]rio)/i },
  { motivo: 'rescisão', re: /rescis[aã]o|demiti|mandar embora|justa causa/i },
  { motivo: 'autuação', re: /autua|auto de infra|intima[cç]|multa da receita|fiscaliza[cç][aã]o/i },
  { motivo: 'possível cancelamento', re: /cancelar (o )?(contrato|servi[cç]o)|trocar de (contador|contabilidade|escrit[oó]rio)|sair do escrit[oó]rio|outro contador/i },
  { motivo: 'luto', re: /falec|morreu|luto|[oó]bito|enterro/i },
]

/** Assunto que o integrante não conduz: uma pessoa assume na hora. */
export const assuntoDelicado = (texto: string): string | null => delicados.find((d) => d.re.test(texto))?.motivo ?? null

/** Reconhece o setor e o assunto por tudo o que o cliente já escreveu. */
export function reconhecer(textos: string[]): Reconhecido | null {
  const pontos = new Map<SetorIntegrante, { total: number; assunto: string; melhor: number }>()
  const junto = textos.join(' \n ')
  for (const a of assuntos) {
    if (!a.re.test(junto)) continue
    const p = a.peso ?? 1
    const x = pontos.get(a.setor) ?? { total: 0, assunto: a.assunto, melhor: 0 }
    pontos.set(a.setor, { total: x.total + p, assunto: p > x.melhor ? a.assunto : x.assunto, melhor: Math.max(p, x.melhor) })
  }
  const ordem = [...pontos.entries()].sort((a, b) => b[1].total - a[1].total)
  if (!ordem.length) return null
  const [setor, x] = ordem[0]
  const segundo = ordem[1]?.[1].total ?? 0
  const confianca = Math.max(0, Math.min(0.96, x.melhor * 0.92 - (segundo / (x.total + segundo)) * 0.7))
  return { setor, assunto: x.assunto, confianca: Math.round(confianca * 100) / 100 }
}

const setoresCitados = (textos: string[]) => new Set(assuntos.filter((a) => (a.peso ?? 1) === 1 && a.re.test(textos.join(' '))).map((a) => a.setor)).size

/** Certeza para repassar sem perguntar mais. */
export const CERTEZA = 0.65
/** Depois disso, uma pessoa assume: o cliente não fica respondendo pergunta atrás de pergunta. */
export const MAX_PERGUNTAS = 3

export interface CtxTriagem {
  /** Primeiro nome de quem escreve; vazio = não sabemos. */
  nome?: string
  /** Empresa, quando o número é conhecido. */
  empresa?: string
  setores_atendidos: SetorIntegrante[]
  setor_entrada: SetorIntegrante
  /** Quem cuida do cliente no setor (carteira). */
  responsavel: (setor: SetorIntegrante) => string | undefined
}

export type PassoTriagem =
  | { acao: 'perguntar'; texto: string }
  | { acao: 'rotear'; setor: SetorIntegrante; assunto: string; confianca: number; responsavel?: string; texto: string; motivo: string; resumo: string }
  | { acao: 'pessoa'; setor: SetorIntegrante; responsavel?: string; texto: string; motivo: string; resumo: string }

const curto = (t: string, n = 140) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t)

/**
 * O próximo passo da triagem. `falas` são as mensagens do cliente, em ordem;
 * `perguntas`, quantas o integrante já fez. Nunca lista opções.
 */
export function proximoPasso(falas: string[], perguntas: number, ctx: CtxTriagem): PassoTriagem {
  const ultima = falas.at(-1) ?? ''
  const oi = ctx.nome ? `Oi, ${ctx.nome}! ` : 'Oi! '
  const quemE = [ctx.nome ?? 'Pessoa ainda sem nome', ctx.empresa ?? 'empresa não identificada'].join(', ')
  const resumoDe = (assunto: string) => [`Quem: ${quemE}.`, `Assunto: ${assunto}.`, `Nas palavras do cliente: “${curto(falas.filter((f) => f.trim().length > 3).at(-1) ?? ultima)}”`].join('\n')

  const delicado = assuntoDelicado(falas.join(' \n '))
  if (delicado) {
    const setorDoTema = reconhecer(falas)?.setor
    const setor = delicado === 'rescisão' && ctx.setores_atendidos.includes('dp') ? 'dp' : delicado === 'autuação' && ctx.setores_atendidos.includes('fiscal') ? 'fiscal' : setorDoTema && delicado === 'luto' && ctx.setores_atendidos.includes(setorDoTema) ? setorDoTema : ctx.setor_entrada
    const responsavel = ctx.responsavel(setor)
    return { acao: 'pessoa', setor, responsavel, motivo: `assunto delicado (${delicado}): uma pessoa atende`, texto: `${perguntas ? '' : oi}Obrigado por me contar. ${responsavel ? `${responsavel.split(' ')[0]} vai` : 'Uma pessoa da equipe vai'} falar com você por aqui, já com o seu recado.`, resumo: resumoDe(delicado) }
  }

  // Pediu uma pessoa: não insiste.
  if (/\b(atendente|humano|falar com (algu[eé]m|uma pessoa|gente))\b/i.test(ultima)) return { acao: 'pessoa', setor: ctx.setor_entrada, responsavel: ctx.responsavel(ctx.setor_entrada), motivo: 'o cliente pediu uma pessoa', texto: 'Claro! Uma pessoa da equipe já fala com você por aqui.', resumo: resumoDe('pediu para falar com uma pessoa') }

  const r = reconhecer(falas)
  if (r && r.confianca >= CERTEZA && ctx.setores_atendidos.includes(r.setor)) {
    // Número desconhecido: antes de repassar, falta saber quem é (uma pergunta).
    if (!ctx.nome && !ctx.empresa && perguntas === 0) return { acao: 'perguntar', texto: 'Oi! Já entendi o assunto. Com quem eu falo, e de qual empresa?' }
    const responsavel = ctx.responsavel(r.setor)
    const setor = rotuloSetor[r.setor] ?? r.setor
    return {
      acao: 'rotear',
      setor: r.setor,
      assunto: r.assunto,
      confianca: r.confianca,
      responsavel,
      motivo: `falou de ${r.assunto}`,
      texto: `${perguntas ? '' : oi}Vou passar para ${responsavel ? `${responsavel.split(' ')[0]}, do ${setor}, que cuida disso` : `o ${setor}, que cuida disso`}. O seu recado já vai junto, não precisa repetir.`,
      resumo: resumoDe(r.assunto),
    }
  }
  if (perguntas >= MAX_PERGUNTAS) return { acao: 'pessoa', setor: ctx.setor_entrada, responsavel: ctx.responsavel(ctx.setor_entrada), motivo: `não deu para ter certeza do assunto em ${MAX_PERGUNTAS} perguntas`, texto: 'Obrigado pela paciência. Vou chamar uma pessoa da equipe para te ajudar por aqui.', resumo: resumoDe(r ? `talvez ${r.assunto}` : 'ainda não identificado') }

  // Uma pergunta só, do jeito que uma pessoa faria.
  const texto = r?.assunto === 'guia' ? 'Que guia é essa? Me diz o nome que aparece nela.' : r?.assunto === 'boleto' ? 'Entendi. Esse boleto é nosso, da contabilidade, ou veio de outro lugar?' : r?.assunto === 'documento' ? 'Que documento é esse?' : r ? (r.confianca < CERTEZA && setoresCitados(falas) > 1 ? 'São dois assuntos, né? Por qual a gente começa?' : 'Entendi. Me conta um pouco mais do que aconteceu?') : perguntas === 0 ? 'Aqui é do atendimento. Me conta: no que eu posso te ajudar?' : perguntas === 1 ? 'Entendi. Me conta um pouco mais, para eu chamar a pessoa certa?' : 'E isso é para resolver o quê, no dia a dia da empresa?'
  return { acao: 'perguntar', texto: perguntas === 0 ? `${oi}${texto}` : texto }
}

/** O assunto da conversa parece de outro setor? Vira o cartão "Parece ser do X. Transferir?" (A.10). */
export function pareceDeOutroSetor(falas: string[], setorAtual: SetorIntegrante, atendidos: SetorIntegrante[]): Reconhecido | null {
  const r = reconhecer(falas.slice(-3))
  return r && r.setor !== setorAtual && r.confianca >= 0.8 && atendidos.includes(r.setor) ? r : null
}

/* ---------- Quem fala (A.6) ---------- */

export type QuemFala = { tipo: 'pessoa'; nome: string; setor: SetorIntegrante } | { tipo: 'integrante'; nome: string } | { tipo: 'automatica'; escritorio: string }

/** Como o integrante da triagem assina. */
export const NOME_TRIAGEM = 'Integrante de Atendimento'

/** O nome que vai na mensagem: "DP · Ana", "Integrante de Atendimento (IA)" ou o nome do escritório. */
export function nomeDeQuemFala(q: QuemFala): string {
  if (q.tipo === 'pessoa') return `${rotuloSetor[q.setor] ?? q.setor} · ${q.nome.split(' ')[0]}`
  if (q.tipo === 'integrante') return `${q.nome} (IA)`
  return q.escritorio
}

/**
 * No número compartilhado, a mensagem diz quem fala na primeira da sequência e
 * quando muda quem fala; não repete em cada mensagem seguida da mesma pessoa.
 * `ultimo` é quem mandou a última mensagem do escritório nesta conversa.
 */
export function identificar(texto: string, q: QuemFala, ultimo: string | undefined, posicao: 'prefixo' | 'rodape' = 'prefixo'): string {
  const nome = nomeDeQuemFala(q)
  if (ultimo === nome) return texto
  return posicao === 'rodape' ? `${texto}\n\n— ${nome}` : `*${nome}:*\n${texto}`
}
