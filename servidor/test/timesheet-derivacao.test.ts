import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { derivarPendentes } from '@heild/timesheet'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { sqlAdmin } from '../src/banco/pg.ts'
import { passoDoTimesheet } from '../src/timesheet.ts'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { derivar, eventoDePessoa, sessoesDe, sinais, daSessao } from './timesheet-ajuda.ts'

/**
 * Sessões de trabalho a partir dos eventos (ARQUITETURA 5.4; subplano 05), contra o Postgres
 * real: repetir não muda nada, evento fora de ordem, virada de dia no fuso do escritório,
 * período fechado e o que a pessoa já decidiu.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string
let rafael: string
let bruna: string // u9: o tempo dos casos de derivação (nenhum outro arquivo grava nestas datas)

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
  bruna = await entrar(app, { escritorio_id: ESC, usuario_id: 'u9' })
})
afterAll(() => app.close())

// Datas relativas (nunca fixas: itens vencem e o relógio é o de verdade). O escritório é de
// São Paulo (-03:00); os nomes são os dias de duas semanas atrás.
const hoje = new Date()
const segunda = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() - ((hoje.getUTCDay() + 6) % 7) - 14))
const mais = (n: number) => new Date(segunda.getTime() + n * 86_400_000).toISOString().slice(0, 10)
const DIA = { anterior: mais(-4), depois: mais(-3), seg: mais(0), ter: mais(1), qua: mais(2), qui: mais(3), sex: mais(4), sab: mais(5) }
const h = (dia: keyof typeof DIA, hora: string) => `${DIA[dia]}T${hora}:00-03:00`
const iso = (s: string) => new Date(s).toISOString()

describe('derivação', () => {
  it('uma tarefa iniciada e concluída, com sinais, vira uma sessão medida; repetir não muda nada', async () => {
    await eventoDePessoa(ESC, 'u9', 'tarefa.iniciar', h('ter', '09:00'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await sinais(ESC, 'u9', h('ter', '09:01'), h('ter', '09:29'), { tarefa_id: 't3', cliente_id: 'c3' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.concluir', h('ter', '09:30'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    const primeira = await derivar(ESC, 'u9', DIA.ter, DIA.ter)
    expect(primeira.novas).toBe(1)
    const antes = await sessoesDe(ESC, 'u9', h('ter', '00:00'), h('qua', '00:00'))
    expect(antes).toEqual([expect.objectContaining({ tarefa_id: 't3', cliente_id: 'c3', atividade_id: 'FIS-010', origem: 'plataforma', confianca: 'automatica', inicio: iso(h('ter', '09:00')), fim: iso(h('ter', '09:30')), fora_da_jornada: false })])

    const segunda = await derivar(ESC, 'u9', DIA.ter, DIA.ter)
    expect(segunda).toMatchObject({ novas: 0, ajustadas: 0, substituidas: 0 })
    expect(await sessoesDe(ESC, 'u9', h('ter', '00:00'), h('qua', '00:00'))).toEqual(antes)
  })

  it('evento que chega fora de ordem entra no lugar, sem mexer no que já estava', async () => {
    const [antes] = await sessoesDe(ESC, 'u9', h('ter', '00:00'), h('qua', '00:00'))
    // Chega depois (buffer, rede): os eventos fora de ordem e os sinais do mesmo período.
    await sinais(ESC, 'u9', h('ter', '14:01'), h('ter', '14:39'), { tarefa_id: 't5', cliente_id: 'c5' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.concluir', h('ter', '14:40'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.iniciar', h('ter', '14:00'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await derivar(ESC, 'u9', DIA.ter, DIA.ter)
    const depois = await sessoesDe(ESC, 'u9', h('ter', '00:00'), h('qua', '00:00'))
    expect(depois.map((s) => s.tarefa_id)).toEqual(['t3', 't5'])
    expect(depois[0]).toEqual(antes)
    expect(depois[1]).toMatchObject({ cliente_id: 'c5', inicio: iso(h('ter', '14:00')), fim: iso(h('ter', '14:40')), confianca: 'automatica' })
  })

  it('sem sinal nenhum no dia, o intervalo entre iniciar e concluir é estimado, para a pessoa confirmar', async () => {
    await eventoDePessoa(ESC, 'u9', 'tarefa.iniciar', h('sex', '10:00'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.concluir', h('sex', '10:45'), { resultado_ref: 't5', cliente_id: 'c5', setor_id: 'fiscal' })
    await derivar(ESC, 'u9', DIA.sex, DIA.sex)
    expect(await sessoesDe(ESC, 'u9', h('sex', '00:00'), h('sab', '00:00'))).toEqual([expect.objectContaining({ confianca: 'estimada', inicio: iso(h('sex', '10:00')), fim: iso(h('sex', '10:45')) })])
  })

  it('um pulso isolado de outro portal, horas depois, não apaga a manhã estimada', async () => {
    await eventoDePessoa(ESC, 'u4', 'tarefa.iniciar', h('seg', '09:00'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u4', 'tarefa.concluir', h('seg', '11:00'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    const manha = [expect.objectContaining({ confianca: 'estimada', inicio: iso(h('seg', '09:00')), fim: iso(h('seg', '11:00')) })]
    await derivar(ESC, 'u4', DIA.seg, DIA.seg)
    expect(await sessoesDe(ESC, 'u4', h('seg', '00:00'), h('ter', '00:00'))).toEqual(manha)
    await sinais(ESC, 'u4', h('seg', '15:00'), h('seg', '15:00'), { cliente_id: 'c5', fonte: 'extensao', portal: 'eCAC', tela: null })
    await derivar(ESC, 'u4', DIA.seg, DIA.seg)
    expect(await sessoesDe(ESC, 'u4', h('seg', '00:00'), h('ter', '00:00'))).toEqual(manha)
  })

  it('o pulso atrasado mede o trecho que cobre e não apaga o resto: a decisão é por trecho', async () => {
    await sinais(ESC, 'u4', h('seg', '09:30'), h('seg', '10:00'), { tarefa_id: 't3', cliente_id: 'c3' })
    await derivar(ESC, 'u4', DIA.seg, DIA.seg)
    const s = await sessoesDe(ESC, 'u4', h('seg', '00:00'), h('ter', '00:00'))
    expect(s.map((x) => [x.confianca, x.inicio, x.fim])).toEqual([
      ['estimada', iso(h('seg', '09:00')), iso(h('seg', '09:30'))],
      ['automatica', iso(h('seg', '09:30')), iso(h('seg', '10:00'))],
      ['estimada', iso(h('seg', '10:00')), iso(h('seg', '11:00'))],
    ])
    expect(await derivar(ESC, 'u4', DIA.seg, DIA.seg)).toMatchObject({ novas: 0, ajustadas: 0, substituidas: 0 })
  })

  it('a meia-noite do escritório (não a do UTC) divide a sessão em dois dias', async () => {
    await eventoDePessoa(ESC, 'u9', 'tarefa.iniciar', h('qua', '23:50'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await sinais(ESC, 'u9', h('qua', '23:51'), h('qui', '00:09'), { tarefa_id: 't3', cliente_id: 'c3' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.concluir', h('qui', '00:10'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await derivar(ESC, 'u9', DIA.qua, DIA.qui)
    const s = await sessoesDe(ESC, 'u9', h('qua', '00:00'), h('sex', '00:00'))
    expect(s.map((x) => [x.inicio, x.fim, x.fora_da_jornada])).toEqual([
      [iso(h('qua', '23:50')), iso(h('qui', '00:00')), true],
      [iso(h('qui', '00:00')), iso(h('qui', '00:10')), true],
    ])
    expect((await derivar(ESC, 'u9', DIA.qua, DIA.qui)).novas).toBe(0)
  })

  it('o que a pessoa decidiu não volta: confirmada e descartada ficam como estão', async () => {
    const [primeira, segunda] = await sessoesDe(ESC, 'u9', h('ter', '00:00'), h('qua', '00:00'))
    const c = await ferramenta(app, bruna, 'timesheet.confirmar', { ...(await daSessao(segunda.id)) })
    expect(c.status, JSON.stringify(c.corpo)).toBe(200)
    const d = await ferramenta(app, bruna, 'timesheet.descartar', { ...(await daSessao(primeira.id)) })
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    const r = await derivar(ESC, 'u9', DIA.ter, DIA.ter)
    expect(r).toMatchObject({ novas: 0, ajustadas: 0, substituidas: 0 })
    const vivas = await sessoesDe(ESC, 'u9', h('ter', '00:00'), h('qua', '00:00'))
    expect(vivas.map((s) => [s.origem, s.confianca])).toEqual([['confirmacao', 'confirmada']])
  })

  it('competência fechada: nada se deriva nem se grava nela', async () => {
    await eventoDePessoa(ESC, 'u9', 'tarefa.iniciar', '2026-10-06T09:00:00-03:00', { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.concluir', '2026-10-06T10:00:00-03:00', { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    const antes = await sessoesDe(ESC, 'u9', '2026-10-06T00:00:00-03:00', '2026-10-07T00:00:00-03:00')
    expect((await derivar(ESC, 'u9', '2026-10-06', '2026-10-06')).novas).toBe(0)
    expect(await sessoesDe(ESC, 'u9', '2026-10-06T00:00:00-03:00', '2026-10-07T00:00:00-03:00')).toEqual(antes)
    const lancamento = await ferramenta(app, bruna, 'timesheet.lancar', { cliente_id: 'c3', inicio: '2026-10-06T14:00:00-03:00', fim: '2026-10-06T15:00:00-03:00' })
    expect(lancamento.status).toBe(422)
    expect(lancamento.corpo.codigo).toBe('COMPETENCIA_FECHADA')
    // O custo-hora é a exceção: a vigência pode ser de mês fechado (a fotografia guarda o que usou).
    const custo = await ferramenta(app, adm, 'custo_hora.definir', { competencia: '2026-10', modo: 'direto', valor: 200 })
    expect(custo.status, JSON.stringify(custo.corpo)).toBe(200)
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
    await eventoDePessoa(ESC, 'u3', 'tarefa.iniciar', h('anterior', '09:00'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u3', 'tarefa.concluir', h('anterior', '09:20'), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC}`
    const r = await ferramenta(app, adm, 'timesheet.reconstruir', { de: DIA.anterior, ate: DIA.anterior })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await sessoesDe(ESC, 'u3', h('anterior', '00:00'), h('depois', '00:00'))).toEqual([])
    await passoDoTimesheet(sqlApi())
    expect(await sessoesDe(ESC, 'u3', h('anterior', '00:00'), h('depois', '00:00'))).toEqual([expect.objectContaining({ inicio: iso(h('anterior', '09:00')), fim: iso(h('anterior', '09:20')), confianca: 'estimada' })])
  })

  it('o relógio de um passo demorado é o do momento de cada pessoa, não o do começo', async () => {
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC}`
    // Um trabalho que acontece enquanto o passo já está rodando (cinco minutos à frente do começo).
    // O começo do passo é injetado, às 9h da véspera: perto do almoço ou da meia-noite o trecho de
    // seis minutos não viraria sessão, e o teste dependeria da hora em que roda.
    const real = Date.now.bind(Date)
    const vespera = new Date(real() - 86_400_000).toISOString().slice(0, 10)
    const ligado = real()
    const comeco = Date.parse(`${vespera}T09:00:00-03:00`)
    const em = (min: number) => new Date(comeco + min * 60_000).toISOString()
    await eventoDePessoa(ESC, 'u9', 'tarefa.iniciar', em(2), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    await eventoDePessoa(ESC, 'u9', 'tarefa.concluir', em(8), { resultado_ref: 't3', cliente_id: 'c3', setor_id: 'fiscal' })
    let adiante = 0
    const relogio = vi.spyOn(Date, 'now').mockImplementation(() => comeco + (real() - ligado) + adiante)
    try {
      await derivarPendentes(async (esc, fazer) => {
        const r = await noEscritorio(sqlApi(), { sub: 'sistema:timesheet', escritorio_id: esc }, fazer)
        adiante = 10 * 60_000
        return r
      }, ESC)
    } finally {
      relogio.mockRestore()
    }
    const [{ n }] = await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u9' and inicio >= ${em(0)} and substituida_por is null`
    expect(n).toBeGreaterThan(0)
  })

  it('o encerramento da tarefa aberta se acha por índice', async () => {
    const plano = await sqlAdmin().begin(async (tx) => {
      await tx`set local enable_seqscan = off`
      return tx`explain select 1 from evento where escritorio_id = ${ESC} and resultado_ref = 't3' and resultado = 'ok' and ferramenta in ('tarefa.concluir') and criado_em >= ${h('ter', '09:00')} and criado_em < ${h('qua', '09:00')} limit 1`
    })
    expect(plano.map((l) => String(l['QUERY PLAN'])).join('\n')).toContain('evento_por_resultado')
  })

  it('portal sem tarefa vira item do setor da pessoa, e o resumo do portal tem id opaco', async () => {
    const dia = mais(-7)
    const em = (hora: string) => `${dia}T${hora}:00-03:00`
    await sinais(ESC, 'u9', em('10:00'), em('10:20'), { fonte: 'extensao', portal: 'eCAC', tela: null, naHora: true })
    await derivar(ESC, 'u9', dia, dia)
    const itens = await banco()`select setor_id, tipo from item_confirmacao where escritorio_id = ${ESC} and usuario_id = 'u9' and dia = ${dia}`
    expect(itens.length).toBeGreaterThan(0)
    expect([...new Set(itens.map((i) => i.setor_id))]).toEqual(['bpo_financeiro'])
    const portais = await banco()`select id from pulso_portal where escritorio_id = ${ESC} and usuario_id = 'u9' and dia = ${dia}`
    expect(portais.length).toBe(1)
    expect(portais[0].id).toMatch(/^pp-[0-9a-f-]{36}$/)
    await derivar(ESC, 'u9', dia, dia)
    expect(await banco()`select id from pulso_portal where escritorio_id = ${ESC} and usuario_id = 'u9' and dia = ${dia}`).toEqual(portais)
  })

  it('portal com identificador que não se resolve encerra a sessão: não vira hora do cliente aberto', async () => {
    const dia = mais(-6)
    const em = (hora: string) => `${dia}T${hora}:00-03:00`
    await sinais(ESC, 'u9', em('09:00'), em('09:30'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
    await sinais(ESC, 'u9', em('09:32'), em('09:50'), { fonte: 'extensao', portal: 'eCAC', tela: null, cliente_nao_resolvido: true, naHora: true, dispositivo_id: 'ext' })
    await derivar(ESC, 'u9', dia, dia)
    const s = await sessoesDe(ESC, 'u9', em('00:00'), em('23:00'))
    expect(s.map((x) => [x.cliente_id, x.inicio, x.fim])).toEqual([['c3', iso(em('09:00')), iso(em('09:32'))]])
  })

  it('pulso que chega atrasado não mede: o que só ele sustenta é estimado', async () => {
    const dia = mais(-5)
    const em = (hora: string) => `${dia}T${hora}:00-03:00`
    await sinais(ESC, 'u9', em('09:00'), em('09:20'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
    await sinais(ESC, 'u9', em('09:22'), em('09:40'), { fonte: 'extensao', portal: 'eCAC', tela: null, cliente_id: 'c3', dispositivo_id: 'ext' })
    await derivar(ESC, 'u9', dia, dia)
    const s = await sessoesDe(ESC, 'u9', em('00:00'), em('23:00'))
    expect(s.map((x) => [x.confianca, x.inicio, x.fim])).toEqual([
      ['automatica', iso(em('09:00')), iso(em('09:20'))],
      ['estimada', iso(em('09:20')), iso(em('09:40'))],
    ])
  })

  it('o medido tem teto por dia; o que passa fica para a pessoa confirmar', async () => {
    const dia = mais(-4)
    const em = (hora: string) => `${dia}T${hora}:00-03:00`
    const configurar = async (teto: number) => expect((await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: teto })).status).toBe(200)
    await configurar(4)
    try {
      await sinais(ESC, 'u9', em('08:00'), em('11:00'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
      await sinais(ESC, 'u9', em('13:00'), em('16:00'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
      await derivar(ESC, 'u9', dia, dia)
      const s = await sessoesDe(ESC, 'u9', em('00:00'), em('23:00'))
      const total = (c: string) => s.filter((x) => x.confianca === c).reduce((t, x) => t + (Date.parse(x.fim) - Date.parse(x.inicio)) / 3600_000, 0)
      expect([total('automatica'), total('estimada')]).toEqual([4, 2])
    } finally {
      await configurar(14)
    }
  })

  it('o que a sessão medida do cliente já conta não vira item de portal', async () => {
    const dia = mais(-3)
    const em = (hora: string) => `${dia}T${hora}:00-03:00`
    await sinais(ESC, 'u9', em('10:00'), em('10:30'), { cliente_id: 'c3', tela: 'crm', naHora: true })
    await sinais(ESC, 'u9', em('10:05'), em('10:25'), { fonte: 'extensao', portal: 'eCAC', tela: null, cliente_id: 'c3', naHora: true, dispositivo_id: 'ext' })
    await derivar(ESC, 'u9', dia, dia)
    expect(await banco()`select id from item_confirmacao where escritorio_id = ${ESC} and usuario_id = 'u9' and dia = ${dia} and tipo = 'portal'`).toEqual([])
  })

  it('a cadeia de eventos continua íntegra depois de tudo', async () => {
    const r = await ferramenta(app, adm, 'auditoria.verificar_cadeia', {})
    expect(r.corpo.dados.integra ?? r.corpo.dados.ok).toBeTruthy()
  })
})
