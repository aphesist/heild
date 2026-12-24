import { describe, expect, it } from 'vitest'
import { argumentosDoServidor } from '../../app/src/ambiente/cartoes-servidor'

describe('o cartão do servidor, como a tela o mostra', () => {
  const nomes = { cliente: (id: string) => ({ c1: 'Padaria', c2: 'Lavanderia' })[id], setor: () => undefined }
  const cartao = (mais: Record<string, unknown>) => ({ id: 'ca-1', tipo: 'execucao', argumentos: { alvo: { cliente_id: 'c2' }, entrada: { cobranca_id: 'cb-1' }, ...mais } })
  it('o cliente é o da cobrança (o do alvo, que o servidor confere ao decidir), e não outro escrito ao lado', () => {
    for (const mais of [{}, { cliente_id: 'c1' }, { entrada: { cobranca_id: 'cb-1', cliente_id: 'c1' } }])
      expect(argumentosDoServidor(cartao(mais) as never, nomes as never).filter((x) => x.rotulo === 'Cliente').map((x) => x.valor)).toEqual(['Lavanderia'])
  })
})
