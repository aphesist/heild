import { procedimentosDosIntegrantes } from '@heild/integrantes'
import type { Alvo, ErroAprovacao } from '@heild/dominio'
import type { BancoServidor } from './banco-servidor.ts'

/**
 * O setor e o cliente da ação que acabou de rodar em `bs` (ou que parou pedindo aprovação): os que o
 * repositório deu ao `autorizar` e gravaria no evento. O cliente que a própria ação cria ainda não existe, e não conta.
 */
export function alvoDaAcao(bs: BancoServidor, ferramenta: string, parou?: ErroAprovacao | null): Alvo {
  const eventos = bs.escritas.flatMap((e) => (e.tabela === 'evento' && e.linha ? [e.linha as unknown as Alvo & { ferramenta: string }] : []))
  const { setor_id, cliente_id }: Alvo = parou?.alvo ?? eventos.find((e) => e.ferramenta === ferramenta) ?? eventos[0] ?? {}
  // O pedido de processo não grava o setor no evento: vale o do procedimento.
  const setor = setor_id ?? procedimentosDosIntegrantes.find((x) => x.operacao === ferramenta)?.setor
  const novo = parou ? parou.registro?.tabela === 'cliente' && parou.registro.id === cliente_id : bs.escritas.some((e) => e.tabela === 'cliente' && e.id === cliente_id)
  return { ...(setor ? { setor_id: setor } : {}), ...(cliente_id && !(novo && !bs.antes('cliente', cliente_id)) ? { cliente_id } : {}) }
}
