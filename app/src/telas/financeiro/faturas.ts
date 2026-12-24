import { useEffect, useMemo } from 'react'
import type { Cobranca, Parcela, PoliticaFinanceira, Recebimento } from '@/nucleo/modelo/financeiro'
import { useTabela } from '@/nucleo/react'
import { garantirSementeS07 } from './dados'
import { atualizarValor, centavos, dataCurta, diasDeAtraso, faltaNaContestacao, HOJE, itensVigentes, rotuloCompetencia, situacaoDaCobranca, somaItens, somarDias, type SituacaoTela } from './dominio'

/*
 * As faturas e o contrato de um cliente para quem está fora do Financeiro (o
 * app do cliente, a ficha do cliente e a da tarefa). Saem da mesma `cobranca`
 * que as abas do Financeiro mostram: valor, vencimento, situação e notas não
 * têm cópia. `scripts/fatura-unica.cjs` prova que os dois lados batem.
 */

export interface FaturaDoCliente {
  id: string
  numero: string
  /** `nov/26`. */
  competencia: string
  valor: number
  /** `20/11`. */
  vencimento: string
  /** `2026-11-20`. */
  venceEm: string
  situacao: SituacaoTela
  /** O cliente disse que pagou e o extrato ainda não confirmou. */
  informada: boolean
  diasAtraso: number
  pagaEm: string | null
  linhas: { id: string; descricao: string; valor: number; nota?: string }[]
  parcelas: Parcela[]
  /** O que falta pagar agora: a fatura toda, a próxima parcela do acordo ou o resto. */
  aPagar: { valor: number; vencimento: string; parcela?: string; parcelaId?: string } | null
  /** O que o cliente contestou, enquanto falta a resposta da gestão ou o desfecho. */
  contestacao: { em: string; motivo: string; falta: 'resposta' | 'desfecho' } | null
}

/** O cliente não vê a fatura que não saiu, a trocada por outra nem a baixa interna. */
const FORA_DO_APP = new Set<SituacaoTela>(['rascunho', 'aguardando_aprovacao', 'substituida', 'baixada_perda'])
export const visivelNoApp = (f: FaturaDoCliente) => !FORA_DO_APP.has(f.situacao)
export const faturaAberta = (f: FaturaDoCliente) => visivelNoApp(f) && f.situacao !== 'paga' && f.situacao !== 'cancelada'

/** 2ª via (FIN-010) com vencimento em 3 dias: multa e juros da política, pelo mesmo motor da 2ª via do Financeiro. */
export function segundaVia(f: FaturaDoCliente, politica?: PoliticaFinanceira) {
  const pagarEm = somarDias(HOJE, 3)
  return { ...atualizarValor(f.valor, f.venceEm, pagarEm, politica ?? { juros_mes: 1, multa: 2 }), vencimento: dataCurta(pagarEm) }
}

/** A data depois de `n` dias úteis (sem feriados). */
export function depoisDeUteis(n: number, de = HOJE) {
  let d = de
  for (let faltam = n; faltam > 0; ) {
    d = somarDias(d, 1)
    if (![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) faltam--
  }
  return d
}

function oQueFalta(c: Cobranca, parcelas: Parcela[], recebidos: Recebimento[]): FaturaDoCliente['aPagar'] {
  if (c.situacao === 'em_acordo') {
    const p = parcelas.find((x) => x.situacao === 'aberta' || x.situacao === 'aguardando_confirmacao')
    return p ? { valor: p.valor, vencimento: dataCurta(p.vencimento), parcela: `${p.numero}ª parcela do acordo`, parcelaId: p.id } : null
  }
  if (c.situacao === 'paga_parcial') return { valor: Math.max(0, centavos(c.valor - recebidos.reduce((s, r) => s + r.valor, 0))), vencimento: dataCurta(c.vencimento), parcela: 'o que falta' }
  return c.situacao === 'emitida' ? { valor: c.valor, vencimento: dataCurta(c.vencimento) } : null
}

/** As faturas de um cliente, a mais nova primeiro, com o contrato e a política. */
export function useFaturas(clienteId?: string | null) {
  useEffect(garantirSementeS07, [])
  const cobrancas = useTabela('cobranca')
  const tParcelas = useTabela('parcela')
  const notas = useTabela('nota_servico_escritorio')
  const recebimentos = useTabela('recebimento')
  const contratos = useTabela('contrato_honorarios')
  const itens = useTabela('item_contrato')
  const politica = useTabela('politica_financeira')[0] as PoliticaFinanceira | undefined
  return useMemo(() => {
    const faturas = cobrancas
      .filter((c) => c.cliente_id === clienteId && !c.arquivado_em)
      .sort((a, b) => b.competencia.localeCompare(a.competencia) || a.vencimento.localeCompare(b.vencimento))
      .map((c): FaturaDoCliente => {
        const parcelas = tParcelas.filter((p) => p.cobranca_id === c.id).sort((a, b) => a.numero - b.numero)
        const rec = recebimentos.filter((r) => r.cobranca_id === c.id)
        const informada = rec.some((r) => r.situacao === 'informado')
        const falta = faltaNaContestacao(c)
        const nota = (codigo?: string) => notas.find((n) => n.cobranca_id === c.id && n.codigo === codigo && n.situacao === 'emitida')?.numero
        return {
          id: c.id,
          numero: c.numero,
          competencia: rotuloCompetencia(c.competencia),
          valor: c.valor,
          vencimento: dataCurta(c.vencimento),
          venceEm: c.vencimento,
          situacao: situacaoDaCobranca(c, HOJE, informada),
          informada,
          diasAtraso: diasDeAtraso(c),
          pagaEm: c.paga_em ? dataCurta(c.paga_em) : null,
          linhas: c.linhas.map((l) => ({ id: l.id, descricao: l.descricao, valor: l.valor, nota: l.codigo ? nota(l.codigo) : undefined })),
          parcelas,
          aPagar: oQueFalta(c, parcelas, rec.filter((r) => r.situacao === 'confirmado')),
          contestacao: c.contestacao && falta ? { em: dataCurta(c.contestacao.em), motivo: c.contestacao.motivo, falta } : null,
        }
      })
    const ct = contratos.find((c) => c.cliente_id === clienteId && !c.arquivado_em && c.situacao !== 'cancelado' && c.situacao !== 'encerrado')
    const vigentes = ct ? itensVigentes(itens, ct.id) : []
    return { faturas, contrato: ct ? { ...ct, itens: vigentes, total: somaItens(vigentes) } : undefined, politica }
  }, [cobrancas, tParcelas, notas, recebimentos, contratos, itens, politica, clienteId])
}
