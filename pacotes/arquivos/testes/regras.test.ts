import { describe, expect, it } from 'vitest'
import { caminhoNaArvore, chaveDoDocumento, lerCaminho } from '../src/regras.ts'

describe('CNPJ nas pastas do escritório', () => {
  it('com letras, sem letras, com e sem pontuação, e CPF', () => {
    expect(chaveDoDocumento('12.abc.345/01de-35')).toBe('12ABC34501DE35')
    expect(chaveDoDocumento('11.222.333/0001-81')).toBe('11222333000181')
    expect(chaveDoDocumento('529.982.247-25')).toBe('52998224725')
    for (const nada of ['Padaria Exemplo', '', null, '123']) expect(chaveDoDocumento(nada)).toBeNull()
  })

  it('a pasta que a Heild cria é lida de volta com o mesmo CNPJ', () => {
    for (const documento of ['12.ABC.345/01DE-35', '12ABC34501DE35', '11.222.333/0001-81', '529.982.247-25']) {
      const c = caminhoNaArvore({ cliente: { documento, nome: 'Ana - Doces' }, competencia: '2026-10', pasta: 'Entregáveis', nome: 'das.pdf' })
      expect(lerCaminho(c)).toMatchObject({ documento: chaveDoDocumento(documento), competencia: '2026-10', pasta: 'Entregáveis', nome: 'das.pdf' })
    }
    expect(lerCaminho('Padaria Exemplo Ltda/2026-10/x.pdf').documento).toBeNull()
  })
})
