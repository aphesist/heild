import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { repetirNoImpasse, sqlApi } from '../src/banco/pg.ts'
import { passoDoTimesheet } from '../src/timesheet.ts'
import { api, banco, entrar } from './ajuda.ts'

/** A semente com a API no ar: o impasse no banco repete a transação; outro erro continua derrubando. */
describe('a semente diante de um impasse', () => {
  beforeAll(() => banco().unsafe("create table t_impasse (id text primary key, n int not null); insert into t_impasse values ('a', 0), ('b', 0)"))
  afterAll(() => banco().unsafe('drop table t_impasse'))

  it('com um impasse de verdade no Postgres, as duas transações acabam entrando', async () => {
    const ditos: string[] = []
    let chegaram = 0
    let abrir = () => {}
    const asDuas = new Promise<void>((ok) => (abrir = ok))
    const transacao = (primeira: string, segunda: string) =>
      repetirNoImpasse(
        () =>
          banco().begin(async (tx) => {
            await tx`update t_impasse set n = n + 1 where id = ${primeira}`
            // Cada uma já segura a sua linha quando pede a da outra.
            if (++chegaram === 2) abrir()
            await asDuas
            await tx`update t_impasse set n = n + 1 where id = ${segunda}`
          }),
        { dizer: (m) => ditos.push(m), espera: 1 },
      )
    await Promise.all([transacao('a', 'b'), transacao('b', 'a')])
    expect((await banco()`select n from t_impasse order by id`).map((l) => l.n)).toEqual([2, 2])
    expect(ditos).toEqual(['O banco desfez a transação (40P01); tentando de novo, 2 de 3.'])
  })

  it('outro erro derruba na primeira, e o impasse que não passa derruba na quinta', async () => {
    const vezes = async (code: string) => {
      let n = 0
      await expect(repetirNoImpasse(async () => { n++; throw Object.assign(new Error('caiu'), { code }) }, { vezes: 5, espera: 1, dizer: () => {} })).rejects.toMatchObject({ code })
      return n
    }
    expect(await vezes('23503')).toBe(1)
    expect(await vezes('40P01')).toBe(5)
  })
})

describe('restaurar a demonstração com gente gravando', () => {
  const ESC = 'esc-horizonte'
  const app = api()
  afterAll(() => app.close())

  it('espera quem começou antes, sem impasse, e o que ele gravou entra inteiro', async () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const token = await entrar(app, { escritorio_id: ESC })
    const [pessoa] = await banco()`select id from usuario where escritorio_id = ${ESC} limit 1`
    const [cliente] = await banco()`select id from cliente where escritorio_id = ${ESC} limit 1`
    let restaurando: Promise<{ statusCode: number; body: string }> | undefined
    let acabou = false
    await banco().begin(async (tx) => {
      // Como o Timesheet: primeiro uma linha que a cascata vai apagar, e só no fim o que a restauração trava logo.
      await tx`update cliente set nome = nome where escritorio_id = ${ESC} and id = ${cliente.id}`
      restaurando = app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` }, payload: {} }).then((x) => ((acabou = true), x))
      await new Promise((r) => setTimeout(r, 600))
      expect(acabou).toBe(false)
      await tx`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, ${pessoa.id}, '2026-01-05') on conflict do nothing`
      // A mesma trava de quem grava um evento (toda escrita grava um).
      await tx`lock table evento in row exclusive mode`
    })
    const r = await restaurando!
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200)
    expect(avisos.mock.calls.flat().filter((m) => String(m).includes('40P01'))).toEqual([])
    avisos.mockRestore()
    expect(await banco()`select 1 from derivacao_pendente where escritorio_id = ${ESC} and dia = '2026-01-05'`).toHaveLength(0)
  })
})

describe('restaurar com gente gravando sem parar', () => {
  const ESC = 'esc-horizonte'
  const app = api()
  afterAll(() => app.close())

  it('só a equipe do escritório restaura', async () => {
    const [c] = await banco()`select id from cliente where escritorio_id = ${ESC} order by id limit 1`
    const token = await entrar(app, { escritorio_id: ESC, cliente_id: c.id, nome: 'Dono do cliente' })
    const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` }, payload: {} })
    expect([r.statusCode, r.json().codigo], r.body.slice(0, 300)).toEqual([403, 'FORA_DO_APP_CLIENTE'])
  })

  it('sem as travas desiste com 503 e nada muda; quem grava nunca é desfeito', async () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const token = await entrar(app, { escritorio_id: ESC })
    const [{ id }] = await banco()`select id from cliente where escritorio_id = ${ESC} order by id limit 1`
    const [{ usuario }] = await banco()`select id as usuario from usuario where escritorio_id = ${ESC} order by id limit 1`
    let acabou = false
    const erros: string[] = []
    // Como o Timesheet: primeiro a linha que a cascata apaga, depois a tabela que a restauração trava. Sem pausa entre uma e outra.
    const gravando = Array.from({ length: 3 }, async () => {
      while (!acabou)
        await banco()
          .begin(async (tx) => {
            await tx`update cliente set nome = nome where escritorio_id = ${ESC} and id = ${id}`
            await tx`select pg_sleep(0.03)`
            await tx`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, ${usuario}, '2026-01-06') on conflict do nothing`
            await tx`lock table evento in row exclusive mode`
          })
          .catch((e: { code?: string }) => void erros.push(String(e.code)))
    })
    try {
      const respostas: number[] = []
      for (let i = 0; i < 2; i++) {
        const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` }, payload: {} })
        respostas.push(r.statusCode)
        if (r.statusCode !== 200) expect([r.statusCode, r.json().codigo], r.body.slice(0, 300)).toEqual([503, 'SERVICO_INDISPONIVEL'])
      }
      expect(respostas).toHaveLength(2)
    } finally {
      acabou = true
      await Promise.all(gravando)
    }
    expect(erros).toEqual([])
    expect(avisos.mock.calls.flat().filter((m) => String(m).includes('40P01'))).toEqual([])
    avisos.mockRestore()
    // Parou a escrita: restaura.
    expect((await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` }, payload: {} })).statusCode).toBe(200)
  }, 60_000)
})

describe('a demonstração restaurada', () => {
  const app = api()
  afterAll(() => app.close())

  it('não muda sozinha: o relógio do Timesheet não acha nada para derivar', async () => {
    for (const ESC of ['esc-andrade', 'esc-horizonte']) {
      const token = await entrar(app, { escritorio_id: ESC })
      const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` }, payload: {} })
      expect(r.statusCode, r.body.slice(0, 300)).toBe(200)
      const conta = async () => (await banco()`select (select count(*)::int from item_confirmacao where escritorio_id = ${ESC}) as itens, (select count(*)::int from sessao_trabalho where escritorio_id = ${ESC}) as sessoes, (select count(*)::int from derivacao_pendente where escritorio_id = ${ESC}) as marcas`)[0]
      const antes = await conta()
      expect(antes.marcas).toBe(0)
      await passoDoTimesheet(sqlApi())
      expect(await conta()).toEqual(antes)
    }
  })
})
