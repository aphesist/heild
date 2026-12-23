import { describe, expect, it } from 'vitest'
import { type AtorCliente, clienteVeDocumento } from '../src/nucleo.ts'
import { type Area, caminhoNaArvore, chaveDoDocumento, idDaMarca, lerCaminho, type Marca, posicao } from '../src/regras.ts'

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

describe('a área do documento no app', () => {
  it('a pasta muda a área do que não é de pessoal; folha e holerite ficam na área de folha; a suspeita, quem barra é a leitura', () => {
    const m: Marca = { pasta: 'entregáveis', visivel: true, area: 'documentos' } as Marca
    const obter = (id: string) => (id === idDaMarca(null, 'Entregáveis') ? m : undefined)
    const p = (d: object) => posicao({ cliente_id: 'c1', origem: 'manual', pasta: 'Entregáveis', estado: 'disponivel', conferencia: 'ok', dono_confirmado: true, visibilidade_forcada: null, arquivado_em: null, extras: null, ...d } as never, obter).area
    expect(p({ tipo: 'guia' })).toBe('documentos')
    for (const tipo of ['folha', 'holerite']) expect(p({ tipo }), tipo).toBe('folha')
    const doc = { cliente_id: 'c1', visivel_ao_cliente: true, origem: 'manual', tipo: 'outro', extras: { area: 'documentos', tipo_sugerido: 'holerite' } }
    const ve = (areas: Area[], d: object = doc) => clienteVeDocumento({ tipo: 'pessoa_cliente', nome: 'x', cliente_id: 'c1', login_id: 'l1', areas } as AtorCliente, d)
    expect([ve(['documentos', 'guias']), ve(['folha']), ve(['documentos'], { ...doc, extras: { ...doc.extras, enviado_por_login: 'l1' } })]).toEqual([false, true, true])
  })
})
