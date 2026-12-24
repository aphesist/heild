import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ContextoExec, Envelope } from '@heild/processos'
import { comA1, esperar, montar, notas, rodar, semearNotas, type Ambiente, type Semente } from './ambiente.ts'
import { chaveNFe, procNFe } from './documentos.ts'
import { simulador, type Simulador } from './simulador.ts'

/** O roteiro da chave do selo que vazou (BE-E4A.md), passo a passo, para a manifestação que pode ter saído. */
const [velha, nova] = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')]
const selo = { privada: velha.privateKey, publicas: [velha.publicKey] }
let m: Simulador
let a: Ambiente
let s: Semente & { admin: ContextoExec }

beforeAll(async () => {
  m = await simulador()
  a = await montar(m, { workers: true, selo })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  m.limpar()
  a.relogio.adiantado = 0
  Object.assign(selo, { privada: velha.privateKey })
  selo.publicas.splice(0, 9, velha.publicKey)
  s = await semearNotas(a)
})
const vazou = () => {
  Object.assign(selo, { privada: nova.privateKey })
  selo.publicas.splice(0, 9, nova.publicKey)
}

const eConsulta = (p: { caminho: string }) => /nfeconsulta/i.test(p.caminho)
const perguntas = () => m.pedidos('nfe').filter(eConsulta).length
const envios = () => m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento')).length
const dados = async (p: Promise<Envelope>) => {
  const r = await p
  if (r.resultado !== 'ok') throw new Error(JSON.stringify(r))
  return r.dados as any
}
const manifestacao = async () => (await notas(a, s.esc))[0]!.manifestacao as string
const linha = async () => (await a.sql`select * from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' order by criado_em limit 1`)[0]!

