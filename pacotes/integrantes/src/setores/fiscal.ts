import { z } from 'zod'
import { definirContrato, type Tx } from '@heild/processos'
import { competenciasDoTexto, datasDoTexto, procedimentoDeEscolha, type Escolha, type Lido, type OpcoesEscolha } from '../escolha.ts'
import { resolverCom } from '../metas.ts'

/**
 * Fiscal. Dois procedimentos de referência do setor:
 *  - FIS-GUIA-CONFERIR: antes de mandar a guia ao cliente, o código confere o valor com a apuração;
 *    o operário só identifica tributo e competência quando a guia não traz o código de receita.
 *    Enviar ao cliente é irreversível: cartão sempre.
 *  - FIS-CAIXA-POSTAL-TRIAR: a mensagem da caixa postal do e-CAC é classificada (intimação, malha,
 *    exclusão do Simples, cobrança, informativo) e o prazo vem só das datas do texto.
 */

const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const Competencia = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)

export const TRIBUTOS = ['DAS', 'IRPJ', 'CSLL', 'PIS', 'COFINS', 'INSS', 'FGTS', 'ISS', 'ICMS'] as const
const PALAVRAS: Record<(typeof TRIBUTOS)[number], RegExp> = {
  DAS: /\bDAS\b|simples nacional/i,
  IRPJ: /\bIRPJ\b|\b2089\b|imposto de renda pessoa jur/i,
  CSLL: /\bCSLL\b|\b2372\b|contribui[çc][ãa]o social sobre o lucro/i,
  PIS: /\bPIS\b|\b8109\b/i,
  COFINS: /\bCOFINS\b|\b2172\b/i,
  INSS: /\bGPS\b|\bINSS\b|previd[êe]nci/i,
  FGTS: /\bFGTS\b/i,
  ISS: /\bISS\b|\bISSQN\b/i,
  ICMS: /\bICMS\b/i,
}
/** Código de receita do DARF → tributo (a regra decide sem modelo). */
const CODIGO_RECEITA: Record<string, (typeof TRIBUTOS)[number]> = { '2089': 'IRPJ', '2372': 'CSLL', '8109': 'PIS', '2172': 'COFINS' }

/**
 * O que o documento da guia diz sem ninguém escolher: o tributo pelo código de receita, a competência e o
 * valor, se ele é o da apuração. É só isto que sai sozinho, e o CRM lê de novo antes de enviar. Sem código
 * de receita, tributo e competência seriam escolha do modelo de IA: nulo, e a mensagem pede o cartão.
 */
export function dadosDaGuia(metadados: unknown): { tributo: string; competencia: string; valor: string } | null {
  const m = (metadados ?? {}) as { codigo_receita?: string; competencia?: string; valor_centavos?: number; apuracao?: Record<string, Record<string, number>> }
  const tributo = m.codigo_receita ? CODIGO_RECEITA[m.codigo_receita] : undefined
  if (!tributo || !Competencia.safeParse(m.competencia).success || typeof m.valor_centavos !== 'number') return null
  if (m.apuracao?.[tributo]?.[m.competencia!] !== m.valor_centavos) return null
  return { tributo, competencia: m.competencia!.split('-').reverse().join('/'), valor: reais(m.valor_centavos) }
}

type MetadadosDaGuia = { codigo_receita?: string; competencia?: string; valor_centavos?: number; apuracao?: Record<string, Record<string, number>> }
const comoEstava = (m: MetadadosDaGuia, visivel: boolean) => ({ codigo_receita: String(m.codigo_receita ?? ''), competencia: String(m.competencia ?? ''), visivel })
export interface GuiaLida {
  valores: { tributo: string; competencia: string; valor: string }
  guia: { codigo_receita: string; competencia: string; visivel: boolean }
}
/** O tributo e a competência que um documento de guia diz, em SQL: pelo código de receita, pela conferência já feita ou pela apuração que bate com o valor. */
const mesmaGuia = (tx: Tx, p: { tributo: string; competencia: string }) => {
  const codigos = Object.entries(CODIGO_RECEITA).filter(([, t]) => t === p.tributo).map(([c]) => c)
  return tx`(case
    when n.metadados->>'codigo_receita' = any(${Object.keys(CODIGO_RECEITA)}) then n.metadados->>'codigo_receita' = any(${codigos}) and n.metadados->>'competencia' = ${p.competencia}
    when n.metadados ? 'guia_conferida' then n.metadados->'guia_conferida'->>'tributo' = ${p.tributo} and n.metadados->'guia_conferida'->>'competencia' = ${p.competencia}
    else n.metadados->'valor_centavos' = n.metadados->'apuracao'->${p.tributo}->${p.competencia} end)`
}
/**
 * Há outra guia, mais nova, do mesmo cliente, tributo e competência? A retificadora pode chegar solta,
 * sem dizer qual substitui. Nulo se não há; senão, a frase para a equipe, com o nome dela e, se o valor é o
 * mesmo, a saída: arquivar a repetida. `competencia` é `aaaa-mm`.
 */
