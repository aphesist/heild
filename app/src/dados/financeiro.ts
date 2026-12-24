import { moldesDe, type Contratado } from '@/nucleo/semente/s07'
import { mesesExtenso, rotuloCompetencia } from '@/telas/financeiro/dominio'
import { clientes } from './exemplo'
import { custoHora, custoHoraPacoteBpo } from './timesheet'

/**
 * Dados de exemplo do Financeiro do escritório que não são registro (caixa
 * projetado, DRE, comissões). Fatura, contrato, régua e recebimento não moram
 * aqui: saem da semente do Financeiro (`nucleo/semente/s07.ts`), e quem mostra
 * fatura fora de lá usa `telas/financeiro/faturas.ts`.
 */

/** Os contratos da semente, para os outros dados de exemplo (Arquivos e o contrato do Societário). */
export const contratosDe = (contratado: Contratado) =>
  moldesDe(contratado).map((m) => ({
    clienteId: m.cliente,
    cliente: clientes.find((c) => c.id === m.cliente)?.nome ?? m.cliente,
    total: m.itens.reduce((s, i) => s + i[2], 0),
    vencimentoDia: m.dia,
    indice: m.indice,
    dataBase: mesesExtenso[m.base - 1],
    versao: m.versao,
    vigenteDesde: rotuloCompetencia(m.desde),
  }))
export const contratos = contratosDe('contabil_bpo')

/** Códigos da lista de serviços (LC 116) e ISS de cada serviço do escritório. */
export const tributacaoServico = {
  contabil: { codigo: '17.19', nome: 'Contabilidade', iss: '2%' },
  bpo: { codigo: '17.02', nome: 'Apoio administrativo (BPO financeiro)', iss: '5%' },
}

/* ---------- Caixa ---------- */

export const mesesCaixa = ['jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez', 'jan', 'fev', 'mar', 'abr', 'mai']
/** Índice do primeiro mês projetado. */
export const inicioProjecao = 5
/** Em milhares. A parte do BPO cresceu em setembro (três empresas novas) e outubro (a Clínica); não tem 13º. */
const caixaBpo = { entradas: [3, 3, 3, 8, 9, 9, 9, 9, 9, 9, 9, 9], saidas: [2, 2, 2, 5, 6, 6, 8, 6, 6, 6, 6, 6] }
const caixaCompleto = {
  entradas: [182, 186, 188, 190, 193, 201, 264, 196, 199, 214, 206, 208],
  saidas: [151, 149, 156, 158, 161, 163, 214, 170, 166, 168, 171, 169],
}
const marcosContabil = [
  { mes: 6, texto: '13º dos clientes entra; 13º e férias da equipe saem' },
  { mes: 9, texto: 'reajustes de março (38 contratos)' },
]
export function fluxoCaixaDe(contratado: Contratado) {
  if (contratado === 'so_bpo') return { ...caixaBpo, marcos: [{ mes: 6, texto: '13º da equipe sai' }] }
  const semBpo = (serie: number[], bpo: number[]) => (contratado === 'so_contabil' ? serie.map((v, i) => v - bpo[i]) : serie)
  return { entradas: semBpo(caixaCompleto.entradas, caixaBpo.entradas), saidas: semBpo(caixaCompleto.saidas, caixaBpo.saidas), marcos: marcosContabil }
}

export type SituacaoConta = 'a_aprovar' | 'aprovada' | 'paga' | 'agendada'
export interface ContaPagar {
  id: string
  fornecedor: string
  categoria: string
  valor: number
  vencimento: string
  origem: 'DDA' | 'e-mail' | 'manual' | 'recorrente' | 'WhatsApp'
  situacao: SituacaoConta
  alcada?: string
  /** Alerta do integrante: possível duplicidade ou fornecedor novo (09, 6.1). */
  alerta?: string
  /** Código de barras ou chave Pix lidos na captura. */
  codigo?: string
}

/**
 * Titular do componente financeiro (DA-02.1; 09, 10.6): o mesmo componente de
 * contas a pagar, conciliação, caixa e DRE serve ao escritório e, no BPO, a cada
 * empresa cliente. A tela mostra de quem é o dinheiro.
 */
export type Titular = { tipo: 'escritorio'; nome: string } | { tipo: 'empresa'; clienteId: string; nome: string }

/* ---------- Resultado ---------- */

export interface LinhaDre {
  centro: string
  receita: number
  pessoal: number
  operacao: number
  rateio: number
  horas: number
}

