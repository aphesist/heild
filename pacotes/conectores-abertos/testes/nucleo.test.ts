import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { calculados, pascoa } from '../src/fontes/feriados.ts'
import { cnpjValido } from '../src/cnpj/validar.ts'
import { CacheMemoria } from '../src/nucleo/cache.ts'
import { Decimal, jsonComNumerosEmTexto } from '../src/nucleo/decimal.ts'
import { Fonte, HORA } from '../src/nucleo/fonte.ts'
import { ambiente, caiu, gravada, json, type Rota } from './ajuda.ts'

const HOST = 'api.bcb.gov.br'
const consulta = (chave = 'k') => ({ chave, pedido: { url: `https://${HOST}/x` }, esquema: z.object({ v: z.string() }), validadeMs: () => HORA })

function fonte(rotas: Rota[], o = {}) {
  const a = ambiente(rotas)
  return { ...a, f: new Fonte('teste', { hosts: [HOST], ...o }, new CacheMemoria(), a.amb) }
}
/** Responde o que estiver em `atual`, trocável no meio do teste. */
const comutavel = (inicial: () => Response) => {
  const c = { atual: inicial }
  return { c, rotas: [[/./, () => c.atual()]] as Rota[] }
}

describe('decimal', () => {
  it('não perde dígito e arredonda para o centavo mais próximo', () => {
    expect(Decimal.de('0.1').mais(Decimal.de('0.2')).texto()).toBe('0.3')
    expect(Decimal.de('5.76800').texto()).toBe('5.768')
    expect(Decimal.de(100000000000000).vezes(Decimal.de('1.000000000001')).inteiro()).toBe(100000000000100)
    expect(Decimal.de('2.5').inteiro()).toBe(3)
    expect(Decimal.de('-2.5').inteiro()).toBe(-3)
    expect(Decimal.de('1e-7').fixo(8)).toBe('0.00000010')
    expect(Decimal.de('-0.32').comoFator().texto()).toBe('0.9968')
  })
  it('recusa ponto flutuante', () => {
    expect(() => Decimal.de(0.1)).toThrow()
  })
  it('lê JSON com os números como texto, sem mexer nos textos', () => {
    expect(jsonComNumerosEmTexto('{"a":5.76800,"b":"1,2 \\" 3","c":[-1e3,true,null]}')).toEqual({ a: '5.76800', b: '1,2 " 3', c: ['-1e3', true, null] })
  })
})

describe('CNPJ e calendário', () => {
  it('confere o dígito do CNPJ numérico e do alfanumérico', () => {
    expect(cnpjValido('00.000.000/0001-91')).toBe(true)
    expect(cnpjValido('12.ABC.345/01DE-35')).toBe(true)
    expect(cnpjValido('12ABC34501DE36')).toBe(false)
    expect(cnpjValido('00000000000000')).toBe(false)
  })
  it('calcula a Páscoa e o calendário do ano igual à fonte', () => {
    expect([2024, 2025, 2026, 2027].map(pascoa)).toEqual(['2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28'])
    const fonteDe2026 = (JSON.parse(gravada('feriados-2026.json')) as { date: string }[]).map((f) => f.date)
    expect(calculados(2026).map((f) => f.data)).toEqual(fonteDe2026)
  })
})

describe('adaptador de fonte', () => {
  it('serve do cache dentro da validade e busca de novo depois', async () => {
    const t = fonte([[/./, json('{"v":"1"}')]])
    await t.f.obter(consulta())
    await t.f.obter(consulta())
    expect(t.chamadas).toHaveLength(1)
    t.passar(HORA + 1)
    await t.f.obter(consulta())
    expect(t.chamadas).toHaveLength(2)
  })

  it('manda identificação genérica', async () => {
    const t = fonte([[/./, json('{"v":"1"}')]])
    await t.f.obter(consulta())
    expect(t.chamadas[0]!.cabecalhos['user-agent']).toBe('cliente-http/1.0')
  })

  it('junta pedidos simultâneos da mesma chave numa chamada só', async () => {
    const t = fonte([[/./, json('{"v":"1"}')]])
    await Promise.all([t.f.obter(consulta()), t.f.obter(consulta()), t.f.obter(consulta())])
    expect(t.chamadas).toHaveLength(1)
  })

  it('repete com recuo crescente e respeita o intervalo da fonte', async () => {
    let n = 0
    const t = fonte([[/./, () => (++n < 3 ? new Response('', { status: 503 }) : new Response('{"v":"ok"}'))]], { intervaloMs: 100, recuoMs: 300 })
    expect((await t.f.obter(consulta())).valor.v).toBe('ok')
    expect(t.chamadas).toHaveLength(3)
    expect(t.esperas).toEqual([300, 1200])
    await t.f.obter(consulta('outra'))
    expect(t.chamadas[3]!.em - t.chamadas[2]!.em).toBeGreaterThanOrEqual(100)
  })

  it('com a fonte fora, serve o vencido com a data e o motivo', async () => {
    const { c, rotas } = comutavel(json('{"v":"antigo"}'))
    const t = fonte(rotas)
    const primeiro = await t.f.obter(consulta())
    t.passar(2 * HORA)
    c.atual = caiu() as never
    const r = await t.f.obter(consulta())
    expect(r.valor.v).toBe('antigo')
    expect(r.procedencia).toMatchObject({ obtido_em: primeiro.procedencia.obtido_em, degradado: { codigo: 'INDISPONIVEL' } })
  })

  it('resposta fora do esquema ou em HTML não entra no cache', async () => {
    for (const corpo of ['{"outra":1}', '<!doctype html><html></html>']) {
      const t = fonte([[/./, json(corpo)]])
      await expect(t.f.obter(consulta())).rejects.toMatchObject({ codigo: 'ESQUEMA_EXTERNO' })
    }
  })

  it('abre o disjuntor depois de falhas seguidas e volta a tentar depois', async () => {
    const { c, rotas } = comutavel(() => new Response('', { status: 500 }))
    const t = fonte(rotas, { tentativas: 1, falhasParaAbrir: 2, abertoMs: 10_000 })
    await expect(t.f.obter(consulta('a'))).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    await expect(t.f.obter(consulta('b'))).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    await expect(t.f.obter(consulta('c'))).rejects.toMatchObject({ codigo: 'INDISPONIVEL', tentar_de_novo_em: expect.any(String) })
    expect(t.chamadas).toHaveLength(2)
    t.passar(10_001)
    c.atual = () => new Response('{"v":"voltou"}')
    expect((await t.f.obter(consulta('d'))).valor.v).toBe('voltou')
  })

  it('429 para na hora e respeita o Retry-After', async () => {
    const t = fonte([[/./, json('', 429, { 'retry-after': '120' })]])
    await expect(t.f.obter(consulta('a'))).rejects.toMatchObject({ codigo: 'LIMITE_EXTERNO' })
    await expect(t.f.obter(consulta('b'))).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(t.chamadas).toHaveLength(1)
  })

  it('só chama os hosts da fonte, também no redirecionamento', async () => {
    const t = fonte([[/./, json('', 302, { location: 'https://exemplo.invalido/x' })]])
    await expect(t.f.obter(consulta())).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(t.chamadas.every((c) => new URL(c.url).hostname === HOST)).toBe(true)
  })

  it('corta resposta grande demais', async () => {
    const t = fonte([[/./, json(`{"v":"${'x'.repeat(200)}"}`)]], { maxBytes: 100 })
    await expect(t.f.obter(consulta())).rejects.toMatchObject({ codigo: 'ESQUEMA_EXTERNO' })
  })
})