export async function guiaMaisNova(tx: Tx, p: { documento_id: string; cliente_id: string; tributo: string; competencia: string }): Promise<string | null> {
  const [n] = await tx`
    select n.nome_arquivo, n.metadados->'valor_centavos' = d.metadados->'valor_centavos' as igual from documento n join documento d on d.id = ${p.documento_id} and d.escritorio_id = n.escritorio_id
    where n.cliente_id = ${p.cliente_id} and n.tipo = 'guia' and n.arquivado_em is null and n.id <> d.id and n.criado_em > d.criado_em and ${mesmaGuia(tx, p)} order by n.criado_em desc, n.id limit 1`
  if (!n) return null
  return `Há uma guia mais nova de ${p.tributo} em ${p.competencia.split('-').reverse().join('/')}: “${n.nome_arquivo}”${n.igual ? ', do mesmo valor. Se for repetida, basta arquivá-la e seguir com esta; se não for, esta não vale mais.' : '.'}`
}

/**
 * A guia que uma pessoa aprova, lida agora: ainda é deste cliente, é a versão que vale e o valor é o da
 * apuração do tributo e da competência ditos. Senão, a frase que diz por que não. Serve também à guia sem
 * código de receita. `competencia` é `aaaa-mm`.
 */
export async function lerGuia(tx: Tx, p: { documento_id: string; cliente_id: string; tributo: string; competencia: string }): Promise<GuiaLida | string> {
  const [d] = await tx`
    select d.metadados, d.visivel_ao_cliente, cl.arquivado_em is not null as cliente_arquivado, exists (select 1 from documento n where n.versao_de = d.id and n.arquivado_em is null) as trocada
    from documento d join cliente cl on cl.id = d.cliente_id where d.id = ${p.documento_id} and d.cliente_id = ${p.cliente_id} and d.arquivado_em is null and d.tipo = 'guia'`
  if (!d) return 'A guia foi arquivada ou não é mais deste cliente.'
  if (d.cliente_arquivado) return 'O cliente foi arquivado.'
  if (d.trocada) return 'Há uma versão mais nova desta guia.'
  const nova = await guiaMaisNova(tx, p)
  if (nova) return nova
  const m = (d.metadados ?? {}) as MetadadosDaGuia
  if (typeof m.valor_centavos !== 'number' || m.apuracao?.[p.tributo]?.[p.competencia] !== m.valor_centavos) return `O valor da guia não é o da apuração de ${p.tributo} em ${p.competencia.split('-').reverse().join('/')}.`
  return { valores: { tributo: p.tributo, competencia: p.competencia.split('-').reverse().join('/'), valor: reais(m.valor_centavos) }, guia: comoEstava(m, d.visivel_ao_cliente === true) }
}
/** Por que a guia lida agora não é mais a que foi aprovada, ou nulo. Só esconder conta: ficar visível depois não atrapalha. */
export function guiaMudou(antes: GuiaLida, agora: GuiaLida | string): string | null {
  if (typeof agora === 'string') return agora
  if (agora.valores.valor !== antes.valores.valor) return `O valor da guia mudou de ${antes.valores.valor} para ${agora.valores.valor}.`
  if (agora.guia.codigo_receita !== antes.guia.codigo_receita || agora.guia.competencia !== antes.guia.competencia) return 'O código de receita ou a competência da guia mudou.'
  return antes.guia.visivel && !agora.guia.visivel ? 'A guia foi escondida do cliente.' : null
}

export const contratoGuia = definirContrato({
  id: 'fis.guia.identificar',
  versao: 1,
  classe: 'operario',
  // Provisória: o prompt é da frente de IA (pacotes/contratos-ia).
  instrucao:
    'Você lê o texto de uma guia de tributo brasileira e identifica o tributo e a competência (mês de apuração). ' +
    'Escolha só entre as opções dadas. Competência é o mês a que o tributo se refere, não o vencimento. ' +
    'Se não der para saber, use confiança baixa.',
  recebe: z.object({ trecho: z.string().max(2000), tributos: z.array(z.string()).min(1).max(9), competencias: z.array(Competencia).max(6) }).strict(),
  devolve: z.object({ tributo: z.enum(TRIBUTOS), competencia: Competencia, confianca: z.number().min(0).max(1), motivo: z.string().min(3).max(140) }).strict(),
  max_tokens_saida: 120,
  campos_externos: ['trecho'],
})

