import { describe, expect, it } from 'vitest'
import { campoDeId, campoNaoEditavel, catalogo, ferramentaTipada } from '@heild/dominio'
import { procedimentosDosIntegrantes } from '@heild/integrantes'

/** A edição no cartão é fechada por padrão, e id nunca muda. */
describe('o que quem aprova pode mudar', () => {
  it('sem declarar, nada; declarado, só ele, e o nome do primeiro campo de fora', () => {
    const de = { conversa_id: 'cv-1', setor: 'fiscal', resumo: 'Guia' }
    expect(campoNaoEditavel(de, { ...de })).toBeNull()
    expect(campoNaoEditavel(de, { ...de, setor: 'dp' })).toBe('setor')
    expect(campoNaoEditavel(de, { ...de, setor: 'dp' }, ['setor'])).toBeNull()
    expect(campoNaoEditavel(de, { ...de, setor: 'dp', resumo: 'x' }, ['setor'])).toBe('resumo')
    // Campo novo e campo que some também são mudança.
    expect(campoNaoEditavel(de, { ...de, anexo: 'x' }, ['setor'])).toBe('anexo')
    expect(campoNaoEditavel(de, { setor: 'dp', resumo: 'Guia' }, ['setor'])).toBe('conversa_id')
    expect(campoNaoEditavel(de, { ...de, extras: {} }, ['setor'])).toBe('extras')
    // Troca de forma não esconde a mudança.
    expect(campoNaoEditavel(de, { ...de, resumo: { texto: 'x' } })).toBe('resumo')
    expect(campoNaoEditavel(de, 'outro', ['setor'])).toBe('')
  })

  it('id não muda nem declarado, em qualquer nível nem dentro do que se declarou', () => {
    for (const k of ['id', 'cliente_id', 'setor_id', 'documento_id', 'pessoa_ids', 'clienteId']) expect(campoNaoEditavel({ [k]: 'a' }, { [k]: 'b' }, [k]), k).toBe(k)
    expect(campoNaoEditavel({ campos: { titulo: 'a' } }, { campos: { titulo: 'b' } }, ['campos'])).toBeNull()
    expect(campoNaoEditavel({ campos: { titulo: 'a' } }, { campos: { titulo: 'a', cliente_id: 'c' } }, ['campos'])).toBe('campos.cliente_id')
    expect(campoNaoEditavel({ itens: [{ valor: 1, conta_id: 'a' }] }, { itens: [{ valor: 2, conta_id: 'b' }] }, ['itens'])).toBe('itens.0.conta_id')
    expect(campoNaoEditavel({ campos: { titulo: 'a', prazo: null } }, { campos: { titulo: 'b' } }, ['campos.titulo'])).toBeNull()
  })

  it('o que está declarado existe na ferramenta e não é id', () => {
    const existe = (esquema: { shape?: Record<string, unknown> } | undefined, [k, ...resto]: string[]): boolean => {
      const x = esquema?.shape?.[k!] as { shape?: Record<string, unknown> } | undefined
      return !!x && (!resto.length || existe(x, resto))
    }
    const declaradas = catalogo.filter((f) => f.editaveis)
    expect(declaradas.length).toBeGreaterThan(0)
    for (const f of declaradas) {
      const tipada = ferramentaTipada(f.nome)
      for (const c of f.editaveis!) {
        expect(campoDeId(c), `${f.nome}: ${c}`).toBe(false)
        if (tipada) expect(existe(tipada.entrada as never, c.split('.')), `${f.nome}: ${c}`).toBe(true)
      }
    }
    for (const p of procedimentosDosIntegrantes)
      for (const passo of p.passos) if (passo.tipo === 'aprovacao') for (const c of passo.editaveis ?? []) expect(existe(passo.esquema as never, c.split('.')), `${p.id}@${p.versao} ${passo.nome}: ${c}`).toBe(true)
  })
})
