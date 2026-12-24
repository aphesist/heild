import { useEffect, useState } from 'react'
import { procurarPedido } from '@/ambiente/assistente-servidor'
import type { Mensagem } from '@/dados/tipos'
import { adiar, aoEncerrarContinuacoes } from '@/nucleo/continuar'
import { agora } from './useConversa'

/**
 * O pedido ao Assistente cuja resposta não voltou: a pessoa saiu ou a página recarregou com ele a caminho. Ele pode ter
 * sido gravado, e a conversa não sabe. Ao voltar, a Heild procura o pedido no servidor e mostra o que houve; enquanto
 * não sabe, diz isso, para ninguém pedir a mesma coisa duas vezes.
 */

/** Pedidos desta página que ainda esperam a própria resposta: destes, quem cuida é quem pediu. */
const aCaminho = new Set<string>()
aoEncerrarContinuacoes(() => aCaminho.clear())
export async function esperandoResposta<T>(mensagemId: string, pedir: () => Promise<T>): Promise<T> {
  aCaminho.add(mensagemId)
  try {
    return await pedir()
  } finally {
    aCaminho.delete(mensagemId)
  }
}

const VELHA_MS = 15_000
/** Antes disto, o pedido que não apareceu ainda pode estar chegando. */
const DESISTE_MS = 30_000
const idade = (m: Mensagem) => Date.now() - (m.em ?? 0)
export const PODE_TER_SIDO_FEITO = 'Este pedido pode ter sido feito. Veja a resposta antes de pedir de novo.'
const NAO_CHEGOU = 'Este pedido não chegou ao servidor. Pode pedir de novo.'

/** As mensagens como aparecem. `resolver` grava na conversa o que se descobriu. */
export function usePedidosEmAberto(mensagens: Mensagem[], usuarioId: string, resolver: (id: string, patch: Partial<Mensagem>) => void): Mensagem[] {
  const [, redesenhar] = useState(0)
  const abertas = mensagens.filter((m) => m.pendente && m.pedido?.de === usuarioId && !aCaminho.has(m.id))
  const chave = abertas.map((m) => m.id).join(' ')
  useEffect(() => {
    if (!chave) return
    let vivo = true
    let relogio: number | undefined
    const conferir = async () => {
      const usados = new Set(mensagens.map((m) => m.pedidoId).filter((x) => x !== undefined))
      for (const m of abertas) {
        const achado = await procurarPedido(m.pedido!.texto, m.em ?? 0, usuarioId, usados)
        if (!vivo) return
        if (typeof achado === 'object') {
          usados.add(achado.pedidoId)
          resolver(m.id, { pendente: false, hora: agora(), pedidoId: achado.pedidoId })
        } else if (achado === 'nao_chegou' && idade(m) > DESISTE_MS) resolver(m.id, { pendente: false, hora: agora(), texto: NAO_CHEGOU })
      }
      redesenhar((n) => n + 1)
      relogio = adiar(() => void conferir(), 5000)
    }
    void conferir()
    return () => {
      vivo = false
      window.clearTimeout(relogio)
    }
    // Só recomeça quando muda o que está em aberto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, usuarioId])
  return abertas.length ? mensagens.map((m) => (abertas.includes(m) && idade(m) > VELHA_MS ? { ...m, pendente: false, texto: PODE_TER_SIDO_FEITO } : m)) : mensagens
}
