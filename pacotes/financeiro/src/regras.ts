import { createHash } from 'node:crypto'
import { cnpjValido, normalizarCnpj, type Alcada } from '@heild/dominio'
import { arredondar, dataCurta, deReais, dia, diasEntre, emReais, paraReais, percentual, proximoDiaUtil, ratear, somar, somarMeses, type Centavos } from './dinheiro.ts'

/**
 * Regras puras do Financeiro (subplano 09): sem banco, sem relógio, em centavos. As operações do
 * executor e o worker usam as mesmas; é aqui que uma regra muda.
 */

export const SETOR = 'financeiro_escritorio'

/* ---------- Fatura ---------- */

export interface Linha {
  id: string
  tipo: 'item' | 'avulso' | 'reembolso' | 'decimo' | 'desconto' | 'juros' | 'multa' | 'acordo'
  descricao: string
  /** Em reais, como a coluna `linhas` da S07 guarda. */
  valor: number
  codigo?: string
  servico?: string
  ref_id?: string | null
  nota_id?: string | null
}

export const SERVICOS = ['contabil', 'fiscal', 'dp', 'societario', 'consultoria', 'atendimento', 'bpo_financeiro', 'emissao_nfse'] as const
export type Servico = (typeof SERVICOS)[number]
const setorDoServico: Record<Servico, string> = { contabil: 'contabil', fiscal: 'fiscal', dp: 'dp', societario: 'societario', consultoria: 'consultor', atendimento: 'gestao_atendimento', bpo_financeiro: 'bpo_financeiro', emissao_nfse: 'notas' }
export const setorDe = (s: string) => setorDoServico[s as Servico] ?? 'contabil'
export const grupoDe = (s: string | undefined): 'contabil' | 'bpo' => (s === 'bpo_financeiro' || s === 'emissao_nfse' ? 'bpo' : 'contabil')
/** Código da LC 116 e ISS de cada grupo de nota (os mesmos da tela). */
export const NOTA = { contabil: { servico: 'Honorário contábil', codigo: '17.19', iss: '2%' }, bpo: { servico: 'Mensalidade do BPO financeiro', codigo: '17.02', iss: '5%' } }

export interface ItemVigente {
  id: string
  servico: string
  descricao: string
  valor: number
  vigente_de: string
  vigente_ate?: string | null
}
export const valeNa = (i: Pick<ItemVigente, 'vigente_de' | 'vigente_ate'>, comp: string) => i.vigente_de <= comp && (!i.vigente_ate || i.vigente_ate > comp)

/** Como o 13º conta no ano em que o cliente entrou. */
export interface Entrada {
  /** O começo do primeiro contrato do cliente: renovar com número novo não é entrar de novo. */
  vigente_de: string
  regra: string | null
}
/**
 * Quanto do 13º entra na competência, conforme a política do contrato. O padrão é o de sempre, inteiro.
 * Com `proporcional` no contrato, no ano em que o cliente entrou são os avos dos meses que ele teve (o mês
 * do começo conta inteiro, porque o contrato começa por mês).
 */
export function decimoNaCompetencia(itens: ItemVigente[], politica: string, comp: string, entrada?: Entrada): Centavos {
  const base = somar(itens.filter((i) => grupoDe(i.servico) === 'contabil').map((i) => deReais(i.valor)))
  const mes = comp.slice(5, 7)
  const primeiro = entrada?.regra === 'proporcional' && entrada.vigente_de.slice(0, 4) === comp.slice(0, 4) ? Number(entrada.vigente_de.slice(5, 7)) : 1
  if (primeiro > 1) {
    const meses = 13 - primeiro
    const total = arredondar((base * meses) / 12)
    if (politica === 'dezembro' || (politica === 'duas_parcelas' && primeiro === 12)) return mes === '12' ? total : 0
    if (politica === 'duas_parcelas') return mes === '11' ? Math.floor(total / 2) : mes === '12' ? total - Math.floor(total / 2) : 0
    // Diluído nos meses que sobraram: os centavos que faltam vão na última parcela.
    const parcela = Math.floor(total / meses)
    return politica === 'diluido' ? (mes === '12' ? total - parcela * (meses - 1) : parcela) : 0
  }
  if (politica === 'dezembro') return mes === '12' ? base : 0
  // Um doze avos por mês; a sobra dos centavos fica nos primeiros meses do ano, e o ano fecha na base.
  if (politica === 'diluido') return ratear(base, 12)[Number(mes) - 1]!
  if (politica === 'duas_parcelas') return mes === '11' ? Math.floor(base / 2) : mes === '12' ? base - Math.floor(base / 2) : 0
  return 0
}

/** Quanto o contrato cobra por mês num ano cheio, com um doze avos do 13º: é o que se compara quando ele é refeito. */
export const mensalComDecimo = (itens: ItemVigente[], politica: string): Centavos =>
  somar(itens.map((i) => deReais(i.valor))) + arredondar(somar(Array.from({ length: 12 }, (_, m) => decimoNaCompetencia(itens, politica, `2026-${String(m + 1).padStart(2, '0')}`))) / 12)

/** Uma linha por serviço do contrato (a receita vai para o setor do item), mais 13º, avulsos e reembolsos. */
export function montarFatura(o: {
  competencia: string
  itens: ItemVigente[]
  politica_13o: string
  entrada?: Entrada
  avulsos: { id: string; descricao: string; valor: number }[]
  despesas: { id: string; descricao: string; valor: number }[]
}): { linhas: Linha[]; total: Centavos } {
  const linhas: Linha[] = o.itens
    .filter((i) => valeNa(i, o.competencia))
    .map((i) => ({ id: i.id, tipo: 'item', descricao: i.descricao, valor: i.valor, codigo: NOTA[grupoDe(i.servico)].codigo, servico: i.servico, ref_id: i.id }))
  const decimo = decimoNaCompetencia(o.itens.filter((i) => valeNa(i, o.competencia)), o.politica_13o, o.competencia, o.entrada)
  if (decimo > 0) linhas.push({ id: `13-${o.competencia}`, tipo: 'decimo', descricao: '13º honorário', valor: decimo / 100, codigo: NOTA.contabil.codigo, servico: 'contabil' })
  for (const a of o.avulsos) linhas.push({ id: a.id, tipo: 'avulso', descricao: a.descricao, valor: a.valor, codigo: NOTA.contabil.codigo, servico: 'contabil', ref_id: a.id })
  for (const d of o.despesas) linhas.push({ id: d.id, tipo: 'reembolso', descricao: d.descricao, valor: d.valor, ref_id: d.id })
  return { linhas, total: totalDasLinhas(linhas) }
}
export const totalDasLinhas = (ls: Pick<Linha, 'valor'>[]): Centavos => somar(ls.map((l) => deReais(l.valor)))
/** Tudo o que a fatura tem, com a origem de cada linha: é o que o lote congela na aprovação. */
export const hashDasLinhas = (ls: Linha[]) => createHash('sha256').update(JSON.stringify(ls.map((l) => [l.tipo, l.descricao, deReais(l.valor), l.ref_id ?? null]).sort())).digest('hex')

const chaveDeHonorario = (l: Linha) => `${normalizar(l.descricao)}|${deReais(l.valor)}`
/** A mesma cobrança, venha de onde vier: o honorário digitado à mão não tem o id do item do contrato. */
export const mesmasLinhas = (a: Linha[], b: Linha[]) => {
  const chave = (ls: Linha[]) => JSON.stringify(ls.map((l) => (l.tipo === 'item' ? ['item', chaveDeHonorario(l)] : [l.tipo, normalizar(l.descricao), deReais(l.valor), l.ref_id ?? null])).sort())
  return chave(a) === chave(b)
}
/** Serviço avulso com registro próprio não é honorário; o digitado à mão pode ser. */
const honorarios = (ls: Linha[]) => ls.filter((l) => l.tipo === 'item' || (l.tipo === 'avulso' && !l.ref_id))
/** A cobrança feita à mão pode ser o honorário do mês? Na dúvida, avisa: quem aprova o lote decide. */
export function honorarioParecido(doMes: Linha[], aMao: Linha[]): boolean {
  const valores = new Set(honorarios(doMes).map((l) => deReais(l.valor)))
  return !!repeteHonorario(doMes, aMao) || honorarios(aMao).some((l) => l.tipo === 'item' || valores.has(deReais(l.valor)))
}
/** O honorário de uma já está na outra? `linha`: a mesma descrição e o mesmo valor. `valor`: só o total dos honorários. */
export function repeteHonorario(a: Linha[], b: Linha[]): 'linha' | 'valor' | null {
  const [x, y] = [honorarios(a), honorarios(b)]
  if (!x.length || !y.length) return null
  const jaTem = new Set(y.map(chaveDeHonorario))
  return x.some((l) => jaTem.has(chaveDeHonorario(l))) ? 'linha' : totalDasLinhas(x) === totalDasLinhas(y) ? 'valor' : null
}

/** Uma NFS-e por código de serviço; reembolso, juros, multa e saldo de acordo (já faturado na cobrança de origem) ficam fora da nota. Desconto abate do grupo dele. */
export function gruposDeNota(linhas: Linha[]) {
  const porCodigo = new Map<string, Linha[]>()
  for (const l of linhas) {
    if (['reembolso', 'juros', 'multa', 'acordo'].includes(l.tipo)) continue
    const codigo = l.codigo ?? NOTA.contabil.codigo
    porCodigo.set(codigo, [...(porCodigo.get(codigo) ?? []), l])
  }
  return [...porCodigo].map(([codigo, ls]) => ({ ...(codigo === NOTA.bpo.codigo ? NOTA.bpo : NOTA.contabil), codigo, valor: totalDasLinhas(ls), linhas: ls.map((l) => l.id) })).filter((g) => g.valor > 0)
}

/* ---------- Encargos e baixa ---------- */

