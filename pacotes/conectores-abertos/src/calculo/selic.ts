import { fimDoMes, serie } from '../fontes/bcb.ts'
import { diasEntre, hojeEmBrasilia, mesDe, somarDias, somarMeses } from '../nucleo/datas.ts'
import { Decimal } from '../nucleo/decimal.ts'
import { ErroFonte } from '../nucleo/erro.ts'
import type { Fonte, Procedencia } from '../nucleo/fonte.ts'
import { Calendario } from './calendario.ts'
import { exigirAtual } from './procedencia.ts'

const nomeDoMes = (c: string) => `${c.slice(5)}/${c.slice(0, 4)}`

/** Os fatores de um índice mensal entre duas competências; falta de um mês é erro, nunca zero. */
export async function mensais(fonte: Fonte, indice: 'selic_mensal' | 'ipca' | 'inpc' | 'igpm', de: string, ate: string) {
  if (ate < de) return { meses: [] as { competencia: string; taxa: string }[], procedencias: [] as Procedencia[] }
  // O SGS publica a Selic do mês corrente parcial: mês só vale depois de encerrado.
  if (indice === 'selic_mensal' && ate >= mesDe(hojeEmBrasilia(fonte.agora())))
    throw new ErroFonte('DADO_NAO_PUBLICADO', `A Selic de ${nomeDoMes(ate)} ainda não fechou.`, fonte.nome)
  const r = await serie(fonte, indice, `${de}-01`, `${ate}-01`)
  exigirAtual(r.procedencias)
  const por = new Map(r.pontos.map((p) => [p.data.slice(0, 7), p.valor]))
  const meses: { competencia: string; taxa: string }[] = []
  for (let c = de; c <= ate; c = somarMeses(c, 1)) {
    const taxa = por.get(c)
    if (taxa === undefined) throw new ErroFonte('DADO_NAO_PUBLICADO', `O índice de ${nomeDoMes(c)} ainda não foi publicado.`, fonte.nome)
    // Segunda trava contra o parcial: a leitura tem de ser posterior ao fim da competência.
    if (indice === 'selic_mensal' && Date.parse(r.lidoEm.get(Number(c.slice(0, 4)))!) < fimDoMes(c))
      throw new ErroFonte('INDISPONIVEL', `A Selic de ${nomeDoMes(c)} que tenho foi lida antes de o mês fechar.`, fonte.nome)
    meses.push({ competencia: c, taxa })
  }
  const procedencias = [...r.procedencias]
  if (indice === 'selic_mensal') for (const m of meses) procedencias.push(...(await conferirComADiaria(fonte, m)))
  return { meses, procedencias }
}

/** Por quanto tempo depois de encerrado o mês publicado ainda é conferido contra a série diária. */
const CONFERIR_ATE_MS = 40 * 86_400_000

/**
 * O relógio não basta: logo depois da virada a fonte ainda pode ter o mês pela metade. O mensal
 * recém-fechado tem de ser a composição das diárias (nos 371 meses de 1996 a 11/2026, é).
 */
async function conferirComADiaria(fonte: Fonte, m: { competencia: string; taxa: string }) {
  if (fonte.agora().getTime() - fimDoMes(m.competencia) >= CONFERIR_ATE_MS) return []
  const r = await fatorDiario(fonte, `${m.competencia}-01`, `${somarMeses(m.competencia, 1)}-01`)
  const composta = r.fator.menos(Decimal.um).vezes(Decimal.de(100)).fixo(2)
  if (composta !== Decimal.de(m.taxa).fixo(2))
    throw new ErroFonte('DADO_NAO_PUBLICADO', `A Selic de ${nomeDoMes(m.competencia)} publicada (${m.taxa}%) não bate com a das diárias (${composta}%): o mês ainda não está fechado na fonte.`, fonte.nome)
  return r.procedencias
}

/**
 * Selic diária composta, de `de` (inclusive) a `ate` (exclusive), como a Calculadora do Cidadão.
 * Todo dia útil do período tem de estar na série: buraco é erro, nunca um fator menor.
 */
export async function fatorDiario(fonte: Fonte, de: string, ate: string) {
  if (ate < de) throw new ErroFonte('ENTRADA_INVALIDA', 'A data final vem antes da inicial.', fonte.nome)
  if (de < '1996-01-01') throw new ErroFonte('ENTRADA_INVALIDA', 'A Selic diária é calculada a partir de 1996.', fonte.nome)
  if (diasEntre(de, ate) === 0) return { fator: Decimal.um, dias: 0, procedencias: [] as Procedencia[] }
  const r = await serie(fonte, 'selic_diaria', de, somarDias(ate, -1))
  exigirAtual(r.procedencias)
  const publicados = new Set(r.pontos.map((p) => p.data))
  const calendario = new Calendario('selic')
  for (let d = de; d < ate; d = somarDias(d, 1))
    if (calendario.util(d) && !publicados.has(d)) throw new ErroFonte('DADO_NAO_PUBLICADO', `Falta a Selic diária de ${d.split('-').reverse().join('/')}; não calculo com o período incompleto.`, fonte.nome)
  let fator = Decimal.um
  for (const p of r.pontos) fator = fator.vezes(Decimal.de(p.valor).comoFator())
  return { fator, dias: r.pontos.length, procedencias: r.procedencias }
}

/**
 * Juros de mora federais (Lei 9.430/1996, arts. 5º §3º e 61 §3º): soma simples da Selic mensal
 * do mês seguinte ao do vencimento até o mês anterior ao do pagamento, mais 1% no mês do
 * pagamento. Pago no próprio mês do vencimento, não há juros.
 */
export async function jurosDeMora(fonte: Fonte, vencimento: string, pagamento: string) {
  const mv = mesDe(vencimento)
  const mp = mesDe(pagamento)
  if (mp <= mv) return { percentual: Decimal.zero, meses: [] as { competencia: string; taxa: string }[], um_por_cento_no_mes: null as string | null, procedencias: [] as Procedencia[] }
  const r = await mensais(fonte, 'selic_mensal', somarMeses(mv, 1), somarMeses(mp, -1))
  const percentual = r.meses.reduce((s, m) => s.mais(Decimal.de(m.taxa)), Decimal.um)
  return { percentual, meses: r.meses, um_por_cento_no_mes: mp, procedencias: r.procedencias }
}
