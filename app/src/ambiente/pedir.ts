import { integrantes } from '@/dados/exemplo'
import { fluxoDaTarefa } from '@/dados/simulacao'
import type { Tarefa } from '@/dados/tipos'
import { useAparencia } from '@/hooks/useAparencia'
import { useEnvioDireto } from './envio-direto'
import { destinoDo, type PedidoDestino } from './envios'
import type { Envio } from './envios-registro'
import { useLoja } from './loja'

/** A cobrança de uma tarefa que espera o cliente, pela ficha dela ou pelo cartão no chat. */
export function cobrancaDaTarefa(titulo: string, destino: PedidoDestino, itens: string[] = []): Envio {
  const p = destinoDo(destino)
  return { ...p, texto: `Oi, ${p.nome}! Para seguir com “${titulo}”, ${itens.length ? `ainda precisamos de: ${itens.join(', ')}.` : 'estamos esperando a sua resposta.'} Pode responder por aqui.` }
}

/**
 * "Pedir ao integrante" numa tarefa (demonstração): o integrante padrão do setor
 * começa a fazer, com etapas, e avisa ao terminar. Devolve o nome dele, se já
 * está fazendo esta tarefa e a ação.
 */
export function usePedirIntegrante() {
  const loja = useLoja()
  const aparencia = useAparencia()
  const { enviarDireto } = useEnvioDireto()
  return (t: Tarefa) => {
    const quem = integrantes.find((i) => i.setor === t.setor && i.tipo !== 'criado_pelo_usuario')
    if (!quem || t.status === 'concluida') return undefined
    const nome = aparencia(quem).nome
    const fazendo = !!loja.trabalhoDe({ tarefaId: t.id })
    return {
      nome,
      fazendo,
      pedir: async () => {
        if (t.status === 'aguardando_cliente' && !(await enviarDireto('tarefa.cobrar', { titulo: `Cobrar ${t.cliente}?`, acao: 'Cobrar o cliente', envio: cobrancaDaTarefa(t.titulo, { cliente: t.cliente, setor: t.setor, conversa: t.conversa }) }))) return
        loja.iniciarTrabalho(fluxoDaTarefa(t, quem.id, nome), { tarefaId: t.id })
        loja.toast(`Começou ${t.codigo} · ${t.cliente}.`, { modulo: 'inicio', aba: 'time', integrante: quem.id }, 'Acompanhar', { tipo: 'integrante', setor: quem.setor, estado: 'trabalhando' })
      },
    }
  }
}