export interface PoliticaEncargos {
  juros_mes: number
  multa: number
}
/**
 * Multa uma vez e juros pro rata por dia (mês de 30), sobre o que falta. Vencimento em dia sem banco
 * vai para o primeiro dia útil: pago até lá, é em dia. Depois disso, os dias contam do vencimento.
 */
export function encargos(falta: Centavos, vencimento: string, pagarEm: string, p: PoliticaEncargos) {
  const dias = pagarEm <= proximoDiaUtil(vencimento) ? 0 : diasEntre(vencimento, pagarEm)
  if (!dias || falta <= 0) return { dias: 0, multa: 0, juros: 0, total: 0 }
  const multa = percentual(falta, p.multa)
  const juros = percentual(falta, (p.juros_mes * dias) / 30)
  return { dias, multa, juros, total: multa + juros }
}

export interface ParcelaBaixa {
  id: string | null
  numero: number
  vencimento: string
  valor: Centavos
  pago: Centavos
  situacao: string
}
export interface PlanoBaixa {
  situacao: 'paga' | 'paga_parcial' | 'em_acordo' | 'emitida'
  /** Quanto abateu do principal, por parcela. */
  alocacao: { parcela_id: string | null; centavos: Centavos }[]
  principal: Centavos
  encargos: Centavos
  excedente: Centavos
  /** Multa e juros devidos até o dia do pagamento que ele não cobriu. A parcela fica quitada; cobrar é decisão de uma pessoa. */
  encargos_faltando: Centavos
  parcelas: { id: string | null; pago: Centavos; situacao: 'aberta' | 'paga' }[]
  pago_total: Centavos
}
const quitada = (p: ParcelaBaixa) => p.situacao === 'paga' || p.pago >= p.valor
/** Em aberto no contas a receber. Com sucessora (substituída ou renegociada em acordo), quem se cobra é a outra. */
export const aceitaPagamento = (c: { situacao: string; sucessora_id?: string | null }) => !c.sucessora_id && (c.situacao === 'emitida' || c.situacao === 'paga_parcial' || c.situacao === 'em_acordo')

/** Em parcelas de acordo. O que sobrou de um acordo quebrado é dívida comum, e volta para a régua. */
export const ehAcordo = (c: { situacao: string; extras?: { acordo?: { quebrado?: boolean } } | null }) => c.situacao === 'em_acordo' || (!!c.extras?.acordo && !c.extras.acordo.quebrado)

/**
 * Aloca um pagamento: primeiro o principal, depois juros e multa, e o que sobrar é excedente (fica à
 * vista, nunca some). Pagou menos: paga em parte. Null quando não há parcela aberta (pagamento
 * duplicado ou de cobrança que já saiu do contas a receber): vira recebimento sem cobrança.
 */
export function planejarBaixa(o: { parcelas: ParcelaBaixa[]; parcela_id?: string | null; acordo: boolean; valor: Centavos; pago_em: string; politica: PoliticaEncargos; /** Multa e juros que a via paga já trazia no valor. */ encargos_da_via?: Centavos }): PlanoBaixa | null {
  const vivas = o.parcelas.filter((p) => p.situacao !== 'cancelada').sort((a, b) => a.numero - b.numero)
  const alvos = vivas.filter((p) => !quitada(p) && (!o.parcela_id || p.id === o.parcela_id))
  if (!alvos.length || o.valor <= 0) return null
  let resto = o.valor
  let cobrados = 0
  let faltando = 0
  const alocacao: PlanoBaixa['alocacao'] = []
  const pagos = new Map(vivas.map((p) => [p.id, p.situacao === 'paga' ? Math.max(p.pago, p.valor) : p.pago]))
  for (const p of alvos) {
    if (resto <= 0) break
    const falta = p.valor - p.pago
    const usa = Math.min(resto, falta)
    resto -= usa
    pagos.set(p.id, p.pago + usa)
    alocacao.push({ parcela_id: p.id, centavos: usa })
    if (usa === falta) {
      const devidos = Math.max(encargos(falta, p.vencimento, o.pago_em, o.politica).total, o.encargos_da_via ?? 0)
      const e = Math.min(resto, devidos)
      faltando += devidos - e
      cobrados += e
      resto -= e
    }
  }
  const parcelas = vivas.map((p) => ({ id: p.id, pago: pagos.get(p.id)!, situacao: pagos.get(p.id)! >= p.valor ? ('paga' as const) : ('aberta' as const) }))
  const tudo = parcelas.every((p) => p.situacao === 'paga')
  return { situacao: tudo ? 'paga' : o.acordo ? 'em_acordo' : 'paga_parcial', alocacao, principal: somar(alocacao.map((a) => a.centavos)), encargos: cobrados, encargos_faltando: faltando, excedente: resto, parcelas, pago_total: somar(parcelas.map((p) => p.pago)) }
}

const situacaoDasParcelas = (ps: { situacao: string }[], pago: Centavos, acordo: boolean) => (ps.every((p) => p.situacao === 'paga') ? ('paga' as const) : acordo ? ('em_acordo' as const) : pago > 0 ? ('paga_parcial' as const) : ('emitida' as const))

/** Desfaz a alocação de um recebimento estornado. */
export function planejarEstorno(o: { parcelas: ParcelaBaixa[]; alocacao: { parcela_id: string | null; centavos: Centavos }[]; acordo: boolean }) {
  const vivas = o.parcelas.filter((p) => p.situacao !== 'cancelada')
  const parcelas = vivas.map((p) => {
    const antes = p.situacao === 'paga' ? Math.max(p.pago, p.valor) : p.pago
    const pago = Math.max(0, antes - somar(o.alocacao.filter((a) => a.parcela_id === p.id).map((a) => a.centavos)))
    return { id: p.id, pago, situacao: pago >= p.valor ? ('paga' as const) : ('aberta' as const) }
  })
  const pago_total = somar(parcelas.map((p) => p.pago))
  return { parcelas, pago_total, situacao: situacaoDasParcelas(parcelas, pago_total, o.acordo) }
}

const juntarParcelas = (ps: ParcelaBaixa[], novas: { id: string | null; pago: Centavos; situacao: string }[]): ParcelaBaixa[] => ps.map((p) => ({ ...p, ...novas.find((x) => x.id === p.id) }))

/** O que uma pessoa ou o provedor já pagou desta cobrança e ainda não foi usado nela. */
export interface OutroPagamento {
  id: string
  livre: Centavos
  pago_em: string
}
/**
 * Estorno de um pagamento quando há outros da mesma cobrança: o que sobrava dos outros cobre a parcela
 * que reabriria. Só fica em aberto o que nenhum pagamento de pé cobre.
 */
export function estornarComOutros(o: { parcelas: ParcelaBaixa[]; alocacao: { parcela_id: string | null; centavos: Centavos }[]; acordo: boolean; outros: OutroPagamento[]; politica: PoliticaEncargos }) {
  const e = planejarEstorno(o)
  const mexidas = new Set(o.alocacao.map((a) => a.parcela_id))
  const reabertas = e.parcelas.filter((p) => mexidas.has(p.id) && p.situacao === 'aberta').map((p) => p.id)
  let parcelas = juntarParcelas(o.parcelas, e.parcelas)
  const usados: { id: string; alocacao: PlanoBaixa['alocacao']; encargos: Centavos; excedente: Centavos }[] = []
  for (const x of o.outros) {
    const u = { id: x.id, alocacao: [] as PlanoBaixa['alocacao'], encargos: 0, excedente: x.livre }
    for (const id of reabertas) {
      const p = planejarBaixa({ parcelas, parcela_id: id, acordo: o.acordo, valor: u.excedente, pago_em: x.pago_em, politica: o.politica })
      if (!p) continue
      parcelas = juntarParcelas(parcelas, p.parcelas)
      u.alocacao.push(...p.alocacao)
      u.encargos += p.encargos
      u.excedente = p.excedente
    }
    if (u.alocacao.length) usados.push(u)
  }
  const vivas = parcelas.filter((p) => p.situacao !== 'cancelada')
  const pago_total = somar(vivas.map((p) => p.pago))
  return { parcelas: vivas.map((p) => ({ id: p.id, pago: p.pago, situacao: p.situacao })), pago_total, situacao: situacaoDasParcelas(vivas, pago_total, o.acordo), usados }
}

/** Os pagamentos desta cobrança que têm dinheiro sobrando: o excedente de um, ou o segundo pagamento que virou crédito do cliente. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const outrosPagamentos = (rs: readonly any[], cobranca_id: string, exceto: string): OutroPagamento[] =>
  rs
    .filter((r) => r.id !== exceto && r.parte_de !== exceto && !r.arquivado_em && !r.talvez_igual_a && (r.situacao === 'confirmado' ? r.cobranca_id === cobranca_id : r.situacao === 'nao_localizado' && !!r.cliente_id && r.sugestao_cobranca_id === cobranca_id))
    .map((r) => ({ id: r.id as string, livre: deReais(r.situacao === 'confirmado' ? r.excedente : r.valor) - retidoDe(r), pago_em: dia(r.pago_em) }))
    .filter((r) => r.livre > 0)
/** Situações em que a baixa de uma cobrança ainda se refaz: fora delas (perda, cancelada, com outra no lugar) o que foi pago fica como está. */
export const refazBaixa = (c: { situacao: string; sucessora_id?: string | null }) => !c.sucessora_id && ['emitida', 'paga_parcial', 'paga', 'em_acordo'].includes(c.situacao)
/** O recebimento que cobriu a parcela de outro estornado. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const recebimentoUsado = (r: any, cobranca_id: string, u: { alocacao: PlanoBaixa['alocacao']; encargos: Centavos; excedente: Centavos }) => ({
  situacao: 'confirmado', cobranca_id, sugestao_cobranca_id: null, excedente: paraReais(u.excedente), parcela_id: r.parcela_id ?? u.alocacao[0]?.parcela_id ?? null,
  extras: { ...(r.extras ?? {}), alocacao: [...((r.situacao === 'confirmado' && r.extras?.alocacao) || []), ...u.alocacao], encargos_centavos: Number(r.extras?.encargos_centavos ?? 0) + u.encargos },
})

/* ---------- Baixa manual e aviso do provedor ---------- */

