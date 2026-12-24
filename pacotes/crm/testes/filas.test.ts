import { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { FILAS_DO_CRM, registrarFilasDoCrm } from '../src/index.ts'
import { conversasDe, ligarNumero, montar, novoContato, semear, sqlAdmin, type Montagem } from './ambiente.ts'
import { mensagemWaha, pedidoWaha } from './simuladores.ts'
import { receberWebhook } from '../src/entrada.ts'

/** O ponto único de workers (coordenação) usa esta função: as filas do CRM num worker que já existe. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

it('registra as filas num pg-boss dado, processa por ele e para só o que é do CRM', async () => {
  const s = await semear(sql)
  const c = await ligarNumero(m, sql, s.esc, { triagem: 'manual' })
  const boss = new PgBoss(process.env.DATABASE_URL!)
  boss.on('error', () => {})
  await boss.start()
  try {
    const filas = await registrarFilasDoCrm(boss, { ...m.d, boss }, { intervalo_s: 0.5, laco: { mensagens_ms: 50 } })
    for (const f of Object.keys(FILAS_DO_CRM)) expect(await boss.getQueue(f), f).toBeTruthy()
    const chega = () => receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(c.sessao, { de: novoContato(), texto: 'oi' })))
    await chega()
    await expect.poll(async () => (await conversasDe(sql, s.esc)).length, { timeout: 10_000 }).toBe(1)
    await filas.parar()
    // Parou o CRM; o pg-boss, que é de quem montou o worker, segue de pé e nada mais é processado.
    await chega()
    await new Promise((r) => setTimeout(r, 300))
    expect(await conversasDe(sql, s.esc)).toHaveLength(1)
    expect(await boss.getQueue('crm.triar')).toBeTruthy()
  } finally { await boss.stop({ graceful: false }) }
})
