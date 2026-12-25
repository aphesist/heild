import { fiscalS03, perfilS03, type DeclaracaoS03 } from '@/dados/painel-s03'
import type { Cliente } from '@/dados/tipos'
import { emAtendimento } from '@/lib/carteira'
import { faltam } from '@/lib/plural'
import type { EstadoFiscal } from './estado'

/**
 * O que impede transmitir a declaração agora. É uma conta só, para o botão do cliente, o lote da carteira e o efeito da
 * aprovação: entre o pedido e o "sim" a conferência pode ter sido reaberta, o conector pode ter caído e a declaração pode ter
 * saído por outro cartão.
 */
export const impedimento = (d: DeclaracaoS03, e: EstadoFiscal, conector?: string) => ({
  recibo: e.transmitidas[d.id]?.recibo ?? d.recibo,
  conferencia: e.conferido ? undefined : 'conferência FIS-004',
  falta: d.falta,
  parado: d.parado ?? conector,
})

/** O porquê numa frase ("faltam …", "Integra Contador fora do ar"); vazio quando pode sair. */
export const porQueNaoSai = (cliente: Cliente | undefined, declId: string, e: EstadoFiscal, conector?: string): string => {
  const d = cliente && fiscalS03(perfilS03(cliente)).declaracoes.find((x) => x.id === declId)
  if (!cliente || !d) return 'a declaração não está mais no mês do cliente'
  if (!emAtendimento(cliente)) return cliente.situacao === 'encerrado' ? 'o cliente encerrou com o escritório' : 'a rotina deste cliente ainda não começou'
  const i = impedimento(d, e, conector)
  if (i.recibo) return `já transmitida, recibo ${i.recibo}`
  return [i.falta && faltam(i.falta), i.parado, i.conferencia && faltam(i.conferencia)].filter(Boolean).join(' · ')
}