const opcoesGuia = {
  id: 'FIS-GUIA-CONFERIR',
  versao: 1,
  nome: 'Conferir e enviar a guia ao cliente',
  setor: 'fiscal',
  operacao: 'fiscal.guia.conferir_e_enviar',
  descricao_modelo: 'Confere a guia (tributo, competência e valor contra a apuração) e, com cartão aprovado, envia ao cliente.',
  tipos_documento: ['guia'],
  contrato: contratoGuia,
  campos: ['tributo', 'competencia'],
  chave_metadados: 'guia_conferida',
  ler: (d): Lido => {
    const m = d.metadados as { codigo_receita?: string; competencia?: string; tributo?: string; valor_centavos?: number; apuracao?: Record<string, Record<string, number>> }
    const achados = TRIBUTOS.filter((t) => PALAVRAS[t].test(d.texto))
    const tributos = achados.length ? [...achados] : [...TRIBUTOS]
    const competencias = competenciasDoTexto(d.texto)
    const porCodigo = m.codigo_receita ? CODIGO_RECEITA[m.codigo_receita] : undefined
    const regra =
      porCodigo && m.competencia && Competencia.safeParse(m.competencia).success
        ? { escolha: { tributo: porCodigo, competencia: m.competencia }, motivo: `código de receita ${m.codigo_receita}` }
        : null
    return {
      tipo: d.tipo,
      candidatas: { tributo: tributos, competencia: competencias },
      regra,
      trecho: d.texto,
      contexto: { valor_centavos: typeof m.valor_centavos === 'number' ? m.valor_centavos : null, apuracao: m.apuracao ?? {}, dados: d.liberado ? dadosDaGuia(m) : null, guia: comoEstava(m, d.visivel) },
    }
  },
  recebe: (l) => ({ trecho: l.trecho, tributos: l.candidatas.tributo as string[], competencias: l.candidatas.competencia as string[] }),
  validadores: ['escolha_nas_candidatas', 'confianca_minima:0.9', 'competencia_passada_ou_atual', 'valor_confere_apuracao'],
  aprovacao: {
    ferramenta: 'fiscal.guia.enviar',
    exigida: 'sempre',
    resumo: (e, l) => `Enviar ao cliente a guia de ${e.tributo} da competência ${e.competencia}, de ${reais(Number(l.contexto.valor_centavos ?? 0))} (confere com a apuração).`,
    // Tudo o que o cartão mostra é lido de novo ao aprovar: o cliente, a versão, o valor e a apuração.
    ainda_vale: async (tx, e, l, entrada) => {
      if (!l.contexto.guia) return 'Este cartão é anterior à conferência na hora de aprovar.'
      const antes = { valores: { tributo: String(e.tributo), competencia: String(e.competencia), valor: reais(Number(l.contexto.valor_centavos ?? 0)) }, guia: l.contexto.guia as GuiaLida['guia'] }
      return guiaMudou(antes, await lerGuia(tx, { ...entrada, tributo: String(e.tributo), competencia: String(e.competencia) }))
    },
    refazer: 'confira a guia de novo',
    cartoes: (e, l) => [{ tipo: 'tabela', titulo: 'Guia conferida', colunas: ['Tributo', 'Competência', 'Valor'], linhas: [[String(e.tributo), String(e.competencia), reais(Number(l.contexto.valor_centavos ?? 0))]] }],
  },
  orcamento: { centavos: 8, tokens: 8_000 },
  resolver: resolverCom(),
} satisfies OpcoesEscolha

export const fisGuiaConferir = procedimentoDeEscolha(opcoesGuia)

/** v2 (B3b): revisor de risco (Opus) antes do cartão, porque o ato é irreversível. */
const opcoesGuiaV2 = {
  ...opcoesGuia,
  versao: 2,
  orcamento: { centavos: 30, tokens: 12_000 },
  revisor: { evidencias: (e: Escolha, l: Lido) => [
      { rotulo: 'Valor da guia', valor: reais(Number(l.contexto.valor_centavos ?? 0)) },
      { rotulo: 'Apuração do tributo na competência', valor: reais(Number((l.contexto.apuracao as Record<string, Record<string, number>>)[String(e.tributo)]?.[String(e.competencia)] ?? 0)) },
      { rotulo: 'Opções de tributo no texto', valor: (l.candidatas.tributo as string[]).join(', ') },
      { rotulo: 'Competências no texto', valor: (l.candidatas.competencia as string[]).join(', ') || 'nenhuma' },
    ] },
} satisfies OpcoesEscolha
export const fisGuiaConferirV2 = procedimentoDeEscolha(opcoesGuiaV2)

