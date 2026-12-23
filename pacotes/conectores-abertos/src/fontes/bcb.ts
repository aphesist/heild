import { z } from 'zod'
import { Calendario } from '../calculo/calendario.ts'
import { hojeEmBrasilia, mesDe, somarDias, somarMeses } from '../nucleo/datas.ts'
import { jsonComNumerosEmTexto } from '../nucleo/decimal.ts'
import { ErroFonte } from '../nucleo/erro.ts'
import { DIA, HORA, type Fonte, type Procedencia } from '../nucleo/fonte.ts'

/** Banco Central: séries do SGS e a PTAX (Olinda). Públicas e sem cadastro. */

export const SERIES = {
  selic_meta: { codigo: 432, diaria: true, unidade: '% a.a.' },
  selic_diaria: { codigo: 11, diaria: true, unidade: '% a.d.' },
  selic_mensal: { codigo: 4390, diaria: false, unidade: '% no mês' },
  ipca: { codigo: 433, diaria: false, unidade: '% no mês' },
  inpc: { codigo: 188, diaria: false, unidade: '% no mês' },
  igpm: { codigo: 189, diaria: false, unidade: '% no mês' },
} as const
export type Indice = keyof typeof SERIES

const PontoBruto = z.object({ data: z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/), valor: z.string().regex(/^-?\d+(\.\d+)?$/) })
const Pontos = z.array(z.object({ data: z.string(), valor: z.string() }))
export type Ponto = { data: string; valor: string }

const isoDe = (br: string) => `${br.slice(6)}-${br.slice(3, 5)}-${br.slice(0, 2)}`

/** O instante em que o mês `competencia` (AAAA-MM) termina em Brasília. */
export const fimDoMes = (competencia: string) => Date.parse(`${somarMeses(competencia, 1)}-01T00:00:00-03:00`)

/**
 * O SGS responde "sem valores no período" como erro 404. No ano corrente (ou futuro) é lista
 * vazia; num ano passado é falha da fonte, porque há valor para ele.
 */
async function ano(fonte: Fonte, indice: Indice, ano: number): Promise<{ pontos: Ponto[]; procedencia: Procedencia }> {
  const { codigo } = SERIES[indice]
  const hoje = hojeEmBrasilia(fonte.agora())
  // Ano encerrado há mais de um mês quase não muda (só revisão de índice).
  const fechado = hoje > `${ano + 1}-01-31`
  try {
    const r = await fonte.obter({
      chave: `sgs:${codigo}:${ano}`,
      pedido: { url: `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${codigo}/dados?formato=json&dataInicial=01/01/${ano}&dataFinal=31/12/${ano}` },
      interpretar: (corpo) => z.array(PontoBruto).parse(JSON.parse(corpo)).map((p) => ({ data: isoDe(p.data), valor: p.valor })),
      esquema: Pontos,
      validadeMs: () => {
        const base = fechado ? 30 * DIA : SERIES[indice].diaria ? 3 * HORA : 12 * HORA
        // A Selic do mês corrente vem parcial: o que foi lido neste mês vence quando ele acaba.
        return indice === 'selic_mensal' ? Math.min(base, fimDoMes(mesDe(hojeEmBrasilia(fonte.agora()))) - fonte.agora().getTime()) : base
      },
    })
    return { pontos: r.valor, procedencia: r.procedencia }
  } catch (e) {
    if (!(e instanceof ErroFonte) || e.codigo !== 'NAO_ENCONTRADO') throw e
    if (ano >= Number(hoje.slice(0, 4))) return { pontos: [], procedencia: { fonte: fonte.nome, obtido_em: fonte.agora().toISOString(), degradado: null } }
    throw new ErroFonte('INDISPONIVEL', `O Banco Central não devolveu os dados de ${ano}.`, fonte.nome)
  }
}

