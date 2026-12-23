import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { repetirNoImpasse } from '../src/banco/pg.ts'
import { banco } from './ajuda.ts'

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
