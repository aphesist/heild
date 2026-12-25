import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HOJE_TS } from '@heild/dominio'
import { fixarHoje } from '@heild/timesheet'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { limpezaDoTimesheet, passoDoTimesheet } from '../src/timesheet.ts'
import { derivar, doItem } from './timesheet-ajuda.ts'

/**
 * "Sem registro": o mesmo intervalo não é perguntado duas vezes, e "o dia já passou" segue um
 * relógio só, que na demonstração é o dia da tela.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string
let bruna: string

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  bruna = await entrar(app, { escritorio_id: ESC, usuario_id: 'u9' })
})
afterAll(() => app.close())

// O relógio da derivação vai injetado: os dias abaixo já passaram para ele, e a semente não os usa.
const AGORA = Date.parse('2026-12-10T12:00:00-03:00')
const h = (dia: string, hora: string) => `${dia}T${hora}:00-03:00`

let n = 0
const sessao = (dia: string, de: string, ate: string) => banco()`
  insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, rotulo, origem, inicio, fim, confianca)
  values (${ESC}, ${`ss-lac-${++n}`}, 'pessoa', 'u9', 'u9', 'fiscal', 'teste', 'plataforma', ${h(dia, de)}, ${h(dia, ate)}, 'automatica')`

/** O dia cheio menos um buraco, de 10:10 a 10:45. */
async function diaComUmBuraco(dia: string) {
  await sessao(dia, '08:00', '10:10')
  await sessao(dia, '10:45', '12:00')
  await sessao(dia, '13:00', '18:00')
}

async function item(dia: string, de: string, ate: string, o: { tipo?: string; situacao?: string; chave?: string } = {}) {
  const id = `ic-lac-${++n}`
  await banco()`
    insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em, chave_derivacao)
    values (${ESC}, ${id}, 'u9', 'fiscal', ${dia}, ${h(dia, de)}, ${h(dia, ate)}, ${o.tipo ?? 'buraco'}, ${id}, 'teste', ${o.situacao ?? 'pendente'}, now() + interval '7 days', ${o.chave ?? null})`
  return id
}

const abertos = async (usuario: string, dia: string) =>
  (
    await banco()`
      select id, tipo, chave_derivacao, to_char(inicio at time zone 'America/Sao_Paulo', 'HH24:MI') as de, to_char(fim at time zone 'America/Sao_Paulo', 'HH24:MI') as ate
      from item_confirmacao where escritorio_id = ${ESC} and usuario_id = ${usuario} and dia = ${dia} and situacao in ('pendente','marcado') order by inicio, id`
  ).map((i) => ({ id: String(i.id), tipo: String(i.tipo), derivado: !!i.chave_derivacao, faixa: `${i.de}-${i.ate}` }))

describe('o relógio de "o dia já passou"', () => {
  it('na demonstração, o dia da tela não vira "sem registro" quando o relógio da derivação passa (o roteiro s06)', async () => {
    const antes = await abertos('u1', HOJE_TS)
    // Confirmar o DAS, como no roteiro, marca o dia; o relógio do processo deriva em seguida.
    const r = await ferramenta(app, adm, 'timesheet.confirmar', await doItem('ic-s06-c3'))
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const marcas = await banco()`select 1 from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u1' and dia = ${HOJE_TS}`
    expect(marcas).toHaveLength(1)
    await passoDoTimesheet(sqlApi())
    expect(await abertos('u1', HOJE_TS)).toEqual(antes.filter((i) => i.id !== 'ic-s06-c3'))
  })

  it('fora da demonstração, vale o relógio: o dia anterior vira "sem registro" e o de hoje não', async () => {
    fixarHoje(null)
    try {
      await diaComUmBuraco('2026-11-23')
      await derivar(ESC, 'u9', '2026-11-23', '2026-11-23', Date.parse(h('2026-11-23', '23:00')))
      expect(await abertos('u9', '2026-11-23')).toEqual([])
      await derivar(ESC, 'u9', '2026-11-23', '2026-11-23', Date.parse(h('2026-11-24', '00:05')))
      expect(await abertos('u9', '2026-11-23')).toMatchObject([{ tipo: 'buraco', faixa: '10:10-10:45' }])
    } finally {
      fixarHoje(HOJE_TS)
    }
  })
})