/**
 * v3: o envio da guia ao cliente segue o modo da categoria `guia_emitida` escolhido pelo escritório
 * (cartão por padrão, envio automático ou desligado), com a mensagem padronizada escrita pelo sistema.
 * No automático, só a guia que o cliente já pode ver e cujo tributo e competência saíram do código de receita.
 */
export const fisGuiaConferirV3 = procedimentoDeEscolha({
  ...opcoesGuiaV2,
  versao: 3,
  aprovacao: {
    ...opcoesGuia.aprovacao,
    exigida: 'por_categoria',
    categoria: 'guia_emitida',
    cartao_se: (_e, l) => !l.contexto.dados,
    registro: async (tx, e, l, entrada, automatico) => {
      if (automatico) return l.contexto.dados ? { fonte: 'guia', valores: l.contexto.dados as Record<string, string> } : null
      const g = await lerGuia(tx, { ...entrada, tributo: String(e.tributo), competencia: String(e.competencia) })
      return typeof g === 'string' ? null : { fonte: 'guia_aprovada', valores: g.valores, guia: g.guia }
    },
    mensagem_ao_cliente: (e, l) => `Sua guia de ${e.tributo} da competência ${String(e.competencia).split('-').reverse().join('/')} está pronta: ${reais(Number(l.contexto.valor_centavos ?? 0))}.`,
  },
})

export const CATEGORIAS_CAIXA_POSTAL = ['intimacao', 'malha', 'exclusao_simples', 'cobranca', 'informativo'] as const

export const contratoCaixaPostal = definirContrato({
  id: 'fis.caixa_postal.classificar',
  versao: 1,
  classe: 'operario',
  instrucao:
    'Você lê uma mensagem da caixa postal da Receita Federal (e-CAC) e a classifica numa das categorias dadas. ' +
    'Se a mensagem dá prazo para o contribuinte agir, escolha a data entre as opções; se não dá, use null. ' +
    'Se não der para saber a categoria, use confiança baixa.',
  recebe: z.object({ trecho: z.string().max(2000), categorias: z.array(z.string()).length(5), prazos: z.array(z.string()).max(6) }).strict(),
  devolve: z
    .object({ categoria: z.enum(CATEGORIAS_CAIXA_POSTAL), prazo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), confianca: z.number().min(0).max(1), motivo: z.string().min(3).max(140) })
    .strict(),
  max_tokens_saida: 120,
  campos_externos: ['trecho'],
})

export const fisCaixaPostal = procedimentoDeEscolha({
  id: 'FIS-CAIXA-POSTAL-TRIAR',
  versao: 1,
  nome: 'Triar mensagem da caixa postal do e-CAC',
  setor: 'fiscal',
  operacao: 'fiscal.caixa_postal.triar',
  descricao_modelo: 'Classifica a mensagem do e-CAC e registra o prazo que ela dá.',
  tipos_documento: ['mensagem_ecac'],
  contrato: contratoCaixaPostal,
  campos: ['categoria', 'prazo'],
  chave_metadados: 'triagem_ecac',
  ler: (d) => ({
    tipo: d.tipo,
    candidatas: { categoria: [...CATEGORIAS_CAIXA_POSTAL], prazo: [...datasDoTexto(d.texto), null] },
    regra: null,
    trecho: d.texto,
    contexto: {},
  }),
  recebe: (l) => ({ trecho: l.trecho, categorias: l.candidatas.categoria as string[], prazos: (l.candidatas.prazo as (string | null)[]).filter((x): x is string => x !== null) }),
  validadores: ['escolha_nas_candidatas', 'confianca_minima:0.9'],
  aprovacao: {
    ferramenta: 'documento.atualizar',
    exigida: 'por_regra',
    resumo: (e) => `Registrar a mensagem como ${String(e.categoria).replace('_', ' ')}${e.prazo ? `, com prazo em ${e.prazo}` : ', sem prazo'}.`,
  },
  orcamento: { centavos: 8, tokens: 8_000 },
  resolver: resolverCom(),
})
