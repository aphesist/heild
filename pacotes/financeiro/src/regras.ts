import { createHash } from 'node:crypto'
import { cnpjValido, normalizarCnpj, type Alcada } from '@heild/dominio'
import { arredondar, dataCurta, deReais, diasEntre, emReais, percentual, proximoDiaUtil, ratear, somar, type Centavos } from './dinheiro.ts'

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

/** Como o 13º conta no ano em que o contrato começou. */
export interface Entrada {
  vigente_de: string
  regra: string | null
}
/**
 * Quanto do 13º entra na competência, conforme a política do contrato. No ano em que o contrato
 * começou, são os avos dos meses que ele valeu (o mês do começo conta inteiro, porque o contrato começa por
 * mês), a não ser que o contrato diga `integral`. Proposta, a confirmar com o dono e o contador.
 */
export function decimoNaCompetencia(itens: ItemVigente[], politica: string, comp: string, entrada?: Entrada): Centavos {
  const base = somar(itens.filter((i) => grupoDe(i.servico) === 'contabil').map((i) => deReais(i.valor)))
  const mes = comp.slice(5, 7)
  const primeiro = entrada?.vigente_de.slice(0, 4) === comp.slice(0, 4) ? Number(entrada.vigente_de.slice(5, 7)) : 1
  if (primeiro > 1) {
    const meses = 13 - primeiro
    const total = entrada!.regra === 'integral' ? base : arredondar((base * meses) / 12)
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
/** O honorário de uma já está na outra? `linha`: a mesma descrição e o mesmo valor. `valor`: só o total dos honorários. */
export function repeteHonorario(a: Linha[], b: Linha[]): 'linha' | 'valor' | null {
  // Serviço avulso com registro próprio não é honorário; o digitado à mão pode ser.
  const honorarios = (ls: Linha[]) => ls.filter((l) => l.tipo === 'item' || (l.tipo === 'avulso' && !l.ref_id))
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
  situacao: 'paga' | 'paga_parcial' | 'em_acordo'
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

/** Desfaz a alocação de um recebimento estornado. */
export function planejarEstorno(o: { parcelas: ParcelaBaixa[]; alocacao: { parcela_id: string | null; centavos: Centavos }[]; acordo: boolean }) {
  const vivas = o.parcelas.filter((p) => p.situacao !== 'cancelada')
  const parcelas = vivas.map((p) => {
    const antes = p.situacao === 'paga' ? Math.max(p.pago, p.valor) : p.pago
    const pago = Math.max(0, antes - somar(o.alocacao.filter((a) => a.parcela_id === p.id).map((a) => a.centavos)))
    return { id: p.id, pago, situacao: pago >= p.valor ? ('paga' as const) : ('aberta' as const) }
  })
  const pago_total = somar(parcelas.map((p) => p.pago))
  const situacao = parcelas.every((p) => p.situacao === 'paga') ? ('paga' as const) : o.acordo ? ('em_acordo' as const) : pago_total > 0 ? ('paga_parcial' as const) : ('emitida' as const)
  return { parcelas, pago_total, situacao }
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
/** Dividir a conta (outro nome, outra data) não reduz a alçada. O documento manda quando as duas têm; sem ele, o nome. */
export const somaNaAlcada = (a: ContaDaAlcada, b: ContaDaAlcada) => {
  const [x, y] = [normalizarDocumento(a.fornecedor_documento), normalizarDocumento(b.fornecedor_documento)]
  return (x && y ? x === y : normalizar(a.fornecedor) === normalizar(b.fornecedor)) && Math.abs(diasEntre(a.vencimento, b.vencimento)) <= JANELA_ALCADA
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
 * item por outro mais barato do mesmo serviço também é desconto. Serviço que sai inteiro é escopo, a não ser no aditivo de desconto.
 */
export function descontoDoAditivo(itens: { id: string; servico: string; valor: number }[], m: { alterar: { item_id: string; valor_centavos: number }[]; encerrar: string[]; incluir: { servico: string; valor_centavos: number }[] }, tipo: string): { base: Centavos; desconto: Centavos } {
  const antes = new Map<string, Centavos>()
  const depois = new Map<string, Centavos>()
  const mais = (x: Map<string, Centavos>, s: string, v: Centavos) => x.set(s, (x.get(s) ?? 0) + v)
  for (const i of itens) {
    mais(antes, i.servico, deReais(i.valor))
    if (!m.encerrar.includes(i.id)) mais(depois, i.servico, m.alterar.find((x) => x.item_id === i.id)?.valor_centavos ?? deReais(i.valor))
  }
  for (const i of m.incluir) mais(depois, i.servico, i.valor_centavos)
  return { base: somar(antes.values()), desconto: somar([...antes].map(([s, v]) => (depois.has(s) || tipo === 'desconto' ? Math.max(0, v - (depois.get(s) ?? 0)) : 0))) }
}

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
export const CATEGORIA_COBRANCA = 'cobranca_honorarios'
export const canalDe = (c: string | null | undefined) => (['whatsapp', 'email', 'chat_app'].includes(c ?? '') ? c! : 'whatsapp')

/** O texto do passo, com os campos da política. O boleto e o Pix entram só no envio (`comDadosParaPagar`). */
export function textoDoPasso(o: { texto: string; contato: string; competencia: string; vencimento: string }) {
  const campos: Record<string, string> = { contato: o.contato, competencia: `${o.competencia.slice(5, 7)}/${o.competencia.slice(0, 4)}`, vencimento: dataCurta(o.vencimento) }
  return o.texto.replace(/\{\{(\w+)\}\}/g, (_t, k: string) => campos[k] ?? '')
}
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
  recebimentos: { id: string; /** Os ids como a fonte escreve (do pagamento no provedor e do Pix). */ ids: string[]; cobranca_id: string | null; cliente_nome: string; documento: string | null; bruto: Centavos; liquido: Centavos; pago_em: string }[]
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

/** O mesmo dinheiro visto de dois lados: valor cheio ou líquido da tarifa, e o banco credita até dez dias depois. */
export const mesmoDinheiro = (r: { bruto: Centavos; liquido: Centavos; pago_em: string }, l: { valor: Centavos; data: string }) => {
  const d = diasEntre(r.pago_em, l.data)
  return (l.valor === r.bruto || l.valor === r.liquido) && d >= -2 && d <= 10
}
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
    const doCliente = (c: { documento: string | null; cliente_nome: string }) => (!!c.documento && citaDocumento(l.descricao, c.documento)) || nomesBatem(l.descricao, c.cliente_nome)
    const r = b.recebimentos.find((x) => (l.valor === x.bruto || l.valor === x.liquido) && x.ids.some((id) => citaId(l, id)))
    if (r) return { situacao: 'conciliado', vinculo: { tipo: 'cobranca', id: r.cobranca_id }, categoria: 'Honorários mensais', recebimento_id: r.id }
    // O provedor já avisou deste dinheiro: o par é o que ele pagou, nunca a cobrança seguinte de mesmo valor.
    const jaEntrou = b.recebimentos.filter((x) => mesmoDinheiro(x, l) && doCliente(x)).sort((x, y) => Math.abs(diasEntre(x.pago_em, l.data)) - Math.abs(diasEntre(y.pago_em, l.data)))[0]
    if (jaEntrou && !jaEntrou.cobranca_id) return { situacao: 'nao_conciliado', vinculo: null, divergencia: 'este dinheiro já entrou sem cobrança: escolha a cobrança dele', recebimento_id: jaEntrou.id }
    if (jaEntrou) return { situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: jaEntrou.cobranca_id }, sugestao: 'Honorários mensais', confianca: 'alta', recebimento_id: jaEntrou.id }
    const doPagador = b.cobrancas.filter(doCliente)
    const exatas = doPagador.filter((c) => c.valor === l.valor).sort((x, y) => Math.abs(diasEntre(x.vencimento, l.data)) - Math.abs(diasEntre(y.vencimento, l.data)))
    if (exatas.length) return { situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: exatas[0]!.id }, sugestao: 'Honorários mensais', confianca: exatas.length === 1 ? 'alta' : 'baixa' }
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
  return { situacao: 'nao_conciliado', vinculo: null, divergencia: l.valor > 0 ? 'pagador desconhecido' : null }
}