describe('o prazo dos itens segue o mesmo relógio', () => {
  const pendentesDaSemente = async () =>
    (await banco()`select id from item_confirmacao where escritorio_id = ${ESC} and usuario_id = 'u1' and id like 'ic-s06-%' and situacao in ('pendente','marcado') order by id`).map((i) => String(i.id))

  it('na demonstração, a limpeza e o reconstruir não vencem os itens da semente (o contador do s06)', async () => {
    const antes = await pendentesDaSemente()
    expect(antes.length).toBeGreaterThan(0)
    await limpezaDoTimesheet(sqlApi())
    expect(await pendentesDaSemente()).toEqual(antes)
    const r = await ferramenta(app, adm, 'timesheet.reconstruir', { de: '2026-11-12', ate: HOJE_TS, usuario_id: 'u1' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados.expirados).toBe(0)
  })

  it('o item que o servidor cria na demonstração vence sete dias depois do dia da tela', async () => {
    const r = await ferramenta(app, bruna, 'timesheet.nao_era_esta', { inicio: h(HOJE_TS, '07:00'), fim: h(HOJE_TS, '07:30') })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [i] = await banco()`select to_char(expira_em at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia from item_confirmacao where escritorio_id = ${ESC} and usuario_id = 'u9' and tipo = 'nao_era_esta'`
    expect(i.dia).toBe('2026-11-25')
  })

  it('fora da demonstração, o prazo vence pelo relógio', async () => {
    fixarHoje(null)
    try {
      const id = await item('2026-12-04', '10:00', '10:30')
      await banco()`update item_confirmacao set expira_em = ${new Date(AGORA - 60_000).toISOString()} where id = ${id}`
      await limpezaDoTimesheet(sqlApi(), AGORA)
      expect(await abertos('u9', '2026-12-04')).toEqual([])
    } finally {
      fixarHoje(HOJE_TS)
    }
  })
})

describe('um intervalo, uma pergunta', () => {
  beforeAll(() => fixarHoje(null))
  afterAll(() => fixarHoje(HOJE_TS))
  const derivarDia = (dia: string) => derivar(ESC, 'u9', dia, dia, AGORA)

  it('o que já está num item aberto, com ou sem chave da derivação, não vira outro', async () => {
    const dia = '2026-11-24'
    await diaComUmBuraco(dia)
    const jaHavia = await item(dia, '10:10', '10:45')
    await derivarDia(dia)
    await derivarDia(dia)
    expect(await abertos('u9', dia)).toEqual([{ id: jaHavia, tipo: 'buraco', derivado: false, faixa: '10:10-10:45' }])
  })

  it('item de outro tipo também desconta: sobra só o pedaço que ninguém pergunta', async () => {
    const dia = '2026-11-25'
    await diaComUmBuraco(dia)
    await item(dia, '10:10', '10:30', { tipo: 'portal' })
    await derivarDia(dia)
    expect((await abertos('u9', dia)).map((i) => `${i.tipo} ${i.faixa}`)).toEqual(['portal 10:10-10:30', 'buraco 10:30-10:45'])
  })

  it('o "sem registro" descartado não volta, mesmo que o começo do intervalo mude', async () => {
    const dia = '2026-11-26'
    await diaComUmBuraco(dia)
    await item(dia, '10:00', '10:45', { situacao: 'descartado' })
    await derivarDia(dia)
    expect(await abertos('u9', dia)).toEqual([])
  })

  it('a repetida que a derivação já tinha criado vence na derivação seguinte', async () => {
    const dia = '2026-11-27'
    await diaComUmBuraco(dia)
    await derivarDia(dia)
    expect(await abertos('u9', dia)).toHaveLength(1)
    await item(dia, '10:10', '10:45', { tipo: 'portal' })
    await derivarDia(dia)
    expect((await abertos('u9', dia)).map((i) => i.tipo)).toEqual(['portal'])
  })

  it('duas derivações ao mesmo tempo criam um item só', async () => {
    const dia = '2026-11-30'
    await diaComUmBuraco(dia)
    await Promise.all([derivarDia(dia), derivarDia(dia)])
    expect(await abertos('u9', dia)).toHaveLength(1)
  })

  it('derivar enquanto a pessoa confirma não cria repetida nem dobra a hora', async () => {
    const dia = '2026-12-01'
    await diaComUmBuraco(dia)
    const id = await item(dia, '10:10', '10:45')
    const partes = [{ inicio: h(dia, '10:10'), fim: h(dia, '10:45'), atividade_id: 'INT-REUNIAO', rotulo: 'interno', cliente_id: null }]
    const [r] = await Promise.all([ferramenta(app, bruna, 'timesheet.confirmar', { ...(await doItem(id)), partes }), derivarDia(dia)])
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    await derivarDia(dia)
    expect(await abertos('u9', dia)).toEqual([])
    const [soma] = await banco()`select count(*)::int as n from sessao_trabalho where usuario_dono_id = 'u9' and confianca = 'confirmada' and substituida_por is null and inicio >= ${h(dia, '00:00')} and inicio < ${h(dia, '23:59')}`
    expect(soma.n).toBe(1)
  })

  it('o banco recusa a segunda pergunta aberta, em seguida ou ao mesmo tempo', async () => {
    const dia = '2026-12-02'
    await item(dia, '10:10', '10:45')
    await expect(item(dia, '10:30', '11:00', { tipo: 'sem_pista', situacao: 'marcado' })).rejects.toThrow(/e7a_sem_registro_uma_vez/)
    const juntas = await Promise.allSettled([item(dia, '14:00', '14:30'), item(dia, '14:00', '14:30')])
    expect(juntas.map((j) => j.status).sort()).toEqual(['fulfilled', 'rejected'])
    // Encostadas não se cruzam; resolvida não conta.
    await item(dia, '10:45', '11:00')
    await item(dia, '10:10', '10:45', { situacao: 'expirado' })
    expect((await abertos('u9', dia)).map((i) => i.faixa)).toEqual(['10:10-10:45', '10:45-11:00', '14:00-14:30'])
  })

  it('a migração deixa uma aberta de cada repetida e não mexe no que já foi respondido', async () => {
    const dia = '2026-12-03'
    await banco()`alter table item_confirmacao drop constraint e7a_sem_registro_uma_vez`
    await item(dia, '10:10', '10:45', { chave: 'buraco:a' })
    const semente = await item(dia, '10:10', '10:45')
    await item(dia, '17:30', '18:00', { chave: 'buraco:b' })
    const semPista = await item(dia, '17:30', '18:00', { tipo: 'sem_pista' })
    // Entre duas abertas, a marcada pela pessoa fica, mesmo vinda da derivação.
    const marcada = await item(dia, '14:00', '14:30', { chave: 'buraco:c', situacao: 'marcado' })
    await item(dia, '14:00', '14:30')
    // A que outra já respondida cobre vence; a respondida fica como está.
    const respondida = await item(dia, '09:00', '09:30', { situacao: 'confirmado' })
    await item(dia, '09:00', '09:30', { chave: 'buraco:d', situacao: 'marcado' })
    const descartada = await item(dia, '15:00', '16:00', { situacao: 'descartado' })
    await item(dia, '15:10', '15:40')
    // Só encosta na respondida, ou passa dela: continua perguntando.
    const alem = await item(dia, '15:50', '16:20')
    await banco().unsafe(readFileSync(new URL('../../app/supabase/migrations/20261224120000_e7a_sem_registro_uma_vez.sql', import.meta.url), 'utf8'))
    expect((await abertos('u9', dia)).map((i) => i.id)).toEqual([semente, marcada, alem, semPista])
    const ficaram = await banco()`select id, situacao from item_confirmacao where id in (${respondida}, ${descartada}) order by id`
    expect(ficaram.map((i) => i.situacao)).toEqual(['confirmado', 'descartado'])
  })
})