/** O que uma pessoa respondeu sobre um aviso, guardado no recebimento que ficou: é por aqui que a resposta se troca. */
export interface Resposta {
  resposta: 'mesmo' | 'outro'
  /** "Mesmo": o registro do aviso, arquivado, e como a baixa era antes de se juntar a ele. */
  aviso?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  antes?: Record<string, any>
  /** "Outro": a última baixa de que se perguntou, e a cobrança do aviso. */
  baixa?: string
  sugestao?: string
}
const DA_BAIXA = ['valor', 'tarifa', 'excedente', 'entrou_por', 'situacao', 'valor_estornado', 'credito_retido', 'lancamento_id', 'parcela_id', 'cobranca_id', 'sugestao_cobranca_id'] as const
/** A baixa antes de se juntar ao aviso. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const guardarBaixa = (agora: any, aviso: string, partes: readonly { id: string }[]): { respondido: Resposta } => {
  // Se ela ainda tem o que outra marca somou (não deu para voltar), a de antes é a que a pessoa escreveu, e não a inflada. O que o banco provou depois vale como está.
  const antes = (agora.extras?.respondido as Resposta | undefined)?.antes
  const mesmoBanco = !!antes && (antes.lancamento_id ?? null) === (agora.lancamento_id ?? null)
  // Devolvida depois, com o que a marca somou: o que saiu é o que saiu, e o que entrou continua sendo o que a pessoa escreveu.
  const saiu = deReais(agora.valor_estornado ?? agora.valor)
  const devolvida = mesmoBanco && agora.situacao === 'estornado' && antes.situacao !== 'estornado' ? { ...agora, valor: antes.valor, tarifa: antes.tarifa, entrou_por: antes.entrou_por, valor_estornado: saiu === deReais(antes.valor) ? null : paraReais(saiu) } : null
  const m = devolvida ?? (mesmoBanco && antes.situacao === agora.situacao ? comoEra(agora) : agora)
  // As partes que ela já tinha: o que não está aqui nasceu desta resposta, e sai com ela. O que a resposta anterior criou, e continua aqui, não é de antes.
  const tinha = m === agora ? partes.map((p) => p.id) : (antes!.partes as string[])
  return { respondido: { resposta: 'mesmo', aviso, antes: { ...Object.fromEntries(DA_BAIXA.map((k) => [k, m[k] ?? null])), alocacao: m.extras?.alocacao ?? null, encargos_centavos: m.extras?.encargos_centavos ?? null, partes: tinha } } }
}
/** As partes que nasceram da resposta guardada em `m`, livres ou não: é o que sai quando ela se desfaz. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const partesDaResposta = <T extends { id?: any }>(m: any, partes: readonly T[]): T[] => partes.filter((p) => !((m.extras?.respondido as Resposta | undefined)?.antes?.partes as string[] | undefined)?.includes(p.id))
/** Tudo o que a marca em dinheiro deixou nesta baixa e que sai com ela. `respondido` responde por um aviso: quando o aviso é outro, ou nenhum, não vale mais. */
export const SEM_RESPOSTA = { respondido: undefined, em_dinheiro: undefined }
/** Como ela era: o que se guardou, por cima do que está. Sem resposta guardada, é ela mesma. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const comoEra = <T extends Record<string, any>>(m: T): T => {
  const { respondido, ...extras } = (m.extras ?? {}) as { respondido?: Resposta }
  if (!respondido?.antes) return m
  const { alocacao, encargos_centavos, partes: _, ...antes } = respondido.antes
  return { ...m, ...antes, extras: { ...extras, em_dinheiro: undefined, pago_no_provedor: undefined, valor_da_baixa_centavos: undefined, alocacao: alocacao ?? undefined, encargos_centavos: encargos_centavos ?? undefined } }
}

/**
 * A marca em dinheiro e o desfazer dela chegam em qualquer ordem. `contrarios`: a hora, no provedor, dos avisos do outro
 * tipo que já chegaram para o mesmo pagamento. `velho`: um contrário é de depois, e vale ele; `incerta`: falta a hora, ou é a mesma.
 */
export function ordemDaMarca(quando: string | null | undefined, contrarios: (string | null | undefined)[]): 'vale' | 'velho' | 'incerta' {
  const hora = (x: string | null | undefined) => /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/.exec(x ?? '')?.[0].replace('T', ' ')
  const esta = hora(quando)
  const outras = contrarios.map(hora)
  if (esta && outras.some((x) => x && x > esta)) return 'velho'
  return outras.some((x) => !x || !esta || x === esta) ? 'incerta' : 'vale'
}

