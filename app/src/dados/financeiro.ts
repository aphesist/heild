import { moldes } from '@/nucleo/semente/s07'
import { mesesExtenso, rotuloCompetencia } from '@/telas/financeiro/dominio'
import { clientes } from './exemplo'

/**
 * Dados de exemplo do Financeiro do escritório que não são registro (caixa
 * projetado, DRE, comissões). Fatura, contrato, régua e recebimento não moram
 * aqui: saem da semente do Financeiro (`nucleo/semente/s07.ts`), e quem mostra
 * fatura fora de lá usa `telas/financeiro/faturas.ts`.
 */

/** Os contratos da semente, para os outros dados de exemplo (Arquivos e o contrato do Societário). */
export const contratos = moldes.map((m) => ({
  clienteId: m.cliente,
  cliente: clientes.find((c) => c.id === m.cliente)?.nome ?? m.cliente,
  total: m.itens.reduce((s, i) => s + i[2], 0),
  vencimentoDia: m.dia,
  indice: m.indice,
  dataBase: mesesExtenso[m.base - 1],
  versao: m.versao,
  vigenteDesde: rotuloCompetencia(m.desde),
}))

/** Códigos da lista de serviços (LC 116) e ISS de cada serviço do escritório. */
export const tributacaoServico = {
  contabil: { codigo: '17.19', nome: 'Contabilidade', iss: '2%' },
  bpo: { codigo: '17.02', nome: 'Apoio administrativo (BPO financeiro)', iss: '5%' },
}

/* ---------- Caixa ---------- */

export const mesesCaixa = ['jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez', 'jan', 'fev', 'mar', 'abr', 'mai']
/** Índice do primeiro mês projetado. */
export const inicioProjecao = 5
export const fluxoCaixa = {
  entradas: [182, 186, 188, 190, 193, 201, 264, 196, 199, 214, 206, 208],
  saidas: [151, 149, 156, 158, 161, 163, 214, 170, 166, 168, 171, 169],
  marcos: [
    { mes: 6, texto: '13º dos clientes entra; 13º e férias da equipe saem' },
    { mes: 9, texto: 'reajustes de março (38 contratos)' },
  ],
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

export const indicadores = {
  mrr: 198_400,
  mrrVar: 2.1,
  clientes: 142,
  entradas: 4,
  saidas: 1,
  ticket: 1_397,
  inadimplencia: 1.8,
  margem: 18.6,
}

export interface LinhaDre {
  centro: string
  receita: number
  pessoal: number
  operacao: number
  rateio: number
  horas: number
}

export const dre: LinhaDre[] = [
  { centro: 'Contábil', receita: 78_400, pessoal: 41_200, operacao: 5_100, rateio: 13_900, horas: 412 },
  { centro: 'Fiscal', receita: 56_900, pessoal: 30_800, operacao: 6_300, rateio: 10_400, horas: 338 },
  { centro: 'DP', receita: 41_300, pessoal: 26_900, operacao: 2_800, rateio: 8_100, horas: 296 },
  { centro: 'Societário', receita: 9_800, pessoal: 4_900, operacao: 1_400, rateio: 1_900, horas: 58 },
  { centro: 'Consultoria', receita: 7_600, pessoal: 2_600, operacao: 300, rateio: 1_200, horas: 31 },
  { centro: 'Atendimento', receita: 4_400, pessoal: 7_300, operacao: 1_900, rateio: 1_500, horas: 84 },
]

export const orcamento = [
  { nome: 'Receita', orcado: 196_000, realizado: 198_400 },
  { nome: 'Pessoal', orcado: 112_000, realizado: 113_700 },
  { nome: 'Software e APIs', orcado: 16_500, realizado: 17_800 },
  { nome: 'Ocupação', orcado: 12_000, realizado: 11_640 },
  { nome: 'Tributos próprios', orcado: 11_000, realizado: 11_480 },
]

export const custosVariaveis = [
  { cliente: 'Transportes Rota Sul S.A.', itens: 'Integra Contador 96 consultas · WhatsApp 210 msgs · certidões 9', valor: 210, decisao: 'absorver' as const },
  { cliente: 'Metalúrgica Andrade Ltda', itens: 'Integra 41 · Junta 1 ato · WhatsApp 120', valor: 96, decisao: 'absorver' as const },
  { cliente: 'Padaria Pão Quente ME', itens: 'Integra 18 · WhatsApp 340 msgs', valor: 40, decisao: 'repassar' as const },
]

export const socios = [
  { nome: 'Fernanda Lima', participacao: 60, proLabore: 12_000 },
  { nome: 'João Pereira', participacao: 40, proLabore: 9_000 },
]

export const comissoes = [
  { pessoa: 'Bruno Costa', base: 'contrato novo da Clínica Sorriso: honorário contábil de R$ 3.900', regra: '50% do 1º honorário', valor: 1_950 },
  { pessoa: 'Sindicato da Indústria', base: 'indicação da Metalúrgica Andrade', regra: '5% ao mês por 12 meses', valor: 375 },
  { pessoa: 'Equipe (PLR)', base: 'provisão do 2º semestre: retenção 98%, captura 91%', regra: '1/6 do PLR previsto', valor: 2_400 },
]

