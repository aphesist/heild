import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contatoDoCliente, conversasDe, entregasDe, esperar, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'
import { receberWebhook } from '../src/entrada.ts'
import { mensagemWaha, pedidoWaha } from './simuladores.ts'

/** De ponta a ponta, com os workers de verdade no ar: aviso do WAHA → triagem conversando (B3) → envio. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar({ workers: true }) })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql, { executa_sozinho: ['GES-TRIAR-REPASSAR'] })
  return { ...s, ...(await ligarNumero(m, sql, s.esc, o)) }
}
const manda = (c: { sessao: string }, de: string, texto: string) => receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(c.sessao, { de, texto })))
const enviadas = (chat: string) => m.sim.waha.filter((x) => x.chat === chat)

describe('triagem conversando no número compartilhado', () => {
  it('pergunta, entende a resposta e passa ao setor, sem menu e identificada', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    await manda(c, de, 'oi')
    await esperar(async () => enviadas(de), (l) => l.length === 1, 60_000)
    expect(enviadas(de)[0]!.texto).not.toMatch(/\b1[.)]/)
    await manda(c, de, 'preciso da guia do imposto')
    const [cv] = await esperar(() => conversasDe(sql, c.esc), (l) => l[0]?.setor_id === 'fiscal', 60_000)
    expect(cv.etiquetas).toContain('triada')
    await esperar(async () => enviadas(de), (l) => l.length === 2, 60_000)
    const saidas = (await mensagensDe(sql, c.esc, cv.id)).filter((x) => x.direcao === 'saida')
    expect(saidas.every((x) => x.autor_tipo === 'integrante')).toBe(true)
    // Depois de triada, a mensagem seguinte é do setor: o integrante não volta a falar.
    await manda(c, de, 'obrigado')
    await esperar(() => mensagensDe(sql, c.esc, cv.id), (l) => l.some((x) => x.corpo === 'obrigado'))
    await new Promise((r) => setTimeout(r, 3000))
    expect(enviadas(de)).toHaveLength(2)
  })
  it('escritório sem integrante usa o fluxo de menu como reserva', async () => {
    const c = await cenario()
    await sql`update integrante set situacao = 'pausado' where escritorio_id = ${c.esc}`
    const de = novoContato()
    await manda(c, de, 'oi')
    await esperar(async () => enviadas(de), (l) => l.length >= 1, 60_000)
    expect(enviadas(de).at(-1)!.texto).toMatch(/1/)
    expect((await conversasDe(sql, c.esc))[0].no_fluxo).toBe(true)
  })
  it('quem assume no meio da triagem fica com a conversa: o integrante se cala', async () => {
    const c = await cenario()
    const de = novoContato()
    await manda(c, de, 'oi')
    await esperar(async () => enviadas(de), (l) => l.length === 1, 60_000)
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: cv.id })
    await manda(c, de, 'preciso da guia do imposto')
    await new Promise((r) => setTimeout(r, 4000))
    expect(enviadas(de)).toHaveLength(1)
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ setor_id: 'gestao_atendimento', responsavel_id: 'u-ana' })
    expect((await entregasDe(sql, c.esc)).every((e) => e.estado === 'enviada')).toBe(true)
  })
})