/** Por onde o dinheiro da baixa manual entrou: pelo boleto ou Pix do provedor, ou por fora dele (TED, Pix na conta, dinheiro, cheque). */
export type EntrouPor = 'provedor' | 'fora'
export interface BaixaManual {
  id: string
  cobranca_id: string
  /** As parcelas que ela pagou; `null` na cobrança antiga, sem parcela gravada. */
  parcelas: (string | null)[]
  entrou_por: EntrouPor | null
  conciliada: boolean
  valor: Centavos
  pago_em: string
  /** O escritório já a devolveu ao cliente, e o aviso do provedor não tinha chegado. */
  devolvida?: boolean
}
/** Dois registros do mesmo valor até estes dias um do outro pedem confirmação. Nunca decidem sozinhos. */
export const DIAS_PARECIDOS = 10
/** O que sobrou do pagamento já tinha virado crédito, e o que sobra mudou: as partes ainda livres se ajustam; as usadas ficam, e a diferença é avisada. */
export function ajustarPartes(sobra: Centavos, partes: { id: string; valor: Centavos; livre: boolean }[]): { excedente: Centavos; mudar: { id: string; valor: Centavos }[]; falta: Centavos } {
  let passa = somar(partes.map((p) => p.valor)) - sobra
  if (passa <= 0) return { excedente: -passa, mudar: [], falta: 0 }
  const mudar: { id: string; valor: Centavos }[] = []
  for (const p of partes) {
    if (!p.livre || passa <= 0) continue
    const tira = Math.min(passa, p.valor)
    passa -= tira
    mudar.push({ id: p.id, valor: p.valor - tira })
  }
  return { excedente: 0, mudar, falta: passa }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const creditoDe = (r: any): Centavos => (r.situacao === 'confirmado' ? deReais(r.excedente ?? 0) : r.situacao === 'nao_localizado' && r.cliente_id ? deReais(r.valor) : 0)
/** Do crédito deste recebimento, o que só existia pela marca em dinheiro desfeita e espera a gestão. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const retidoDe = (r: any): Centavos => Math.min(deReais(r.credito_retido ?? 0), creditoDe(r))
/**
 * Quanto de `total` fica retido em cada recebimento: na sobra dele e, depois, nos créditos separados dela. É sempre a conta
 * inteira, e nunca uma soma sobre o que já estava retido.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function repartirRetido(total: Centavos, rs: readonly any[]): { retido: { id: string; centavos: Centavos }[]; resta: Centavos } {
  let resta = Math.max(0, total)
  const retido = rs.map((r) => {
    const centavos = Math.min(resta, creditoDe({ ...r, cliente_id: r.cliente_id ?? '-' }))
    resta -= centavos
    return { id: r.id as string, centavos }
  })
  return { retido, resta }
}
/** O crédito que o cliente tem: o que sobrou de um pagamento e o que entrou sem ter o que pagar. O que espera resposta e o que está retido não contam. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const creditoLivre = (rs: readonly any[]): Centavos => somar(rs.filter((r) => !r.arquivado_em && !r.talvez_igual_a).map((r) => creditoDe(r) - retidoDe(r)))

/** Uma pausa da régua. `marca` é do cliente inteiro; as outras, da cobrança. */
export interface Pausa {
  id: string
  cliente_id: string
  cobranca_id: string
  dono: 'marca' | 'informado' | 'contestada' | 'pessoa'
  motivo: string
  ref?: string | null
  ate: unknown
  encerrada_em?: unknown
  /** Na `contestada`: o que o cliente escreveu, e a resposta do escritório. */
  extras?: { contestacao?: Contestacao; veio_de?: string; /** Os recebimentos que pagavam a cobrança quando ela foi aceita. */ pagos?: string[] } | null
}
export interface Contestacao {
  em: string
  motivo: string
  resposta?: { em: string; decisao: 'aceita' | 'recusada'; texto: string }
  /** Aceita depois de paga ou em acordo: o que uma pessoa registrou que foi feito com o valor. Sem isto, é pendência da gestão. */
  valor?: { em: string; desfecho: (typeof DESFECHOS)[number]; texto: string; /** Gravado pelo sistema ao tirar a cobrança: o provedor já tinha devolvido tudo. */ automatico?: boolean }
}
export const DESFECHOS = ['devolvido', 'abatido_na_proxima', 'nada_a_devolver'] as const
/**
 * O que a contestação de pé espera da gestão, e desde quando. Recusada, ela já foi encerrada. Aceita em cobrança paga ou em acordo,
 * continua segurando a régua: se o dinheiro volta, a cobrança reabre, e ninguém pode cobrar quem tinha razão até ela sair.
 */
export const esperaDaGestao = (k: Contestacao | null | undefined, c: { situacao: string; extras?: unknown }): { de: 'resposta' | 'desfecho' | 'cancelamento'; desde: string } | null => {
  if (!k) return null
  if (!k.resposta) return { de: 'resposta', desde: k.em }
  if ((c.situacao === 'emitida' || c.situacao === 'paga_parcial') && !ehAcordo(c as never)) return { de: 'cancelamento', desde: k.valor?.em ?? k.resposta.em }
  return k.valor ? null : { de: 'desfecho', desde: k.resposta.em }
}
/** Sem resposta, a gestão é lembrada aos 3, 7 e 15 dias, e depois a cada 15. */
export const etapaDoLembrete = (dias: number) => (dias >= 15 ? Math.floor(dias / 15) * 15 : dias >= 7 ? 7 : dias >= 3 ? 3 : 0)
/** A contestação desta cobrança: a que espera resposta ou, sem ela, a última respondida. Só a resposta da gestão a encerra: pagamento, prazo e acordo, não. */
export const contestacaoDe = (ps: readonly Pausa[], cobranca_id: string): Contestacao | null => {
  const dela = ps.filter((p) => p.dono === 'contestada' && p.cobranca_id === cobranca_id && p.extras?.contestacao)
  const c = (p: Pausa) => p.extras!.contestacao!
  return dela.filter((p) => !p.encerrada_em).map(c)[0] ?? dela.map(c).filter((x) => x.resposta).sort((a, b) => b.resposta!.em.localeCompare(a.resposta!.em))[0] ?? null
}
/** As pausas que seguram a régua desta cobrança em `d`, a mais longa primeiro. A contestação sem resposta segura sempre: `ate` é só o prazo que o escritório se deu. */
export const pausasQueValem = <P extends Pausa>(ps: readonly P[], cobranca_id: string, d: string): P[] =>
  ps.filter((p) => !p.encerrada_em && (p.dono === 'contestada' || dia(p.ate) >= d) && (p.dono === 'marca' || p.cobranca_id === cobranca_id)).sort((a, b) => dia(b.ate).localeCompare(dia(a.ate)) || a.id.localeCompare(b.id))
/** Baixa dita pelo provedor que ele ainda não avisou: o que falta na cobrança pode ser só a tarifa. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const esperaAviso = (r: any): boolean => r.entrou_por === 'provedor' && !r.id_externo && !r.parte_de && !r.arquivado_em && r.situacao === 'confirmado'
/**
 * O aviso do provedor é o dinheiro de uma baixa manual que ainda não tem o id dele?
 *  - pelo provedor, na parcela da mesma via: é o mesmo (conciliada, o banco já disse o valor: só se ele bate);
 *  - por fora: é outro, sempre; sem a informação e conciliada por valor diferente, também;
 *  - sem a informação, ou pelo provedor em outra parcela ou na cobrança que ficou no lugar: só uma pessoa sabe;
 *  - já devolvida pelo escritório: só uma pessoa sabe, e só se pergunta por ela quando nenhuma de pé serve;
 *  - marcado como recebido em dinheiro no painel: a baixa dita por fora também pode ser ele.
 */
export function deQuemEOAviso(o: { manuais: BaixaManual[]; cobranca_id: string; parcela_id: string; valor: Centavos; liquido: Centavos; pago_em: string; em_dinheiro?: boolean }): { e: 'novo' } | { e: 'mesmo' | 'perguntar'; id: string } {
  const devolvidas = o.manuais.filter((m) => m.devolvida)
  if (devolvidas.length) {
    const deQuem = (manuais: BaixaManual[]) => deQuemEOAviso({ ...o, manuais: manuais.map((m) => ({ ...m, devolvida: false })) })
    const viva = deQuem(o.manuais.filter((m) => !m.devolvida))
    const x = viva.e === 'novo' ? deQuem(devolvidas) : viva
    return x.e === 'mesmo' && x !== viva ? { ...x, e: 'perguntar' } : x
  }
  const valores = [o.valor, o.liquido]
  // O repasse que o banco já mostrou, no líquido certo, prova mais que o valor cheio dito por uma pessoa.
  const provada = (m: BaixaManual) => m.conciliada && m.entrou_por === 'provedor' && m.valor === o.liquido
  // Uma pessoa costuma anotar o bruto; o banco mostra o repasse pelo líquido.
  const peso = (m: BaixaManual) => (provada(m) ? -1 : valores.includes(m.valor) ? (m.conciliada ? [o.liquido, o.valor] : valores).indexOf(m.valor) : 2) * 1e6 + Math.abs(diasEntre(o.pago_em, m.pago_em))
  const ms = o.manuais.map((m) => (o.em_dinheiro && m.entrou_por === 'fora' ? { ...m, entrou_por: null } : m)).filter((m) => m.entrou_por === 'provedor' || (m.entrou_por === null && (!m.conciliada || valores.includes(m.valor)))).sort((a, b) => peso(a) - peso(b))
  const daVia = (m: BaixaManual) => m.cobranca_id === o.cobranca_id && (m.parcelas.includes(o.parcela_id) || m.parcelas.includes(null))
  const certa = ms.find((m) => m.entrou_por === 'provedor' && daVia(m) && (!m.conciliada || valores.includes(m.valor)))
  // A baixa é palavra de uma pessoa; se o banco já mostrou, sem dizer de quem, um crédito no líquido exato deste aviso, são dois candidatos.
  const doBanco = certa && !certa.conciliada && !o.em_dinheiro ? ms.find((m) => m.entrou_por === null && m.conciliada && m.valor === o.liquido && Math.abs(diasEntre(o.pago_em, m.pago_em)) <= DIAS_PARECIDOS) : undefined
  if (doBanco) return { e: 'perguntar', id: doBanco.id }
  // Marcado em dinheiro no painel, o dinheiro não passou pelo provedor, e a marca pode ser desfeita: nada se junta sem uma pessoa dizer.
  if (certa) return { e: o.em_dinheiro ? 'perguntar' : 'mesmo', id: certa.id }
  // A marca é da parcela da via: a baixa dela é a primeira candidata, e depois as outras.
  const duvida = (o.em_dinheiro ? [...ms.filter(daVia), ...ms.filter((m) => !daVia(m))] : ms).find((m) => daVia(m) || m.cobranca_id !== o.cobranca_id || (valores.includes(m.valor) && Math.abs(diasEntre(o.pago_em, m.pago_em)) <= DIAS_PARECIDOS))
  return duvida ? { e: 'perguntar', id: duvida.id } : { e: 'novo' }
}

/**
 * O aviso é o dinheiro da baixa manual: vale o bruto do aviso, com a tarifa. A baixa se desfaz e se refaz
 * com ele, na parcela da via. Em mês fechado o caixa não muda: fica o que se registrou, e só o líquido ou o
 * bruto servem; outro valor pede reabrir o mês.
 */
export function planejarMesmo(o: {
  /** `excedente`: tudo o que tinha sobrado dela; `usado`: o que disso já pagou outra cobrança ou voltou ao cliente, e não paga esta. */
  /** `credito`: ainda não paga cobrança nenhuma. */
  manual: { valor: Centavos; excedente: Centavos; credito?: boolean; usado?: Centavos; encargos?: Centavos; alocacao: { parcela_id: string | null; centavos: Centavos }[] }
  aviso: { valor: Centavos; tarifa: Centavos; pago_em: string; parcela_id: string | null }
  parcelas: ParcelaBaixa[]
  acordo: boolean
  /** A cobrança da baixa ainda muda? Falso quando outra ficou no lugar. */
  aberta: boolean
  mes_fechado: boolean
  politica: PoliticaEncargos
  encargos_da_via: Centavos
}): { impede: string } | { valor: Centavos; tarifa: Centavos; plano: PlanoBaixa | null; excedente: Centavos; /** A cobrança não se refaz mais, e tem como pago isto além do que entrou. */ faltou: Centavos } {
  const { manual: m, aviso: a } = o
  const igual = m.valor === a.valor
  if (o.mes_fechado && !igual && m.valor !== a.valor - a.tarifa) return { impede: `A baixa manual foi de ${emReais(m.valor)} e o provedor avisou ${emReais(a.valor)}, num mês já fechado: reabra o mês antes de juntar as duas.` }
  const fixo = o.mes_fechado && !igual
  const valores = { valor: fixo ? m.valor : a.valor, tarifa: fixo ? 0 : a.tarifa }
  // O que ela cobre, e não o valor dela menos a sobra: numa cobrança que não se refaz, um aviso de antes pode ter diminuído só o valor.
  const cobre = m.alocacao.length ? somar(m.alocacao.map((x) => x.centavos)) + (m.encargos ?? 0) : Math.max(0, m.valor - m.excedente)
  const sobra = Math.max(0, a.valor - cobre)
  if (!o.aberta || m.credito) return { ...valores, plano: null, excedente: sobra, faltou: m.alocacao.length ? Math.max(0, cobre - a.valor) : 0 }
  const semEla = planejarEstorno({ parcelas: o.parcelas, alocacao: m.alocacao, acordo: o.acordo })
  const parcelas = juntarParcelas(o.parcelas, semEla.parcelas)
  const usado = Math.min(m.usado ?? 0, a.valor)
  // Tudo o que entrou já voltou ao cliente ou pagou outra cobrança: nesta não fica nada, e ela reabre.
  if (usado === a.valor) return { ...valores, plano: { ...semEla, alocacao: [], principal: 0, encargos: 0, encargos_faltando: 0, excedente: 0 }, excedente: usado, faltou: 0 }
  const plano = [a.parcela_id, m.alocacao[0]?.parcela_id ?? null].map((parcela_id) => planejarBaixa({ parcelas, parcela_id, acordo: o.acordo, valor: a.valor - usado, pago_em: a.pago_em, politica: o.politica, encargos_da_via: o.encargos_da_via })).find((p) => p) ?? null
  return { ...valores, plano, excedente: plano ? plano.excedente + usado : sobra, faltou: 0 }
}

/** A cobrança já saiu do contas a receber com mais pago do que entrou: ninguém a refaz sozinho, e a gestão decide. */
export const avisoDoQueFaltou = (o: { id: string; numero: string; valor: Centavos; /** O que do aviso cobriu cobranças antigas. */ cobriu?: Centavos; faltou: Centavos; cliente_id: string; recebimento_id: string }) => ({
  id: `fin-faltou-${o.id}-${o.valor + (o.cobriu ?? 0)}`, cliente_id: o.cliente_id, titulo: 'Entrou menos do que a cobrança tem como pago',
  corpo: `${o.numero}: o provedor avisou ${emReais(o.valor + (o.cobriu ?? 0))}, ${o.cobriu ? `${emReais(o.cobriu)} cobriram o que já constava como pago, ` : ''}e a baixa pagava ${emReais(o.valor + o.faltou)} desta cobrança. Ela já saiu do contas a receber (perda, acordo ou outra no lugar) e não se refaz sozinha. Faltam ${emReais(o.faltou)}: decida como cobrar.`,
  acao: { modulo: 'financeiro', recebimento_id: o.recebimento_id },
})
/** O que uma cobrança que já saiu do contas a receber tem como pago, e cuja marca em dinheiro caiu: ela não reabre, e o próximo aviso do mesmo pagamento cobre isto antes de tudo. */
export interface Lacuna {
  /** O recebimento que caiu. */
  id: string
  cobranca_id: string
  numero: string
  alocacao: PlanoBaixa['alocacao']
  encargos: Centavos
}
/** Quanto deste valor cobre o que as cobranças já tinham como pago (o principal primeiro), e o que ainda fica sem cobrir. */
export function cobrirLacunas(valor: Centavos, lacunas: readonly Lacuna[]): { cobre: (Lacuna & { centavos: Centavos; falta: Pick<Lacuna, 'alocacao' | 'encargos'> | null })[]; resto: Centavos; falta: Centavos } {
  let resto = valor
  const usa = (x: Centavos) => {
    const u = Math.min(resto, x)
    resto -= u
    return u
  }
  const cobre = lacunas.map((l) => {
    const pagas = l.alocacao.map((a) => ({ ...a, centavos: usa(a.centavos) }))
    const encargos = usa(l.encargos)
    const falta = { alocacao: l.alocacao.map((a, i) => ({ ...a, centavos: a.centavos - pagas[i]!.centavos })).filter((a) => a.centavos > 0), encargos: l.encargos - encargos }
    return { ...l, alocacao: pagas.filter((a) => a.centavos > 0), encargos, centavos: somar(pagas.map((a) => a.centavos)) + encargos, falta: falta.alocacao.length || falta.encargos ? falta : null }
  })
  return { cobre, resto, falta: somar(cobre.map((x) => (x.falta ? somar(x.falta.alocacao.map((a) => a.centavos)) + x.falta.encargos : 0))) }
}
/** O que estas lacunas somam, por escrito, para quem decide. */
export const textoDaFalta = (falta: Centavos) => (falta ? ` Faltam ${emReais(falta)}: ela tem como pago mais do que entrou, e não se refaz sozinha. Decida como cobrar.` : '')
export const perguntaDaBaixa = (o: { numero: string; valor: Centavos; pago_em: string; baixa: Centavos; baixada_em: string; conciliada: boolean }) =>
  `${o.numero}: o provedor avisou ${emReais(o.valor)} pagos em ${dataCurta(o.pago_em)}, e há ${o.conciliada ? 'um crédito do extrato' : 'uma baixa manual'} de ${emReais(o.baixa)} de ${dataCurta(o.baixada_em)}. Responda se é o mesmo dinheiro: até lá, ele não conta no caixa, e o mês não fecha.`
export const perguntaDeDevolvido = (o: { numero: string; valor: Centavos; pago_em: string; devolvido: Centavos; entrou_em: string; saiu_em: string }) =>
  `${o.numero}: o provedor avisou ${emReais(o.valor)} pagos em ${dataCurta(o.pago_em)}. Um recebimento de ${dataCurta(o.entrou_em)} já foi devolvido ao cliente em ${dataCurta(o.saiu_em)} (${emReais(o.devolvido)}). É o que já foi devolvido? Se for, não há nada a devolver de novo. Até a resposta, ele não conta no caixa, e o mês não fecha.`
/**
 * O aviso é o dinheiro que o escritório já tinha devolvido: a linha passa a valer pelo bruto, e o que saiu continua
 * o que saiu. A diferença é a tarifa, que ficou com o provedor; acima dela, o cliente pagou mais do que recebeu de volta, e é crédito.
 */
export function planejarDevolvido(o: { valor: Centavos; /** Tudo o que já voltou ao cliente. */ saiu: Centavos; /** O que já é crédito dele, livre ou usado, separado antes. */ ja_credito?: Centavos; aviso: { valor: Centavos; tarifa: Centavos }; mes_fechado: boolean }): { impede: string } | { valor: Centavos; tarifa: Centavos; credito: Centavos; sobra: Centavos; falta: Centavos } {
  const { valor: a, tarifa } = o.aviso
  if (o.mes_fechado && o.valor !== a) {
    if (o.valor !== a - tarifa) return { impede: `O recebimento devolvido era de ${emReais(o.valor)} e o provedor avisou ${emReais(a)}, num mês já fechado: reabra o mês antes de juntar os dois.` }
    return { valor: o.valor, tarifa: 0, credito: 0, sobra: 0, falta: 0 }
  }
  // O crédito que uma resposta anterior deixou de pé (a marca dela não deu para voltar) é deste mesmo dinheiro: não nasce de novo.
  const sobra = Math.max(0, a - o.saiu - (o.ja_credito ?? 0))
  return { valor: a, tarifa, credito: sobra > tarifa ? sobra : 0, sobra, falta: Math.max(0, o.saiu - a) }
}

/** O que o provedor devolveu além do que o escritório já tinha anotado: sai no dia em que o provedor devolveu, e não no da devolução antiga. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const parteQueOProvedorDevolveu = (id: string, m: any, valor: Centavos, em: string, motivo: string) => ({ id, parte_de: m.id, cobranca_id: null, sugestao_cobranca_id: m.cobranca_id ?? m.sugestao_cobranca_id ?? null, cliente_id: m.cliente_id, valor: paraReais(valor), moeda: 'BRL', pago_em: em, meio: m.meio, tarifa: 0, pagador: m.pagador, origem: m.origem, entrou_por: m.entrou_por, situacao: 'estornado', estornado_em: em, motivo, extras: { do_provedor: true } })
/** O que o escritório devolveu. O que o provedor devolveu é do aviso dele, e vai com ele se a resposta se troca. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const devolvidaAqui = (p: any): boolean => p.situacao === 'estornado' && !p.extras?.do_provedor

/** A baixa devolvida volta ao que a pessoa escreveu, e entrou mais do que voltou: o resto ficou com o escritório, e é crédito do cliente. `partes`: as que continuam valendo. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const restoDaDevolvida = (era: any, partes: readonly any[]): Centavos => (era.situacao === 'estornado' ? Math.max(0, deReais(era.valor) - deReais(era.valor_estornado ?? era.valor) - somar(partes.map((p) => deReais(p.valor)))) : 0)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const parteLivre = (id: string, m: any, sugestao: string | null, valor: Centavos) => ({ id, parte_de: m.id, cobranca_id: null, sugestao_cobranca_id: sugestao, cliente_id: m.cliente_id, valor: paraReais(valor), moeda: 'BRL', pago_em: typeof m.pago_em === 'string' ? m.pago_em.slice(0, 10) : m.pago_em, meio: m.meio, tarifa: 0, pagador: m.pagador, origem: m.origem, situacao: 'nao_localizado', entrou_por: m.entrou_por })

/** A sobra da baixa que voltou a pagar a própria cobrança dela é a mesma baixa: ao refazer a conta, volta para dentro. Conciliada, fica onde está. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function separarAsDela<T extends Record<string, any>>(m: T, partes: readonly T[], refaz: boolean): { dela: T[]; outras: T[]; alocacao: PlanoBaixa['alocacao']; encargos: Centavos } {
  const eDela = (p: T) => refaz && m.situacao === 'confirmado' && p.situacao === 'confirmado' && p.cobranca_id === m.cobranca_id && !p.lancamento_id && !!p.extras?.alocacao
  const dela = partes.filter(eDela)
  return { dela, outras: partes.filter((p) => !eDela(p)), alocacao: dela.flatMap((p) => p.extras.alocacao as PlanoBaixa['alocacao']), encargos: somar(dela.map((p) => Number(p.extras.encargos_centavos ?? 0))) }
}

/* ---------- Chaves ---------- */

/** A referência que vai ao provedor: 32 letras e números, igual para a mesma parcela e via (cabe no txid do Pix). */
export const chaveDeEmissao = (escritorio: string, parcela: string, via: number) => createHash('sha256').update(`${escritorio}|${parcela}|${via}`).digest('hex').slice(0, 32)
export const hashDeSegredo = (s: string) => createHash('sha256').update(s).digest('hex')
const cpf = (s: string) => /^\d{11}$/.exec(s.replace(/[.\s-]/g, ''))?.[0] ?? null
/** CNPJ (regra única do domínio, com letras) ou CPF, sem pontuação; `null` se não tem a forma de nenhum. */
export const normalizarDocumento = (s: string | null | undefined) => normalizarCnpj(s) ?? cpf(s ?? '')
/** Os dados de demonstração têm CNPJ fictício: só lá o dígito verificador não é cobrado. A mesma regra do servidor (`config.demonstracao`), porque o worker roda em outro processo. */
let demonstracao = (process.env.HEILD_DEMONSTRACAO ?? '1') === '1'
export const definirDemonstracao = (v: boolean) => {
  demonstracao = v
}
export const emDemonstracao = () => demonstracao
/** O documento serve para cobrar, pagar e emitir nota? Comparar com o cadastro não passa por aqui (`mesmoCnpj`). */
export const documentoServe = (s: string | null | undefined): boolean => {
  const d = normalizarDocumento(s)
  return !!d && (demonstracao || d.length !== 14 || cnpjValido(d))
}
/** O documento já normalizado, como vai ao provedor e ao banco: sempre texto. */
export const documentoNormalizado = (s: string) => normalizarDocumento(s) === s
/** O documento aparece no texto do extrato, com ou sem pontuação e sem ser pedaço de outro número? */
const citaDocumento = (texto: string, doc: string) => {
  const forma = normalizarCnpj(doc) ? doc.replace(/^(..)(...)(...)(....)(..)$/, '$1\\.?$2\\.?$3/?$4-?$5') : doc.replace(/^(...)(...)(...)(..)$/, '$1\\.?$2\\.?$3-?$4')
  return new RegExp(`(?<![0-9A-Z])${forma}(?![0-9A-Z])`).test(texto.toUpperCase())
}
export const soDigitos = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')
export const hashDeDuplicidade = (c: { codigo_barras?: string | null; fornecedor: string; fornecedor_documento?: string | null; valor: Centavos; vencimento: string }) => {
  const barras = soDigitos(c.codigo_barras)
  const quem = normalizarDocumento(c.fornecedor_documento) || normalizar(c.fornecedor)
  return createHash('sha256').update(barras ? `b|${barras}|${c.valor}` : `f|${quem}|${c.valor}|${c.vencimento}`).digest('hex')
}
/** O fornecedor pelo nome, sem acento nem pontuação: como a conta é achada para somar na alçada. */
export const grupoDeAlcada = (c: { fornecedor: string }) => normalizar(c.fornecedor)
/** Contas do mesmo fornecedor que vencem até estes dias uma da outra somam para a alçada. Menos que um mês: a conta mensal não soma com a seguinte. */
export const JANELA_ALCADA = 15
/** A empresa por trás do documento: matriz e filial têm a mesma raiz de CNPJ. A mesma conta do gatilho `conta_pagar_raiz`. */
export const raizDoDocumento = (s: string | null | undefined) => {
  const d = normalizarDocumento(s)
  return d && d.length === 14 ? d.slice(0, 8) : d
}
/** Dividir a conta (outro nome, outra filial, outra data) não reduz a alçada: basta o mesmo documento, pela raiz, ou o mesmo nome. */
export const somaNaAlcada = (a: ContaDaAlcada, b: ContaDaAlcada) => {
  const [x, y] = [raizDoDocumento(a.fornecedor_documento), raizDoDocumento(b.fornecedor_documento)]
  return ((!!x && x === y) || normalizar(a.fornecedor) === normalizar(b.fornecedor)) && Math.abs(diasEntre(a.vencimento, b.vencimento)) <= JANELA_ALCADA
}
export interface ContaDaAlcada {
  fornecedor: string
  fornecedor_documento?: string | null
  vencimento: string
}
export const normalizar = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

/* ---------- Contrato ---------- */

/**
 * Quanto um aditivo baixa do que o cliente paga pelo que continua contratado, por serviço: trocar o
 * item por outro mais barato do mesmo serviço também é desconto. E o que reduz o valor do mês conta inteiro,
 * mesmo quando o serviço sai ou vira outro.
 */
export function descontoDoAditivo(itens: { id: string; servico: string; valor: number }[], m: { alterar: { item_id: string; valor_centavos: number }[]; encerrar: string[]; incluir: { servico: string; valor_centavos: number }[] }, tipo: string): { base: Centavos; desconto: Centavos; reducao: Centavos } {
  const antes = new Map<string, Centavos>()
  const depois = new Map<string, Centavos>()
  const mais = (x: Map<string, Centavos>, s: string, v: Centavos) => x.set(s, (x.get(s) ?? 0) + v)
  for (const i of itens) {
    mais(antes, i.servico, deReais(i.valor))
    if (!m.encerrar.includes(i.id)) mais(depois, i.servico, m.alterar.find((x) => x.item_id === i.id)?.valor_centavos ?? deReais(i.valor))
  }
  for (const i of m.incluir) mais(depois, i.servico, i.valor_centavos)
  const base = somar(antes.values())
  const reducao = Math.max(0, base - somar(depois.values()))
  return { base, reducao, desconto: Math.max(reducao, somar([...antes].map(([s, v]) => (depois.has(s) || tipo === 'desconto' ? Math.max(0, v - (depois.get(s) ?? 0)) : 0)))) }
}

/** O desconto de um aditivo que saiu antes de ele ser anotado: vem do `diff` (de e para de cada item) e dos itens que valiam no mês anterior. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function concessaoAntiga(a: any, itens: any[]): { em: string; base_centavos: Centavos; desconto_centavos: Centavos } | null {
  const ds = ((a.diff ?? []) as { campo?: string; de?: unknown; para?: unknown }[]).filter((d) => d.campo !== 'dia de vencimento' && (typeof d.de === 'number' || typeof d.para === 'number'))
  if (a.tipo === 'reajuste' || !ds.length) return null
  const num = (v: unknown) => (typeof v === 'number' ? deReais(v) : 0)
  const reducao = somar(ds.map((d) => num(d.de) - num(d.para)))
  const desconto_centavos = Math.max(0, reducao, a.tipo === 'desconto' ? somar(ds.map((d) => Math.max(0, num(d.de) - num(d.para)))) : 0)
  const antes = somar(itens.filter((i) => valeNa(i, somarMeses(a.vigente_de, -1))).map((i) => deReais(i.valor)))
  const base_centavos = Math.max(antes, somar(ds.map((d) => num(d.de))))
  return desconto_centavos ? { em: String(a.comunicado_em ?? a.criado_em).slice(0, 10), base_centavos, desconto_centavos } : null
}

/** Por quantos meses um desconto dado ao cliente conta para a alçada do próximo. */
export const MESES_DO_ACUMULADO = 12
export const emPct = (parte: Centavos, todo: Centavos) => (todo > 0 ? (parte / todo) * 100 : 0)
/** O que um acordo deixou de cobrar: o desconto e os encargos dispensados, sobre tudo o que se devia. */
const doAcordo = (a: { linhas: Linha[]; extras?: { acordo?: { dispensado_centavos?: Centavos } } | null }, quebrado: boolean) => {
  const dispensado = a.extras?.acordo?.dispensado_centavos ?? 0
  const divida = somar(a.linhas.filter((l) => l.tipo !== 'desconto').map((l) => deReais(l.valor))) + dispensado
  const desconto = -somar(a.linhas.filter((l) => l.tipo === 'desconto').map((l) => deReais(l.valor)))
  return emPct(dispensado + (quebrado ? 0 : desconto), divida)
}
/**
 * Quantos por cento já se descontou deste cliente em doze meses: a soma dos percentuais dos aditivos que
 * saíram e dos acordos. Um desconto pequeno de cada vez não escapa do Administrador. O acordo quebrado
 * devolve o desconto; os encargos dispensados nele, não.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function descontosDoCliente(o: { aditivos: any[]; contratos?: any[]; cobrancas: any[]; desde: string }): number {
  const acordos = o.cobrancas.filter((c) => c.origem === 'acordo' && c.situacao !== 'cancelada')
  const quebrados = new Set(acordos.filter((c) => c.extras?.acordo?.quebrado).map((c) => c.extras.acordo.de as string))
  return [
    ...o.aditivos.filter((a) => ['aguardando_assinatura', 'vigente'].includes(a.situacao) && a.extras?.concessao?.em >= o.desde).map((a) => emPct(a.extras.concessao.desconto_centavos, a.extras.concessao.base_centavos)),
    ...(o.contratos ?? []).filter((k) => k.situacao !== 'cancelado' && k.extras?.concessao?.em >= o.desde).map((k) => emPct(k.extras.concessao.desconto_centavos, k.extras.concessao.base_centavos)),
    ...acordos.filter((c) => !c.extras?.acordo?.quebrado && (c.extras?.acordo?.em ?? '') >= o.desde).map((c) => doAcordo(c, quebrados.has(c.id))),
  ].reduce((s, p) => s + p, 0)
}
/** A dívida que o primeiro acordo da fila renegociou e tudo o que se descontou dela desde então (o que um acordo quebrado devolveu se desconta sozinho). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function descontosDaDivida(c: any, obter: (id: string) => any): { divida: Centavos; desconto: Centavos } | null {
  let divida: Centavos | null = null
  let desconto = 0
  for (let x = c, i = 0; x?.origem === 'acordo' && i < 50; i++) {
    const ls = x.linhas as Linha[]
    divida = somar(ls.filter((l) => l.tipo !== 'desconto').map((l) => deReais(l.valor)))
    desconto -= somar(ls.filter((l) => l.tipo === 'desconto').map((l) => deReais(l.valor)))
    const de: string | undefined = x.extras?.acordo?.de
    x = de ? obter(de) : undefined
  }
  return divida === null ? null : { divida, desconto }
}
/** O desconto novo, sozinho ou somado aos dos últimos doze meses, passa do limite da política? A folga é o arredondamento dos centavos. */
export const passaDoLimite = (o: { desconto: Centavos; base: Centavos; antes: number; maximo: number }) => o.desconto > 0 && (o.desconto > percentual(o.base, o.maximo) || o.antes + emPct(o.desconto, o.base) > o.maximo + 0.01)
export const pctTexto = (p: number) => `${p.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`

/* ---------- Régua ---------- */

export interface PassoRegua {
  id: string
  dias: number
  canal: string
  tom: string
  texto: string
  quem: 'sozinho' | 'gestor' | 'administrador'
  ativo: boolean
}
/**
 * O passo de hoje: o mais novo já alcançado. Passo atrasado não sai em fila (a pessoa não recebe
 * quatro mensagens de uma vez se a régua ficou parada).
 */
export function passoDeHoje(regua: PassoRegua[], vencimento: string, hoje: string): PassoRegua | null {
  // Venceu em dia sem banco: até o primeiro dia útil ainda é "vence hoje", não atraso.
  const d = hoje > vencimento && hoje <= proximoDiaUtil(vencimento) ? 0 : diasEntre(vencimento, hoje)
  const p = regua.filter((x) => x.ativo && x.dias <= d).sort((a, b) => b.dias - a.dias)[0]
  // O lembrete de antes do vencimento, ou do dia, não sai depois dele.
  return p && !(p.dias <= 0 && d > 0) && !(p.dias < 0 && d === 0) ? p : null
}

/** A categoria do envio ao cliente (cartão por padrão; o Administrador escolhe). */
/** Pelo canal de verdade só sai o que o CRM põe na fila dele, com prova da decisão. A régua ainda não tem essa ligação: ela avisa, e uma pessoa escreve. */
export const CANAL_DO_CRM = 'WhatsApp ou e-mail, e a régua ainda não envia por ali: escreva ao cliente pela conversa.'
export const CATEGORIA_COBRANCA = 'cobranca_honorarios'
export const canalDe = (c: string | null | undefined) => (['whatsapp', 'email', 'chat_app'].includes(c ?? '') ? c! : 'whatsapp')

/** O texto do passo, com os campos da política. O boleto e o Pix entram só no envio (`comDadosParaPagar`). */
export function textoDoPasso(o: { texto: string; contato: string; competencia: string; vencimento: string }) {
  const campos: Record<string, string> = { contato: o.contato, competencia: `${o.competencia.slice(5, 7)}/${o.competencia.slice(0, 4)}`, vencimento: dataCurta(o.vencimento) }
  return o.texto.replace(/\{\{(\w+)\}\}/g, (_t, k: string) => campos[k] ?? '')
}
/** O que a ficha da cobrança passa a dizer quando um pagamento cai e ela não se refaz: continua paga, e sem o dinheiro. */
export const semDinheiro = (centavos: Centavos) => `Ficou sem recebimento: ${emReais(centavos)} do que esta cobrança tem como pago voltaram ou foram desfeitos no provedor`
/** Como se chama quem recebe: o contato da conversa; sem contato, o cliente. */
export const primeiroNome = (nome: unknown) => String(nome ?? '').trim().split(/\s+/)[0] ?? ''
/** Por que o lembrete não sai por esta conversa, e em que situação fica o passo até uma pessoa escrever. Nulo: sai. */
export const lembreteNaoSai = (cv: Record<string, unknown> | undefined) =>
  !cv ? { situacao: 'sem_conversa', porque: 'o cliente não tem conversa no CRM' } : cv.canal_id ? { situacao: 'a_escrever', porque: `a conversa dele é por ${CANAL_DO_CRM.replace(/\.$/, '')}` } : null
/** A mensagem com o que o cliente precisa para pagar, da via que vale agora. */
export const comDadosParaPagar = (texto: string, v: { linha_digitavel?: string | null; pix_copia_cola?: string | null; url?: string | null }) =>
  [texto, v.linha_digitavel && `Boleto: ${v.linha_digitavel}`, v.pix_copia_cola && `Pix copia e cola: ${v.pix_copia_cola}`, v.url && `Fatura: ${v.url}`].filter(Boolean).join('\n')
/** O que a pessoa procura no painel do provedor quando ele não tem consulta pela nossa chave, e o que responder. */
export const oQueOlhar = (o: { provedor: string; conexao: string; numero: string; cliente: string; valor: Centavos; vencimento: string; chave: string; cancelando: boolean }) =>
  `No painel do ${o.provedor} (conexão ${o.conexao}), procure a cobrança ${o.numero} de ${o.cliente}: ${emReais(o.valor)}, vencimento ${dataCurta(o.vencimento)}, nossa referência ${o.chave}. ${o.cancelando ? 'Se ela existir, responda que saiu e informe o número dela, para ser cancelada; se não existir, responda que não saiu.' : 'Se ela existir, responda que saiu e informe o número dela; se não existir, responda que não saiu. Nada é emitido de novo antes da resposta.'}`
export const avisoFormal = (o: { numero: string; competencia: string; falta: Centavos; vencimento: string; ate: string }) =>
  `Aviso formal de débito. A fatura ${o.numero}, de ${o.competencia.slice(5, 7)}/${o.competencia.slice(0, 4)}, venceu em ${dataCurta(o.vencimento)} e tem ${emReais(o.falta)} em aberto. O prazo para regularizar é ${dataCurta(o.ate)}. Depois dele, pedidos novos e serviços extras podem ficar em espera. Obrigações, prazos legais, guias e documentos devidos continuam.`

/* ---------- Alçada ---------- */

export interface Aprovador {
  id: string
  papel: 'administrador' | 'gestor'
}
export type SituacaoAlcada = { pode: true; segundo?: boolean; excecao?: string } | { pode: false; quem: string[]; motivo: string; alcada: Alcada }

/**
 * Contas a pagar (09, 6.1): Gestor até a alçada dele; acima, só Administrador; acima do segundo
 * limite, dois Administradores diferentes. Quem lançou não aprova (segregação), salvo quando
 * só existe um aprovador e o valor cabe numa assinatura: aí passa e o evento registra a exceção.
 */
export function alcadaDaConta(o: { valor: Centavos; limite_gestor: Centavos; limite_dois: Centavos; segregacao: boolean; criado_por: string | null; primeiro: string | null; quem: string | null; aprovadores: Aprovador[] }): SituacaoAlcada {
  const dois = o.valor > o.limite_dois
  const adms = o.aprovadores.filter((a) => a.papel === 'administrador')
  const soAdm = dois || o.valor > o.limite_gestor
  let aptos = soAdm ? adms : o.aprovadores
  if (dois && o.primeiro) aptos = aptos.filter((a) => a.id !== o.primeiro)
  const semCriador = o.segregacao && o.criado_por ? aptos.filter((a) => a.id !== o.criado_por) : aptos
  const excecao = !semCriador.length && aptos.length > 0 && !dois
  if (!excecao) aptos = semCriador
  if (o.quem && aptos.some((a) => a.id === o.quem)) return { pode: true, ...(dois ? { segundo: !!o.primeiro } : {}), ...(excecao ? { excecao: 'só existe um aprovador elegível: quem lançou aprovou' } : {}) }
  const motivo = !aptos.length
    ? dois ? 'Acima deste valor são dois Administradores diferentes, e não há outro. Cadastre um segundo Administrador ou reveja o limite na política.' : 'Não há ninguém com alçada para este valor.'
    : o.quem && o.quem === o.primeiro ? 'Você já deu a primeira aprovação: a segunda é de outra pessoa.'
    : o.quem && o.segregacao && o.quem === o.criado_por ? 'Quem lança a conta não aprova: a decisão vai para outra pessoa.'
    : 'O valor está acima da sua alçada: a decisão vai para quem pode aprovar.'
  const fora = [dois ? o.primeiro : null, o.segregacao && !excecao ? o.criado_por : null].filter((x): x is string => !!x)
  return { pode: false, quem: aptos.map((a) => a.id), motivo, alcada: { papel_minimo: soAdm ? 'administrador' : 'gestor', fora } }
}

/**
 * O que a equipe atual não consegue aprovar com os limites do escritório. A tela avisa antes; na
 * hora, a conta é recusada com o motivo, sem cartão. `impede: false`: passa, mas depende de quem lança.
 */
export function alcadaQueFalta(o: { limite_gestor: Centavos; limite_dois: Centavos; segregacao: boolean; aprovadores: Aprovador[] }): { acima_de: Centavos; impede: boolean; mensagem: string }[] {
  const n = o.aprovadores.length
  const adms = o.aprovadores.filter((a) => a.papel === 'administrador').length
  if (!n) return [{ acima_de: 0, impede: true, mensagem: 'Ninguém pode aprovar contas a pagar. Dê o setor Financeiro, com gestão, a um Gestor, ou tenha um Administrador ativo.' }]
  const avisos: { acima_de: Centavos; impede: boolean; mensagem: string }[] = []
  if (!adms) avisos.push({ acima_de: o.limite_gestor, impede: true, mensagem: `Acima de ${emReais(o.limite_gestor)} só o Administrador aprova, e não há nenhum ativo.` })
  else if (adms < 2) avisos.push({ acima_de: o.limite_dois, impede: true, mensagem: `Acima de ${emReais(o.limite_dois)} são dois Administradores, e só há um. Cadastre outro ou aumente o limite.` })
  else if (adms === 2 && o.segregacao) avisos.push({ acima_de: o.limite_dois, impede: false, mensagem: `Acima de ${emReais(o.limite_dois)} são dois Administradores, e só há dois: se um deles lançar a conta, falta alguém para aprovar.` })
  if (n === 1 && o.segregacao) avisos.push({ acima_de: 0, impede: false, mensagem: 'Só uma pessoa aprova: a conta que ela mesma lançar passa sem segunda pessoa, e o evento registra a exceção.' })
  return avisos
}

/* ---------- Conciliação ---------- */

export interface LancamentoExtrato {
  id: string
  conta_id: string
  data: string
  valor: Centavos
  descricao: string
  id_externo?: string | null
}
export interface BaseConciliacao {
  /** O que já foi registrado como recebido e ainda não tem o movimento do banco. */
  recebimentos: { id: string; /** Veio pelo provedor de cobrança: o par é o repasse dele, nunca um crédito em nome do cliente. */ provedor?: DoProvedor | null; /** Os ids como a fonte escreve (do pagamento no provedor e do Pix). */ ids: string[]; cobranca_id: string | null; cliente_nome: string; documento: string | null; bruto: Centavos; liquido: Centavos; pago_em: string }[]
  cobrancas: { id: string; cliente_nome: string; documento: string | null; valor: Centavos; vencimento: string }[]
  contas: { id: string; fornecedor: string; codigo_barras: string | null; valor: Centavos; vencimento: string; categoria: string; aprovada: boolean }[]
  /** Lançamentos ainda soltos de outras contas (transferência entre contas). */
  soltos: LancamentoExtrato[]
  regras: { id: string; padrao: string; categoria: string; centro_custo_id: string | null }[]
}
export interface Sugestao {
  situacao: 'conciliado' | 'sugerido' | 'nao_conciliado'
  vinculo: { tipo: string; id: string | null } | null
  categoria?: string | null
  centro_custo_id?: string | null
  sugestao?: string | null
  confianca?: 'alta' | 'baixa' | null
  regra_id?: string | null
  /** O recebimento já registrado que este movimento confirma. */
  recebimento_id?: string
  divergencia?: string | null
}
const nomesBatem = (descricao: string, nome: string) => {
  const d = normalizar(descricao)
  const partes = normalizar(nome).split(' ').filter((p) => p.length >= 4 && !['LTDA', 'EIRELI', 'COMERCIO', 'SERVICOS'].includes(p))
  return partes.length > 0 && partes.filter((p) => d.includes(p)).length >= Math.min(2, partes.length)
}

/** O dia do pagamento segundo o provedor, quando o aviso dele se juntou a uma baixa manual de outra data: é dele que o repasse conta. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const diaNoProvedor = (r: any): string => (r.extras?.pago_no_provedor as string | undefined) ?? dia(r.pago_em)
/** O mesmo dinheiro visto de dois lados: valor cheio ou líquido da tarifa, e o banco credita até dez dias depois. */
export const mesmoDinheiro = (r: { bruto: Centavos; liquido: Centavos; pago_em: string }, l: { valor: Centavos; data: string }) => {
  const d = diasEntre(r.pago_em, l.data)
  return (l.valor === r.bruto || l.valor === r.liquido) && d >= -2 && d <= 10
}
/**
 * A baixa dita pelo provedor, ainda sem o aviso, não tem a tarifa: um crédito um pouco menor, que o extrato
 * não diz de quem é, pode ser o repasse dela. A folga é a de uma tarifa: até 5% do valor, ou R$ 10,00.
 */
export const talvezLiquido = (r: { bruto: Centavos; pago_em: string }, l: { valor: Centavos; data: string }) => {
  const d = diasEntre(r.pago_em, l.data)
  return l.valor < r.bruto && r.bruto - l.valor <= Math.max(1_000, Math.round(r.bruto * 0.05)) && d >= -2 && d <= 10
}
/** O provedor que recebeu, e a conta bancária quando ele mesmo é o banco (Efí e Inter): lá o Pix do cliente cai em nome dele. */
export interface DoProvedor {
  /** O provedor avisou este pagamento. Sem isso, quem diz que foi por ele é só a pessoa que deu a baixa. */
  avisado: boolean
  nome: string | null
  conta_id?: string | null
}
/** Só Efí e Inter são também o banco. A conta ligada ao Asaas é a que recebe o repasse, e nela o cliente também deposita. */
export const contaDoProvedor = (cx?: { provedor?: string | null; conta_bancaria_id?: string | null } | null) => (cx?.provedor === 'efi' || cx?.provedor === 'inter' ? (cx.conta_bancaria_id ?? null) : null)
const NOMES_NO_EXTRATO: Record<string, RegExp> = { asaas: /\bASAAS\b/, efi: /\b(EFI|GERENCIANET)\b/, inter: /\bBANCO INTER\b/ }
/** O crédito está em nome do cliente (documento ou nome)? */
export const creditoDoCliente = (l: { descricao: string }, c: { documento: string | null; cliente_nome: string }) => (!!c.documento && citaDocumento(l.descricao, c.documento)) || nomesBatem(l.descricao, c.cliente_nome)
/** O crédito é um repasse do provedor? Nome do cliente no extrato quer dizer que ele pagou direto na conta. */
export const creditoDoProvedor = (l: { descricao: string; conta_id: string }, p: Omit<DoProvedor, 'avisado'>, c: { documento: string | null; cliente_nome: string }) =>
  (!!p.conta_id && p.conta_id === l.conta_id) || (!creditoDoCliente(l, c) && Object.entries(NOMES_NO_EXTRATO).some(([n, r]) => (!p.nome || p.nome === n) && r.test(normalizar(l.descricao))))
/** O id da fonte aparece no movimento. Id curto (número pequeno) aparece em qualquer texto: não serve. */
const citaId = (l: LancamentoExtrato, id: string) => id.length >= 8 && (l.id_externo === id || (id.length >= 12 && l.descricao.includes(id)))

/**
 * A ordem do 09 (6.2): id do provedor, recebimento já registrado do mesmo cliente, cobrança em aberto
 * por valor com documento ou nome, conta a pagar, transferência entre contas e, por último, a regra
 * aprovada. Só o id do provedor (com o valor batendo) e a regra aprovada, na saída, conciliam
 * sozinhos: entrada pode ser de cliente, e a regra a esconderia com a cobrança aberta. O resto é sugestão, e a divergência (valor diferente, pagador desconhecido) é da pessoa.
 */
export function sugerir(l: LancamentoExtrato, b: BaseConciliacao): Sugestao {
  if (l.valor > 0) {
    const doCliente = (c: { documento: string | null; cliente_nome: string }) => creditoDoCliente(l, c)
    const r = b.recebimentos.find((x) => (l.valor === x.bruto || l.valor === x.liquido) && x.ids.some((id) => citaId(l, id)))
    if (r) return { situacao: 'conciliado', vinculo: { tipo: 'cobranca', id: r.cobranca_id }, categoria: 'Honorários mensais', recebimento_id: r.id }
    // O provedor já avisou deste dinheiro: o par é o que ele pagou, nunca a cobrança seguinte de mesmo valor.
    const pares = b.recebimentos.filter((x) => mesmoDinheiro(x, l) && (x.provedor ? creditoDoProvedor(l, x.provedor, x) : doCliente(x))).sort((x, y) => Math.abs(diasEntre(x.pago_em, l.data)) - Math.abs(diasEntre(y.pago_em, l.data)))
    const jaEntrou = pares[0]
    // O repasse não diz de quem é: com dois recebimentos do mesmo valor, quem escolhe é a pessoa.
    const certeza = jaEntrou?.provedor && pares.length > 1 ? 'baixa' : 'alta'
    if (jaEntrou && !jaEntrou.cobranca_id) return { situacao: 'nao_conciliado', vinculo: null, divergencia: 'este dinheiro já entrou sem cobrança: escolha a cobrança dele', recebimento_id: jaEntrou.id }
    if (jaEntrou) return { situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: jaEntrou.cobranca_id }, sugestao: 'Honorários mensais', confianca: certeza, recebimento_id: jaEntrou.id }
    // O cliente já pagou este valor pelo provedor, e aqui há um crédito em nome dele: é outro dinheiro.
    const pago = b.recebimentos.find((x) => x.provedor && x.cobranca_id && mesmoDinheiro(x, l) && doCliente(x))
    const outro = pago && !pago.provedor!.avisado ? `há uma baixa de ${emReais(pago.bruto)} deste cliente em ${dataCurta(pago.pago_em)}, dita pelo provedor, e este crédito está em nome dele: confira se é o mesmo dinheiro` : pago ? `já entrou ${emReais(pago.bruto)} deste cliente pelo provedor em ${dataCurta(pago.pago_em)}: este crédito é outro pagamento` : null
    const doPagador = b.cobrancas.filter(doCliente)
    const exatas = doPagador.filter((c) => c.valor === l.valor).sort((x, y) => Math.abs(diasEntre(x.vencimento, l.data)) - Math.abs(diasEntre(y.vencimento, l.data)))
    if (exatas.length) return { situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: exatas[0]!.id }, sugestao: 'Honorários mensais', confianca: exatas.length === 1 && !outro ? 'alta' : 'baixa', ...(outro ? { divergencia: outro } : {}) }
    if (pago) return { situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: pago.cobranca_id }, sugestao: 'Honorários mensais', confianca: 'baixa', divergencia: pago.provedor!.avisado ? `${outro}, para devolver ou abater` : outro }
    if (doPagador.length) return { situacao: 'nao_conciliado', vinculo: null, sugestao: `Cobrança em aberto de ${doPagador[0]!.cliente_nome}`, confianca: 'baixa', divergencia: 'valor diferente do cobrado' }
  } else {
    const v = -l.valor
    const barras = soDigitos(l.descricao)
    const c =
      b.contas.find((x) => x.valor === v && soDigitos(x.codigo_barras).length >= 44 && barras.includes(soDigitos(x.codigo_barras))) ??
      b.contas.find((x) => x.valor === v && Math.abs(diasEntre(x.vencimento, l.data)) <= 5 && nomesBatem(l.descricao, x.fornecedor)) ??
      b.contas.find((x) => x.valor === v && Math.abs(diasEntre(x.vencimento, l.data)) <= 3)
    if (c) return { situacao: 'sugerido', vinculo: { tipo: 'conta_pagar', id: c.id }, sugestao: c.categoria, confianca: 'alta', divergencia: c.aprovada ? null : 'pagamento sem aprovação registrada' }
  }
  const par = b.soltos.find((s) => s.id !== l.id && s.conta_id !== l.conta_id && s.valor === -l.valor && Math.abs(diasEntre(s.data, l.data)) <= 2)
  if (par) return { situacao: 'sugerido', vinculo: { tipo: 'transferencia', id: par.id }, sugestao: 'Transferência entre contas', confianca: 'alta' }
  const regra = b.regras.find((x) => normalizar(l.descricao).includes(normalizar(x.padrao)))
  if (regra && l.valor > 0) return { situacao: 'sugerido', vinculo: null, sugestao: regra.categoria, confianca: 'baixa', centro_custo_id: regra.centro_custo_id, regra_id: regra.id }
  if (regra) return { situacao: 'conciliado', vinculo: null, categoria: regra.categoria, centro_custo_id: regra.centro_custo_id, regra_id: regra.id }
  return { situacao: 'nao_conciliado', vinculo: null, divergencia: l.valor <= 0 ? null : creditoDoProvedor(l, { nome: null }, { documento: null, cliente_nome: '' }) ? 'repasse do provedor: diga de quais pagamentos ele é' : 'pagador desconhecido' }
}