/** Pontos da série entre `de` e `ate` (inclusive). Nas mensais, a data é o primeiro dia do mês. */
export async function serie(fonte: Fonte, indice: Indice, de: string, ate: string): Promise<{ pontos: Ponto[]; procedencias: Procedencia[]; lidoEm: Map<number, string> }> {
  const primeiro = Number(de.slice(0, 4))
  const ultimo = Number(ate.slice(0, 4))
  if (ultimo - primeiro > 30 || primeiro < 1980) throw new ErroFonte('ENTRADA_INVALIDA', 'Período grande demais para a série (até 30 anos, a partir de 1980).', fonte.nome)
  const pontos: Ponto[] = []
  const procedencias: Procedencia[] = []
  const lidoEm = new Map<number, string>()
  for (let a = primeiro; a <= ultimo; a++) {
    const r = await ano(fonte, indice, a)
    pontos.push(...r.pontos.filter((p) => p.data >= de && p.data <= ate))
    procedencias.push(r.procedencia)
    lidoEm.set(a, r.procedencia.obtido_em)
  }
  return { pontos, procedencias, lidoEm }
}

const Cotacao = z.object({ cotacaoCompra: z.string(), cotacaoVenda: z.string(), dataHoraCotacao: z.string().min(10), tipoBoletim: z.string() })
const Ptax = z.object({ value: z.array(Cotacao) })

export interface CotacaoFechamento {
  data_da_cotacao: string
  compra: string
  venda: string
}

/** Não há dia útil depois de `cotacao` até `data`: só assim a cotação anterior vale para `data`. */
function cobre(cotacao: string, data: string) {
  const calendario = new Calendario('selic')
  for (let d = somarDias(cotacao, 1); d <= data; d = somarDias(d, 1)) if (calendario.util(d)) return false
  return true
}

/**
 * A PTAX de fechamento de `data`, ou a anterior quando `data` não é dia útil. Dia útil ainda sem
 * fechamento é erro, nunca a cotação da véspera.
 */
export async function ptax(fonte: Fonte, moeda: string, data: string): Promise<{ cotacao: CotacaoFechamento; procedencia: Procedencia }> {
  const hoje = hojeEmBrasilia(fonte.agora())
  if (data > hoje) throw new ErroFonte('DADO_NAO_PUBLICADO', 'Não há cotação para data futura.', fonte.nome)
  const mdy = (d: string) => `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}`
  const url =
    'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@m,dataInicial=@di,dataFinalCotacao=@df)' +
    `?@m='${moeda}'&@di='${mdy(somarDias(data, -12))}'&@df='${mdy(data)}'&$format=json`
  const r = await fonte.obter({
    chave: `ptax:${moeda}:${data}`,
    pedido: { url },
    interpretar: (corpo) => {
      const v = Ptax.parse(jsonComNumerosEmTexto(corpo))
      return { value: v.value.filter((c) => c.tipoBoletim.startsWith('Fechamento')) }
    },
    esquema: Ptax,
    // Cotação que cobre a data não muda; a que ainda falta é buscada de novo em minutos.
    validadeMs: (v) => (v.value.some((c) => cobre(c.dataHoraCotacao.slice(0, 10), data)) ? 30 * DIA : HORA / 6),
  })
  const ultima = [...r.valor.value].sort((a, b) => a.dataHoraCotacao.localeCompare(b.dataHoraCotacao)).at(-1)
  if (!ultima) throw new ErroFonte('NAO_ENCONTRADO', `O Banco Central não tem cotação de ${moeda} perto dessa data.`, fonte.nome)
  if (!cobre(ultima.dataHoraCotacao.slice(0, 10), data))
    throw new ErroFonte('DADO_NAO_PUBLICADO', `O fechamento de ${moeda} de ${data.split('-').reverse().join('/')} ainda não foi publicado.`, fonte.nome)
  return { cotacao: { data_da_cotacao: ultima.dataHoraCotacao.slice(0, 10), compra: ultima.cotacaoCompra, venda: ultima.cotacaoVenda }, procedencia: r.procedencia }
}
