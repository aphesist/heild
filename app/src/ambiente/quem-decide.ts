import { useMemo } from 'react'
import { banco } from '@/nucleo/banco'
import type { CartaoAprovacao } from '@/nucleo/modelo/entidades'
import { useTabela } from '@/nucleo/react'
import { acimaDoLimite } from '@/telas/financeiro/cartoes'
import { esperaDecisao, quemDecide } from './cartoes-aprovacao'
import { useLoja } from './loja'
import { useSessao } from './sessao'

/**
 * Por que a pessoa não decide este cartão (ele é de outra, ou passa do limite dela no Financeiro). Nada, quando decide.
 * O cartão mostra a frase no lugar dos botões, e quem chegar a clicar é barrado com a mesma frase (`efeitos.tsx`).
 */
export function naoDecide(c: CartaoAprovacao, u: { id: string; nome: string; papel: 'administrador' | 'gestor' | 'colaborador' }, gere: readonly string[]): string | null {
  return quemDecide(c, u, gere, (id) => banco.obter('usuario', id)?.nome) ?? acimaDoLimite(c, u)
}

/** As decisões, com os cartões que esperam outra pessoa contados como fora: "precisa de você" só conta o que é dela. */
export function useDecisoesDaPessoa(): Record<string, string> {
  const { decisoes } = useLoja().estado
  const linhas = useTabela('cartao_aprovacao')
  const { usuario, permissoes } = useSessao()
  return useMemo(() => ({ ...Object.fromEntries(linhas.filter((l) => esperaDecisao(l) && naoDecide(l, usuario, permissoes.gere)).map((l) => [l.id, 'de outra pessoa'])), ...decisoes }), [linhas, decisoes, usuario, permissoes.gere])
}
