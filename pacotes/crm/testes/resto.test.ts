import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { baixarMidia } from '../src/tempos.ts'
import { chamar, contatoDoCliente, conversasDe, drenar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** Os cantos do CRM: várias conversas abertas do mesmo contato, simulação e números do fluxo, transcrição. */
const sql = sqlAdmin()
let m: Montagem
let transcritas = 0
beforeAll(async () => { m = await montar({ transcrever: async () => { transcritas++; return ' Preciso da guia de novembro. ' } }) })
afterAll(async () => { await m.fechar(); await sql.end() })
async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql)
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}

describe('contato com mais de uma conversa aberta no mesmo número', () => {
  it('vai pela citação, depois pelo assunto; sem um nem outro, à última, marcada como dúvida', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const [primeira] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: primeira.id })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: primeira.id, texto: 'Tudo bem?' })
    await drenar(m, c.esc, c.id)
    const segunda = await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id: primeira.identidade_id, canal_id: c.id })
    const nela = async (id: string) => (await mensagensDe(sql, c.esc, id)).map((x) => [x.corpo, x.extras.conversa_em_duvida ?? false])
    await escreve(m, c.sessao, { de, texto: 'cadê a guia do imposto?' })
    expect(await nela(segunda.conversa_id)).toContainEqual(['cadê a guia do imposto?', false])
    const [enviada] = await sql`select id_externo from mensagem where escritorio_id = ${c.esc} and conversa_id = ${primeira.id} and direcao = 'saida'`
    await escreve(m, c.sessao, { de, texto: 'tudo sim', responde_a: enviada!.id_externo })
    expect(await nela(primeira.id)).toContainEqual(['tudo sim', false])
    await escreve(m, c.sessao, { de, texto: 'ok' })
    expect([...(await nela(primeira.id)), ...(await nela(segunda.conversa_id))]).toContainEqual(['ok', true])
    expect(await conversasDe(sql, c.esc)).toHaveLength(2)
  })
})

describe('fluxo: simulação e números', () => {
  it('simular usa o motor de verdade e não manda nada; as métricas contam quem passou', async () => {
    const c = await cenario({ triagem: 'menu' })
    const um = await ok(m, c.esc, 'u-gestora', 'fluxo.obter', { canal_id: c.id }).then(() => ok(m, c.esc, 'u-gestora', 'fluxo.simular', { canal_id: c.id, nome: 'Marina' }))
    expect(um.enviar[0].texto).toContain('Marina')
    const dois = await ok(m, c.esc, 'u-gestora', 'fluxo.simular', { canal_id: c.id, estado: um.estado, mensagem: '1' })
    expect(dois.fim).toMatchObject({ resultado: 'roteado' })
    const tempo = await ok(m, c.esc, 'u-gestora', 'fluxo.simular', { canal_id: c.id, estado: um.estado, relogio: 'expirar' })
    expect(tempo.fim).toMatchObject({ resultado: 'expirou' })
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
    const [a, b] = [novoContato(), novoContato()]
    for (const [de, r] of [[a, '1'], [b, 'quero falar com uma pessoa']] as const) {
      await escreve(m, c.sessao, { de, texto: 'oi' })
      await escreve(m, c.sessao, { de, texto: r })
    }
    const n = await ok(m, c.esc, 'u-gestora', 'fluxo.metricas', { canal_id: c.id })
    expect(n).toMatchObject({ entraram: 2, pediram_pessoa: 1, expiraram: 0 })
    expect(n.escolhas).toHaveLength(1)
    expect((await chamar(m, c.esc, 'u-fiscal', 'fluxo.metricas', { canal_id: c.id })).resultado).toBe('negado')
  })
})

describe('transcrição', () => {
  it('transcreve o áudio guardado uma vez só; sem áudio, recusa', async () => {
    const c = await cenario()
    const de = novoContato()
    m.sim.arquivos.set('voz.oga', Buffer.from('OggS voz'))
    await escreve(m, c.sessao, { de, midia: { url: 'http://wa-gateway:3000/api/files/voz.oga', mimetype: 'audio/ogg; codecs=opus', filename: null } })
    await escreve(m, c.sessao, { de, texto: 'só texto' })
    const [cv] = await conversasDe(sql, c.esc)
    const l = await mensagensDe(sql, c.esc, cv.id)
    const audio = l.find((x) => x.extras.midias?.length)!
    await baixarMidia(m.d, { escritorio_id: c.esc, mensagem_id: audio.id, indice: 0, ref: 'http://wa-gateway:3000/api/files/voz.oga' }, false)
    expect((await ok(m, c.esc, 'u-ana', 'mensagem.transcrever', { mensagem_id: audio.id })).transcricao).toBe('Preciso da guia de novembro.')
    await ok(m, c.esc, 'u-ana', 'mensagem.transcrever', { mensagem_id: audio.id })
    expect(transcritas).toBe(1)
    expect(await chamar(m, c.esc, 'u-ana', 'mensagem.transcrever', { mensagem_id: l.find((x) => x.corpo === 'só texto')!.id })).toMatchObject({ codigo: 'SEM_AUDIO' })
  })
})
