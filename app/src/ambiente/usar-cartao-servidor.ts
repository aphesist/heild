import { useMemo } from 'react'
import type { ArgumentoCartao } from '@/dados/tipos'
import { banco } from '@/nucleo/banco'
import type { CartaoAprovacao } from '@/nucleo/modelo/entidades'
import { useTabela } from '@/nucleo/react'
import { argumentosDoServidor, donoDoCartao, useAndamentoCartao, type CartaoDoServidor } from './cartoes-servidor'

export interface CartaoServidorNaTela {
  linha: CartaoAprovacao
  argumentos: ArgumentoCartao[]
  /** A pessoa já corrigiu algum argumento: aprovar vale como aprovado com edição. */
  corrigido: boolean
  /** A decisão foi e o servidor ainda não respondeu. */
  enviando: boolean
  aviso?: string
  /** "Não consegui": aprovar é usar os valores do cartão no lugar da resposta do integrante. */
  respondePorEle: boolean
}

/** O cartão do servidor pronto para mostrar, ou `null` (cartão da tela, ou modo local). */
export function useCartaoDoServidor(id: string): CartaoServidorNaTela | null {
  const linhas = useTabela('cartao_aprovacao')
  const andamento = useAndamentoCartao(id)
  return useMemo(() => {
    const linha = linhas.find((l) => l.id === id)
    if (!linha || !donoDoCartao(linha)) return null
    const nomes = { cliente: (c: string) => banco.obter('cliente', c)?.nome, documento: (d: string) => banco.obter('documento', d)?.nome_arquivo }
    return { linha, argumentos: argumentosDoServidor(linha, nomes), corrigido: Object.keys(andamento.correcoes).length > 0, enviando: andamento.enviando, aviso: andamento.aviso, respondePorEle: (linha as CartaoDoServidor).tipo === 'nao_consegui' }
  }, [linhas, id, andamento])
}
