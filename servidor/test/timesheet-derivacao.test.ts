import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { passoDoTimesheet } from '../src/timesheet.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { derivar, eventoDePessoa, sessoesDe, sinais } from './timesheet-ajuda.ts'

/**
 * Sessões de trabalho a partir dos eventos (ARQUITETURA 5.4; subplano 05), contra o Postgres
 * real: repetir não muda nada, evento fora de ordem, virada de dia no fuso do escritório,
 * período fechado e o que a pessoa já decidiu.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string
let rafael: string

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
})
afterAll(() => app.close())

// 08/12/2026, terça; o escritório é de São Paulo (-03:00).
const h = (dia: string, hora: string) => `2026-12-${dia}T${hora}:00-03:00`
const iso = (s: string) => new Date(s).toISOString()

describe('derivação', () => {
  it('uma tarefa iniciada e concluída, com sinais, vira uma sessão medida; repetir não muda nada', async () => {
    await eventoDePessoa(ESC, 'u7', 'tarefa.iniciar', h('08', '09:00'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await sinais(ESC, 'u7', h('08', '09:01'), h('08', '09:29'), { tarefa_id: 't3', cliente_id: 'c3' })
    await eventoDePessoa(ESC, 'u7', 'tarefa.concluir', h('08', '09:30'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    const primeira = await derivar(ESC, 'u7', '2026-12-08', '2026-12-08')
    expect(primeira.novas).toBe(1)
    const antes = await sessoesDe(ESC, 'u7', h('08', '00:00'), h('09', '00:00'))
    expect(antes).toEqual([expect.objectContaining({ tarefa_id: 't3', cliente_id: 'c3', atividade_id: 'FIS-010', origem: 'plataforma', confianca: 'automatica', inicio: iso(h('08', '09:00')), fim: iso(h('08', '09:30')), fora_da_jornada: false })])

    const segunda = await derivar(ESC, 'u7', '2026-12-08', '2026-12-08')
    expect(segunda).toMatchObject({ novas: 0, ajustadas: 0, substituidas: 0 })
    expect(await sessoesDe(ESC, 'u7', h('08', '00:00'), h('09', '00:00'))).toEqual(antes)
  })

  it('evento que chega fora de ordem entra no lugar, sem mexer no que já estava', async () => {
    const [antes] = await sessoesDe(ESC, 'u7', h('08', '00:00'), h('09', '00:00'))
    // Chega depois (buffer, rede): os eventos fora de ordem e os sinais do mesmo período.
    await sinais(ESC, 'u7', h('08', '14:01'), h('08', '14:39'), { tarefa_id: 't5', cliente_id: 'c5' })
    await eventoDePessoa(ESC, 'u7', 'tarefa.concluir', h('08', '14:40'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u7', 'tarefa.iniciar', h('08', '14:00'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await derivar(ESC, 'u7', '2026-12-08', '2026-12-08')
    const depois = await sessoesDe(ESC, 'u7', h('08', '00:00'), h('09', '00:00'))
    expect(depois.map((s) => s.tarefa_id)).toEqual(['t3', 't5'])
    expect(depois[0]).toEqual(antes)
    expect(depois[1]).toMatchObject({ cliente_id: 'c5', inicio: iso(h('08', '14:00')), fim: iso(h('08', '14:40')), confianca: 'automatica' })
  })

  it('sem sinal nenhum no dia, o intervalo entre iniciar e concluir é estimado, para a pessoa confirmar', async () => {
    await eventoDePessoa(ESC, 'u7', 'tarefa.iniciar', h('11', '10:00'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u7', 'tarefa.concluir', h('11', '10:45'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await derivar(ESC, 'u7', '2026-12-11', '2026-12-11')
    expect(await sessoesDe(ESC, 'u7', h('11', '00:00'), h('12', '00:00'))).toEqual([expect.objectContaining({ confianca: 'estimada', inicio: iso(h('11', '10:00')), fim: iso(h('11', '10:45')) })])
  })

  it('a meia-noite do escritório (não a do UTC) divide a sessão em dois dias', async () => {
    await eventoDePessoa(ESC, 'u7', 'tarefa.iniciar', h('09', '23:50'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await sinais(ESC, 'u7', h('09', '23:51'), h('10', '00:09'), { tarefa_id: 't3', cliente_id: 'c3' })
    await eventoDePessoa(ESC, 'u7', 'tarefa.concluir', h('10', '00:10'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await derivar(ESC, 'u7', '2026-12-09', '2026-12-10')
    const s = await sessoesDe(ESC, 'u7', h('09', '00:00'), h('11', '00:00'))
    expect(s.map((x) => [x.inicio, x.fim, x.fora_da_jornada])).toEqual([
      [iso(h('09', '23:50')), iso(h('10', '00:00')), true],
      [iso(h('10', '00:00')), iso(h('10', '00:10')), true],
    ])
    expect((await derivar(ESC, 'u7', '2026-12-09', '2026-12-10')).novas).toBe(0)
  })

  it('o que a pessoa decidiu não volta: confirmada e descartada ficam como estão', async () => {
    const [primeira, segunda] = await sessoesDe(ESC, 'u7', h('08', '00:00'), h('09', '00:00'))
    const c = await ferramenta(app, rafael, 'timesheet.confirmar', { sessao_id: segunda.id })
    expect(c.status, JSON.stringify(c.corpo)).toBe(200)
    const d = await ferramenta(app, rafael, 'timesheet.descartar', { sessao_id: primeira.id })
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    const r = await derivar(ESC, 'u7', '2026-12-08', '2026-12-08')
    expect(r).toMatchObject({ novas: 0, ajustadas: 0, substituidas: 0 })
    const vivas = await sessoesDe(ESC, 'u7', h('08', '00:00'), h('09', '00:00'))
    expect(vivas.map((s) => [s.origem, s.confianca])).toEqual([['confirmacao', 'confirmada']])
  })

  it('competência fechada: nada se deriva nem se grava nela', async () => {
    await eventoDePessoa(ESC, 'u7', 'tarefa.iniciar', '2026-10-06T09:00:00-03:00', { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u7', 'tarefa.concluir', '2026-10-06T10:00:00-03:00', { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    const antes = await sessoesDe(ESC, 'u7', '2026-10-06T00:00:00-03:00', '2026-10-07T00:00:00-03:00')
    expect((await derivar(ESC, 'u7', '2026-10-06', '2026-10-06')).novas).toBe(0)
    expect(await sessoesDe(ESC, 'u7', '2026-10-06T00:00:00-03:00', '2026-10-07T00:00:00-03:00')).toEqual(antes)
    const lancamento = await ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c3', inicio: '2026-10-06T14:00:00-03:00', fim: '2026-10-06T15:00:00-03:00' })
    expect(lancamento.status).toBe(422)
    expect(lancamento.corpo.codigo).toBe('COMPETENCIA_FECHADA')
    const custo = await ferramenta(app, adm, 'custo_hora.definir', { competencia: '2026-10', modo: 'direto', valor: 200 })
    expect(custo.corpo.codigo).toBe('COMPETENCIA_FECHADA')
  })

  it('o evento da API deixa o dia pendente e o relógio deriva', async () => {
    const criada = await ferramenta(app, rafael, 'tarefa.criar', { setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Apuração do teste', cliente_id: 'c3', responsavel_tipo: 'usuario', responsavel_id: 'u7' })
    expect(criada.status, JSON.stringify(criada.corpo)).toBe(200)
    const id = criada.corpo.linhas.tarefa[0].id as string
    expect((await ferramenta(app, rafael, 'tarefa.iniciar', { tarefa_id: id })).status).toBe(200)
    const pendentes = () => banco()`select dia from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u7'`
    expect((await pendentes()).length).toBeGreaterThan(0)
    await passoDoTimesheet(sqlApi())
    expect((await pendentes()).length).toBe(0)
    const [s] = await banco()`select origem, derivacao, ao_vivo from sessao_trabalho where escritorio_id = ${ESC} and tarefa_id = ${id}`
    // Recém-iniciada: dura menos de um minuto, ainda não conta.
    expect(s).toBeUndefined()
  })

  it('reconstruir o escritório agenda os dias com rastro e o relógio deriva', async () => {
    await eventoDePessoa(ESC, 'u3', 'tarefa.iniciar', h('03', '09:00'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u3', 'tarefa.concluir', h('03', '09:20'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC}`
    const r = await ferramenta(app, adm, 'timesheet.reconstruir', { de: '2026-12-03', ate: '2026-12-03' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await sessoesDe(ESC, 'u3', h('03', '00:00'), h('04', '00:00'))).toEqual([])
    await passoDoTimesheet(sqlApi())
    expect(await sessoesDe(ESC, 'u3', h('03', '00:00'), h('04', '00:00'))).toEqual([expect.objectContaining({ inicio: iso(h('03', '09:00')), fim: iso(h('03', '09:20')), confianca: 'estimada' })])
  })

  it('a cadeia de eventos continua íntegra depois de tudo', async () => {
    const r = await ferramenta(app, adm, 'auditoria.verificar_cadeia', {})
    expect(r.corpo.dados.integra ?? r.corpo.dados.ok).toBeTruthy()
  })
})