const pedir = async (nota_id: string, e: object = {}) => {
  const r = await a.registro.chamar(s.admin, 'notas.manifestar', { cliente_id: s.cliente, nota_id, evento: 'confirmada', ...e })
  const id = (r as unknown as { execucao_id: string }).execucao_id
  const ver = async () => (await a.sql`select estado, erro, cartao_id from execucao where id = ${id}`)[0] as { estado: string; erro: { codigo: string } | null; cartao_id: string }
  return { id, ver, em: (estado: string) => esperar(async () => (await ver()).estado === estado, 30_000) }
}
const aprovar = async (x: Awaited<ReturnType<typeof pedir>>) => {
  await x.em('aguardando_cartao')
  await a.motor.decidirCartao(s.admin, { cartao_id: (await x.ver()).cartao_id, decisao: 'aprovar' })
}
/** Aprovada com a chave velha, saiu, a resposta se perdeu e a SEFAZ não respondeu às perguntas: parada. `chegou`: ela registrou assim mesmo. */
const DOIS_DIAS_ATRAS = `${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00`
const chegaNota = async (numero = 1) => {
  m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe({ destinatario: s.cnpj, numero, em: DOIS_DIAS_ATRAS, valor: 70_000 }))
  await comA1(a, s)
  await rodar(a, s.esc)
  await esperar(async () => (await notas(a, s.esc)).length === 1)
  return (await notas(a, s.esc))[0]!.id as string
}
const parada = async (chegou: boolean) => {
  const n = await chegaNota()
  m.estado.derrubar_evento = chegou
  m.estado.antes = (p) => (eConsulta(p) && envios() ? { status: 503 } : !chegou && p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
  const x = await pedir(n)
  await aprovar(x)
  await esperar(async () => {
    await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
    return (await x.ver()).estado === 'falhou'
  }, 30_000)
  m.estado.derrubar_evento = false
  m.estado.antes = () => null
  expect(await linha()).toMatchObject({ pode_ter_saido: true })
  expect(m.eventos.size).toBe(chegou ? 1 : 0)
  return { n, x }
}
/** As consultas do documento, como estão escritas lá: o que ainda prende a troca. */
const prendem = async (troca_anterior: string, troca: string) => {
  const [, sql] = /```sql\n(-- Execuções com decisão assinada[\s\S]+?)```/.exec(readFileSync(new URL('../../../docs/backend/entregas/BE-E4A.md', import.meta.url), 'utf8'))!
  const consultas = sql!.split(';').filter((x) => x.trim())
  expect(consultas).toHaveLength(2)
  const [execucoes, mensagens] = await Promise.all(consultas.map((q) => a.sql.unsafe(q.replaceAll(':troca_anterior', `'${troca_anterior}'::timestamptz`).replaceAll(':troca', `'${troca}'::timestamptz`))))
  expect(mensagens!.filter((x) => x.escritorio_id === s.esc)).toEqual([])
  return execucoes!.filter((x) => x.escritorio_id === s.esc).map((x) => x.id as string)
}
const agora = async () => (await a.sql`select clock_timestamp()::text as t`)[0]!.t as string

describe('a chave do selo vazou, e a manifestação pode ter saído', () => {
  it('retomar não pergunta nada; pedir de novo pergunta, e a que tinha chegado aparece na nota', async () => {
    const { n, x } = await parada(true)
    vazou()
    const troca = await agora()
    expect(await prendem('-infinity', troca)).toEqual([x.id])
    a.relogio.passar(700)
    const antes = [perguntas(), envios()]
    await a.motor.retomar(s.admin, x.id)
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'CARTAO_SEM_SELO' })
    expect([perguntas(), envios()]).toEqual(antes)

    const y = await pedir(n)
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA' })
    await esperar(async () => (await manifestacao()) === 'confirmada')
    expect([envios(), m.eventos.size]).toEqual([antes[1], 1])
    // A parada antiga não se retoma mais, e não prende a troca seguinte: a chave dela já saiu.
    expect(await prendem(troca, await agora())).toEqual([])
  }, 90_000)

  it('a que não chegou: a pessoa diz que não saiu, desiste da parada, e o cartão novo sai', async () => {
    const { n, x } = await parada(false)
    vazou()
    // Logo depois do vazamento a última pergunta é recente: nada é perguntado, e a resposta diz a partir de quando.
    const recentes = perguntas()
    const cedo = await pedir(n)
    await cedo.em('falhou')
    expect((await cedo.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA', mensagem: expect.stringMatching(/um pedido novo depois das \d\d:\d\d pergunta de novo/) })
    expect(perguntas()).toBe(recentes)

    a.relogio.passar(700)
    const antes = perguntas()
    const y = await pedir(n)
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA' })
    await esperar(async () => perguntas() > antes && (await linha()).situacao === 'em_duvida')
    expect(await manifestacao()).not.toBe('confirmada')

    a.relogio.passar(700)
    const { parados } = await dados(a.registro.chamar(s.admin, 'conector.ver', {}))
    expect(parados[0].referencia).toBe(`NF-e 1, série 1, chave ${chaveNFe({ destinatario: s.cnpj, numero: 1, em: DOIS_DIAS_ATRAS, valor: 70_000 })}`)
    await dados(a.registro.chamar(s.admin, 'rotina.reprocessar', { id: parados[0].id, confirmo_que_nao_saiu: true, motivo: 'conferi no portal' }))
    await esperar(async () => (await linha()).pode_ter_saido === false)
    const saidas = envios()

    const z = await pedir(n, { desistir_da_parada: true })
    await aprovar(z)
    await z.em('concluida')
    expect([envios(), m.eventos.size, await manifestacao(), (await x.ver()).estado]).toEqual([saidas + 1, 1, 'confirmada', 'cancelada'])
  }, 90_000)

  it('a chave saiu com a anterior ainda nas tentativas: o pedido devolve ela mesma, e o seguinte diz o que fazer', async () => {
    const n = await chegaNota()
    // A SEFAZ não responde nada: a execução fica nas tentativas, sem nada ter saído.
    m.estado.antes = (p) => (eConsulta(p) || p.caminho.includes('RecepcaoEvento') ? { status: 503 } : null)
    const x = await pedir(n)
    await aprovar(x)
    await esperar(async () => (await a.sql`select 1 from pgboss.job where state = 'retry' and data ->> 'execucao_id' = ${x.id}`).length === 1, 30_000)
    vazou()
    m.estado.antes = () => null
    const y = await pedir(n)
    expect(y.id).toBe(x.id)
    await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'execucao_id' = ${x.id}`
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'CARTAO_SEM_SELO' })
    const z = await pedir(n)
    await z.em('falhou')
    expect((await z.ver()).erro).toMatchObject({ codigo: 'RETOMAR_ANTERIOR' })
    const w = await pedir(n, { desistir_da_parada: true })
    await aprovar(w)
    await w.em('concluida')
    expect([await manifestacao(), (await x.ver()).estado]).toEqual(['confirmada', 'cancelada'])
  }, 90_000)
})