const dreContabil: LinhaDre[] = [
  { centro: 'Contábil', receita: 78_400, pessoal: 41_200, operacao: 5_100, rateio: 13_900, horas: 412 },
  { centro: 'Fiscal', receita: 56_900, pessoal: 30_800, operacao: 6_300, rateio: 10_400, horas: 338 },
  { centro: 'DP', receita: 41_300, pessoal: 26_900, operacao: 2_800, rateio: 8_100, horas: 296 },
  { centro: 'Societário', receita: 9_800, pessoal: 4_900, operacao: 1_400, rateio: 1_900, horas: 58 },
  { centro: 'Consultoria', receita: 7_600, pessoal: 2_600, operacao: 300, rateio: 1_200, horas: 31 },
]
/** A receita é a soma dos itens de BPO dos seis contratos; as horas, as do Timesheet. */
const dreBpo: LinhaDre = { centro: 'BPO financeiro', receita: 9_220, pessoal: 3_450, operacao: 750, rateio: 1_750, horas: 25 }
const dreAtendimento: LinhaDre = { centro: 'Atendimento', receita: 4_400, pessoal: 7_300, operacao: 1_900, rateio: 1_500, horas: 84 }

/** Os gastos do escritório só de BPO, com a capacidade da equipe dele no mês. */
const custoHoraSoBpo = {
  valor: custoHoraPacoteBpo,
  mes: 'outubro',
  gastos: [
    { nome: 'Folha e encargos', valor: 3_450 },
    { nome: 'Aluguel', valor: 1_200 },
    { nome: 'Sistemas e assinaturas', valor: 620 },
    { nome: 'Impostos do escritório', valor: 550 },
    { nome: 'Outros', valor: 130 },
  ],
  horasProdutivas: 70,
}

/** O Resultado do que o escritório contratou: sem o pacote, não há centro de custo, receita nem comissão dele. */
export function resultadoDe(contratado: Contratado) {
  const soBpo = contratado === 'so_bpo'
  const comBpo = contratado !== 'so_contabil'
  const dre = soBpo ? [dreBpo] : [...dreContabil, ...(comBpo ? [dreBpo] : []), dreAtendimento]
  const soma = (k: 'receita' | 'pessoal' | 'operacao') => dre.reduce((s, l) => s + l[k], 0)
  const orcado = (contabil: number, bpo: number) => (soBpo ? bpo : contabil + (comBpo ? bpo : 0))
  return {
    dre,
    custoHora: soBpo ? custoHoraSoBpo : custoHora,
    /** Quem entrou e saiu no mês, e a variação da receita. */
    movimento: soBpo ? { mrrVar: 15, entradas: 1, saidas: 0 } : { mrrVar: 2.1, entradas: 4, saidas: 1 },
    orcamento: [
      { nome: 'Receita', orcado: orcado(196_000, 9_000), realizado: soma('receita') },
      { nome: 'Pessoal', orcado: orcado(112_000, 3_400), realizado: soma('pessoal') },
      { nome: 'Software e APIs', orcado: orcado(16_500, 700), realizado: soma('operacao') },
      { nome: 'Ocupação', orcado: soBpo ? 1_200 : 12_000, realizado: soBpo ? 1_200 : 11_640 },
      { nome: 'Tributos próprios', orcado: soBpo ? 550 : 11_000, realizado: soBpo ? 550 : 11_480 },
    ],
    custosVariaveis: soBpo
      ? [
          { cliente: 'Mercado Bom Preço Ltda', itens: 'Open Finance de 2 contas · WhatsApp 120 msgs', valor: 58, decisao: 'absorver' as const },
          { cliente: 'Padaria Pão Quente ME', itens: 'WhatsApp 340 msgs', valor: 31, decisao: 'repassar' as const },
        ]
      : [
          { cliente: 'Transportes Rota Sul S.A.', itens: 'Integra Contador 96 consultas · WhatsApp 210 msgs · certidões 9', valor: 210, decisao: 'absorver' as const },
          { cliente: 'Metalúrgica Andrade Ltda', itens: 'Integra 41 · Junta 1 ato · WhatsApp 120', valor: 96, decisao: 'absorver' as const },
          { cliente: 'Padaria Pão Quente ME', itens: 'Integra 18 · WhatsApp 340 msgs', valor: 40, decisao: 'repassar' as const },
        ],
    socios: [
      { nome: 'Fernanda Lima', participacao: 60, proLabore: soBpo ? 1_800 : 12_000 },
      { nome: 'João Pereira', participacao: 40, proLabore: soBpo ? 1_200 : 9_000 },
    ],
    comissoes: soBpo
      ? [{ pessoa: 'Bruno Costa', base: 'contrato novo da Clínica Sorriso: BPO de R$ 1.200', regra: '50% do 1º honorário', valor: 600 }]
      : [
          { pessoa: 'Bruno Costa', base: 'contrato novo da Clínica Sorriso: honorário contábil de R$ 3.900', regra: '50% do 1º honorário', valor: 1_950 },
          { pessoa: 'Sindicato da Indústria', base: 'indicação da Metalúrgica Andrade', regra: '5% ao mês por 12 meses', valor: 375 },
          { pessoa: 'Equipe (PLR)', base: 'provisão do 2º semestre: retenção 98%, captura 91%', regra: '1/6 do PLR previsto', valor: 2_400 },
        ],
  }
}
