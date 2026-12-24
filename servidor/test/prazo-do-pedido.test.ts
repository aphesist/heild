import net from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { criarApp } from '../src/app.ts'
import { comPrazoDoPedido, conectar, noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { api, banco, entrar } from './ajuda.ts'

/**
 * O servidor corta a conexão parada em `HEILD_TEMPO_PEDIDO_MS`. A transação não pode continuar depois disso: a
 * pessoa leria um erro e o dado mudaria mesmo assim (achado da fumaça na nuvem).
 */
const ESC = 'esc-andrade'
const antes = { pedido: config.tempoPedidoMs, consulta: config.pgTempoConsultaMs }
const voltar = () => Object.assign(config, { tempoPedidoMs: antes.pedido, pgTempoConsultaMs: antes.consulta })

describe('o pedido que demora', () => {
  const lento = (alvo: string) => banco().unsafe(`create trigger teste_lento before insert or update on ${alvo} for each row execute function teste_dormir()`)
  let app: ReturnType<typeof api>
  let url: string
  let token: string
  beforeAll(async () => {
    // A conexão nasce antes, com o teto de consulta de sempre: aqui quem desiste é o servidor, não o banco.
    sqlApi()
    Object.assign(config, { tempoPedidoMs: 2_000, pgTempoConsultaMs: 500 })
    app = api()
    url = await app.listen({ port: 0, host: '127.0.0.1' })
    token = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
    await banco().unsafe('create function teste_dormir() returns trigger language plpgsql as $$ begin perform pg_sleep(1.3); return new; end $$')
    await lento('cliente')
    await lento('evento')
  })
  afterAll(async () => {
    voltar()
    await banco().unsafe('drop function if exists teste_dormir() cascade')
    await app.close()
  })
  const nome = async () => (await banco()`select nome from cliente where escritorio_id = ${ESC} and id = 'c1'`)[0].nome

  it('responde antes do corte, sem gravar nada, e a mesma chave serve para tentar de novo', async () => {
    const era = await nome()
    const mudar = () => fetch(`${url}/v1/ferramentas/cliente.atualizar`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': 'prazo-do-pedido-1' }, body: JSON.stringify({ cliente_id: 'c1', campos: { nome: 'Gravou depois' } }) })
    const r = await mudar()
    expect([r.status, (await r.json()).codigo]).toEqual([503, 'SERVICO_INDISPONIVEL'])
    // O tempo que a transação levaria para acabar sozinha.
    await new Promise((ok) => setTimeout(ok, 1_500))
    expect(await nome()).toBe(era)
    await banco().unsafe('drop function teste_dormir() cascade')
    expect((await mudar()).status).toBe(200)
    expect(await nome()).toBe('Gravou depois')
  })

  it('vale dentro do savepoint e do `unsafe`, e não vale para quem já começou a responder nem fora de um pedido', async () => {
    const claims = { sub: 'u1', escritorio_id: ESC }
    const dentro = (livre: boolean, fazer: Parameters<typeof noEscritorio>[2]) => new Promise((ok, erro) => comPrazoDoPedido({ inicio: Date.now() - 600, livre: () => livre }, () => void noEscritorio(sqlApi(), claims, fazer).then(ok, erro)))
    const dormir = () => new Promise((ok) => setTimeout(ok, 200))
    for (const fazer of [
      async (tx) => (await dormir(), await tx`select 1`),
      async (tx) => (await dormir(), await tx.unsafe('select 1')),
      async (tx) => await tx.savepoint(async (sp) => (await dormir(), await sp`select 1`)),
    ] satisfies Parameters<typeof noEscritorio>[2][]) {
      await expect(dentro(false, fazer)).rejects.toMatchObject({ codigo: 'SERVICO_INDISPONIVEL' })
      await expect(dentro(true, fazer)).resolves.toBeDefined()
      await expect(noEscritorio(sqlApi(), claims, fazer)).resolves.toBeDefined()
    }
  })
})

describe('a restauração com o banco longe', () => {
  afterEach(voltar)

  it('cabe no tempo de um pedido: a semente e a leitura vão em poucas idas', async () => {
    // 60 ms de ida e volta, como de um continente ao outro. Uma ida por tabela passaria de 20 s.
    const meia = 30
    const alvo = new URL(config.pgApi)
    const longe = net.createServer((c) => {
      const b = net.connect(Number(alvo.port), alvo.hostname)
      for (const [de, para] of [[c, b], [b, c]] as const) {
        de.on('data', (d) => setTimeout(() => para.write(d), meia))
        de.on('close', () => para.destroy())
        de.on('error', () => para.destroy())
      }
    })
    await new Promise<void>((ok) => longe.listen(0, '127.0.0.1', ok))
    const url = new URL(config.pgApi)
    url.port = String((longe.address() as net.AddressInfo).port)
    const sql = conectar(url.toString(), 'teste-longe', 1)
    const app = criarApp({ sql, logs: false, relogios: false })
    try {
      const token = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
      const inicio = Date.now()
      const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` }, payload: {} })
      expect(r.statusCode, r.body.slice(0, 300)).toBe(200)
      expect(r.json().linhas).toBeGreaterThan(1_000)
      expect(Date.now() - inicio).toBeLessThan(8_000)
    } finally {
      await app.close()
      await sql.end()
      longe.close()
    }
  })
})
