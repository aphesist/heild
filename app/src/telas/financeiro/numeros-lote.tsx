import { useTabela } from '@/nucleo/react'
import { loteDoCartao, numerosDoLote } from './cartoes'
import { dinheiro } from '@/lib/numeros'
import { comMilhar } from '@/lib/plural'

/** Desenha de novo quando muda algo de que a conta do lote depende: um cliente que encerra, um contrato, um extra, uma cobrança. */
function useDependeDoLote() {
  useTabela('lote_faturamento')
  useTabela('cliente')
  useTabela('contrato_honorarios')
  useTabela('item_contrato')
  useTabela('servico_avulso')
  useTabela('despesa_adiantada')
  useTabela('cobranca')
}

/** O cartão do lote guarda o número de quando foi preparado; na tela vale o que a aprovação leva agora. */
export function ValorDoLote({ cartao, rotulo, valor }: { cartao: string; rotulo: string; valor: string }) {
  useDependeDoLote()
  const lote = loteDoCartao(cartao)
  if (!lote || (rotulo !== 'Clientes' && rotulo !== 'Total')) return valor
  const n = numerosDoLote(lote)
  return rotulo === 'Clientes' ? comMilhar(n.quantidade) : dinheiro(n.total)
}
