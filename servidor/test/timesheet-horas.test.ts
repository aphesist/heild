import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, banco, chave, entrar, ferramenta } from './ajuda.ts'
import { derivarPendentes } from '@heild/timesheet'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { derivar, doItem, doLote, sinais, daSessao } from './timesheet-ajuda.ts'

/**
 * Terceira revisão: as horas que contam de uma pessoa nunca se sobrepõem (e o banco garante), a
 * derivação não apaga o que já mediu, o identificador alheio não volta para o cliente da tarefa,
 * e cada um recebe só o que pode.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string // u1
let gestorContabil: string // u2
let marina: string // u8, BPO: os casos daqui são dela (nenhum outro arquivo grava tempo dela)
let ana: string // u3
let rafael: string // u7

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  gestorContabil = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
  marina = await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
  // A semente tem datas fixas e os dias daqui contam para trás de hoje: conforme a data em que roda,
  // um caía no outro e somava horas. Neste banco (cada arquivo tem o seu) sai o tempo da semente.
  await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id in ('u7', 'u8')`
})
afterAll(() => app.close())

// Datas relativas (o relógio é o de verdade) e de madrugada, onde a semente não tem nada.
const hoje = new Date()
const base = Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate())
const dia = (atras: number) => new Date(base - atras * 86_400_000).toISOString().slice(0, 10)
const h = (atras: number, hora: string) => `${dia(atras)}T${hora}:00-03:00`
const iso = (s: string) => new Date(s).toISOString()
const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)
const recusa = async (token: string, nome: string, corpo: Record<string, unknown>, trecho: string) => {
  const r = await ferramenta(app, token, nome, corpo)
  expect(r.status, JSON.stringify(r.corpo)).toBe(422)
  expect(r.corpo.mensagem).toContain(trecho)
}

const campos = (id: string, extra: Record<string, unknown>) => ({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u8', usuario_dono_id: 'u8', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: id, origem: 'plataforma', confianca: 'estimada', pacote: 'contabil', ...extra })
const sessao = (id: string, extra: Record<string, unknown>) => banco()`insert into sessao_trabalho ${banco()(campos(id, extra) as never)}`
/** Uma sessão medida, como a derivação a grava. */
const medida = (id: string, inicio: string, fim: string) => sessao(id, { confianca: 'automatica', derivacao: 'eventos', inicio, fim })
const linha = async (id: string) => (await banco()`select * from sessao_trabalho where id = ${id}`)[0]

/** As sessões vivas do dia: [confiança, início, fim, minutos]. */
const vivas = async (atras: number, dono = 'u8') =>
  (await banco()`select confianca, inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${dono} and substituida_por is null and inicio >= ${h(atras, '00:00')} and inicio < ${h(atras, '07:00')} order by inicio`).map((s) => ({
    confianca: String(s.confianca),
    inicio: iso(s.inicio as string),
    fim: iso(s.fim as string),
    minutos: (Date.parse(s.fim as string) - Date.parse(s.inicio as string)) / 60_000,
  }))
const contando = async (atras: number) => (await vivas(atras)).filter((s) => s.confianca !== 'estimada').reduce((t, s) => t + s.minutos, 0)
const parte = (inicio: string, fim: string) => ({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'parte', inicio, fim })

describe('as horas que contam não se sobrepõem', () => {
  it('"manter as duas" deixa a capturada como registro: confirmá-la depois não soma', async () => {
    await medida('ss-h-medida', h(2, '01:00'), h(2, '02:00'))
    ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(2, '01:00'), fim: h(2, '02:00'), sobreposicao: 'manter' }))
    expect((await linha('ss-h-medida')).substituida_por).not.toBeNull()
    await recusa(marina, 'timesheet.confirmar', { ...(await daSessao('ss-h-medida')) }, 'já')
    expect(await contando(2)).toBe(60)
  })

  it('cinco capturadas esticadas uma a uma não viram cinco vezes o intervalo', async () => {
    const ids = [0, 1, 2, 3, 4].map((i) => `ss-h-pedaco-${i}`)
    for (const [i, id] of ids.entries()) await medida(id, h(3, `0${1 + Math.floor(i / 2)}:${i % 2 ? '30' : '00'}`), h(3, `0${1 + Math.floor((i + 1) / 2)}:${(i + 1) % 2 ? '30' : '00'}`))
    const partes = [parte(h(3, '01:00'), h(3, '03:30'))]
    ok(await ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao(ids[0])), partes, sobreposicao: 'manter' }))
    for (const id of ids.slice(1)) await recusa(marina, 'timesheet.confirmar', { ...(await daSessao(id)), partes, sobreposicao: 'manter' }, 'já')
    expect(await contando(3)).toBe(150)
  })

  it('manter sobre parte da capturada corta: o que ficou fora segue contando', async () => {
    await medida('ss-h-meia', h(4, '01:00'), h(4, '02:00'))
    ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(4, '01:30'), fim: h(4, '02:30'), sobreposicao: 'manter' }))
    expect((await vivas(4)).map((s) => [s.confianca, s.inicio, s.minutos])).toEqual([
      ['automatica', iso(h(4, '01:00')), 30],
      ['confirmada', iso(h(4, '01:30')), 60],
    ])
    const original = await linha('ss-h-meia')
    expect([original.substituida_por, original.cortada_por_sessao_id].every(Boolean)).toBe(true)
  })

  it('contestar não abre a porta: sobre a contestada não se lança, e a recusa devolve uma hora só', async () => {
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c3', inicio: h(5, '01:00'), fim: h(5, '02:00') })
    ok(r)
    const id = r.corpo.linhas.sessao_trabalho[0].id as string
    ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao(id)), motivo: 'cliente', correcao: 'era de outro cliente' }))
    for (const sobreposicao of ['manter', 'substituir']) await recusa(marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(5, '01:00'), fim: h(5, '02:00'), sobreposicao }, 'aguarda o Gestor')
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: false, motivo_recusa: 'o cliente está certo' }))
    expect(await contando(5)).toBe(60)
  })

  it('duas confirmações do mesmo horário ao mesmo tempo: só uma entra', async () => {
    await sessao('ss-h-par-a', { inicio: h(6, '01:00'), fim: h(6, '02:00') })
    await sessao('ss-h-par-b', { inicio: h(6, '03:00'), fim: h(6, '04:00') })
    const partes = [parte(h(6, '01:00'), h(6, '02:00'))]
    const r = await Promise.all(['ss-h-par-a', 'ss-h-par-b'].map(async (sessao_id) => ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao(sessao_id)), partes, sobreposicao: 'manter' })))
    expect(r.map((x) => x.status).sort(), JSON.stringify(r.map((x) => x.corpo))).toEqual([200, 422])
    expect(await contando(6)).toBe(60)
  })

  it('o banco recusa a sobreposição, mesmo por fora das ferramentas e em transações concorrentes', async () => {
    const confirmada = (id: string) => campos(id, { confianca: 'confirmada', origem: 'confirmacao', inicio: h(8, '01:00'), fim: h(8, '02:00') })
    const gravar = (id: string) => banco().begin(async (tx) => {
      await tx`insert into sessao_trabalho ${tx(confirmada(id) as never)}`
    })
    const r = await Promise.allSettled([gravar('ss-h-banco-a'), gravar('ss-h-banco-b')])
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    // A violação da exclusão; conferidas ao mesmo tempo, uma das duas cai por impasse.
    expect(['23P01', '40P01']).toContain((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.code)
    await expect(gravar('ss-h-banco-c')).rejects.toMatchObject({ code: '23P01', constraint_name: 'e7a_horas_sem_sobreposicao' })
    expect(await contando(8)).toBe(60)
  })
})

describe('a derivação não passa por cima do que já vale', () => {
  const deTarefa = { tarefa_id: 't3', cliente_id: 'c3', naHora: true }

  it('lançar sobre a medida e derivar de novo não traz a medida de volta', async () => {
    await sinais(ESC, 'u8', h(9, '01:00'), h(9, '02:00'), deTarefa)
    await derivar(ESC, 'u8', dia(9), dia(9))
    ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(9, '01:30'), fim: h(9, '02:30'), sobreposicao: 'manter' }))
    const depois = await vivas(9)
    expect(depois.map((s) => [s.confianca, s.minutos])).toEqual([['automatica', 30], ['confirmada', 60]])
    await derivar(ESC, 'u8', dia(9), dia(9))
    expect(await vivas(9)).toEqual(depois)
  })

  it('o sinal que chega depois do lançamento só mede o que está fora dele', async () => {
    ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(10, '01:00'), fim: h(10, '02:00') }))
    await sinais(ESC, 'u8', h(10, '01:00'), h(10, '02:30'), deTarefa)
    await derivar(ESC, 'u8', dia(10), dia(10))
    expect((await vivas(10)).map((s) => [s.confianca, s.inicio, s.fim])).toEqual([
      ['confirmada', iso(h(10, '01:00')), iso(h(10, '02:00'))],
      ['automatica', iso(h(10, '02:00')), iso(h(10, '02:30'))],
    ])
  })

  it('dia além da retenção dos sinais não se deriva: a medida gravada não vira estimada', async () => {
    await sinais(ESC, 'u8', h(11, '01:00'), h(11, '02:00'), deTarefa)
    await derivar(ESC, 'u8', dia(11), dia(11))
    const antes = await vivas(11)
    expect(antes.map((s) => s.confianca)).toEqual(['automatica'])
    await banco()`delete from atividade_pulso where escritorio_id = ${ESC} and usuario_id = 'u8' and em >= ${h(11, '00:00')} and em < ${h(11, '07:00')}`
    const r = await derivar(ESC, 'u8', dia(11), dia(11), Date.now() + 100 * 86_400_000)
    expect(r).toMatchObject({ novas: 0, ajustadas: 0, substituidas: 0 })
    expect(await vivas(11)).toEqual(antes)

    // E mexer numa sessão antiga, pelo papel da API (o do gatilho), não agenda o dia dela; numa recente, agenda.
    await sessao('ss-h-antiga', { confianca: 'automatica', derivacao: 'eventos', inicio: h(100, '01:00'), fim: h(100, '02:00') })
    await sessao('ss-h-recente', { confianca: 'automatica', derivacao: 'eventos', inicio: h(20, '01:00'), fim: h(20, '02:00') })
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u8'`
    // O mês da antiga está fechado na semente, e aqui só interessa o gatilho da fila: o dono do banco desliga o do fechamento.
    await banco()`alter table sessao_trabalho disable trigger competencia_fechada`
    try {
      await noEscritorio(sqlApi(), { sub: 'u8', escritorio_id: ESC }, (tx) => tx`update sessao_trabalho set substituida_por = 'descartada' where id in ('ss-h-antiga', 'ss-h-recente')`)
    } finally {
      await banco()`alter table sessao_trabalho enable trigger competencia_fechada`
    }
    const marcados = await banco()`select to_char(dia, 'YYYY-MM-DD') as dia from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u8' order by 1`
    expect(marcados.map((m) => m.dia)).toEqual([dia(20)])
  })

  it('depois de um identificador alheio, a página sem identificador do mesmo portal continua alheia', async () => {
    await sinais(ESC, 'u8', h(12, '01:00'), h(12, '01:10'), deTarefa)
    const portal = { fonte: 'extensao', portal: 'eCAC', tela: null, dispositivo_id: 'ext', naHora: true }
    await sinais(ESC, 'u8', h(12, '01:12'), h(12, '01:40'), { ...portal, cliente_nao_resolvido: true })
    await sinais(ESC, 'u8', h(12, '01:13'), h(12, '01:41'), portal)
    await derivar(ESC, 'u8', dia(12), dia(12))
    const medidas = (await vivas(12)).filter((s) => s.confianca === 'automatica')
    expect(medidas.map((s) => [s.inicio, s.fim])).toEqual([[iso(h(12, '01:00')), iso(h(12, '01:12'))]])
  })

  it('o pulso da extensão que chega até 5 minutos depois mede; o que passa disso é estimado', async () => {
    const atrasados = async (atras: number, minutos: number) => {
      await sinais(ESC, 'u8', h(atras, '01:00'), h(atras, '01:10'), deTarefa)
      for (let t = Date.parse(h(atras, '01:12')); t <= Date.parse(h(atras, '01:20')); t += 120_000)
        await sinais(ESC, 'u8', new Date(t).toISOString(), new Date(t).toISOString(), { fonte: 'extensao', portal: 'eCAC', tela: null, cliente_id: 'c3', dispositivo_id: 'ext', recebido_em: new Date(t + minutos * 60_000).toISOString() })
      await derivar(ESC, 'u8', dia(atras), dia(atras))
      return (await vivas(atras)).map((s) => [s.confianca, s.inicio, s.fim])
    }
    expect(await atrasados(13, 4)).toEqual([['automatica', iso(h(13, '01:00')), iso(h(13, '01:20'))]])
    expect(await atrasados(14, 6)).toEqual([
      ['automatica', iso(h(14, '01:00')), iso(h(14, '01:10'))],
      ['estimada', iso(h(14, '01:10')), iso(h(14, '01:20'))],
    ])
  })

  it('com as sessões automáticas desligadas, o medido espera a pessoa', async () => {
    ok(await ferramenta(app, adm, 'timesheet.configurar', { sessoes_automaticas: false }))
    try {
      await sinais(ESC, 'u8', h(15, '01:00'), h(15, '01:30'), deTarefa)
      await derivar(ESC, 'u8', dia(15), dia(15))
      expect((await vivas(15)).map((s) => s.confianca)).toEqual(['estimada'])
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { sessoes_automaticas: true }))
    }
  })

  it('a aba Gestão é o resumo de quem está nela: o tempo fica no setor da pessoa', async () => {
    await sinais(ESC, 'u8', h(16, '01:00'), h(16, '01:30'), { tela: 'painel/gestao', cliente_id: 'c3', naHora: true })
    await derivar(ESC, 'u8', dia(16), dia(16))
    const r = await banco()`
      select setor_id from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and inicio >= ${h(16, '00:00')} and inicio < ${h(16, '07:00')}
      union all select setor_id from item_confirmacao where escritorio_id = ${ESC} and usuario_id = 'u8' and dia = ${dia(16)}`
    expect(r.length).toBeGreaterThan(0)
    expect([...new Set(r.map((x) => x.setor_id))]).toEqual(['bpo_financeiro'])
  })
})

describe('anomalia, teto e lote', () => {
  it('confirmar não apaga a anomalia que ninguém revisou', async () => {
    await sessao('ss-h-anomala', { confianca: 'automatica', derivacao: 'eventos', anomalia: banco().json({ tipo: 'sessao_longa', texto: 'longa' }), inicio: h(17, '01:00'), fim: h(17, '02:00') })
    ok(await ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao('ss-h-anomala')) }))
    const [nova] = await banco()`select anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${h(17, '01:00')}`
    expect(nova.anomalia).toMatchObject({ tipo: 'sessao_longa' })
  })

  it('confirmar além do teto do dia passa, mas fica marcado para outra pessoa', async () => {
    ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 4 }))
    try {
      await sessao('ss-h-comprida', { inicio: h(18, '00:30'), fim: h(18, '05:30') })
      ok(await ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao('ss-h-comprida')) }))
      const [nova] = await banco()`select anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${h(18, '00:30')}`
      expect(nova.anomalia).toMatchObject({ tipo: 'dia_longo' })
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 14 }))
    }
  })

  it('um item já resolvido no lote fica de fora, e os outros entram', async () => {
    const item = (id: string, hora: string, situacao: string) => banco()`
      insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em, sugestao)
      values (${ESC}, ${id}, 'u8', 'fiscal', ${dia(19)}, ${h(19, `${hora}:00`)}, ${h(19, `${hora}:30`)}, 'buraco', 'teste', 'teste', ${situacao}, now() + interval '7 days', ${banco().json({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: id, minutos: 30 })})`
    await item('ic-h-feito', '01', 'confirmado')
    await item('ic-h-pendente', '02', 'pendente')
    ok(await ferramenta(app, marina, 'timesheet.confirmar_lote', await doLote(['ic-h-feito', 'ic-h-pendente'])))
    expect((await vivas(19)).map((s) => [s.inicio, s.minutos])).toEqual([[iso(h(19, '02:00')), 30]])
  })
})

describe('cada um recebe só o que pode', () => {
  it('o Colaborador lista só os próprios itens', async () => {
    const doAdm = await ferramenta(app, adm, 'timesheet.listar_itens', { limite: 100 })
    ok(doAdm)
    expect((doAdm.corpo.dados.linhas as { usuario_id: string }[]).some((l) => l.usuario_id === 'u8')).toBe(true)
    const daAna = await ferramenta(app, ana, 'timesheet.listar_itens', { limite: 100 })
    ok(daAna)
    expect((daAna.corpo.dados.linhas as { usuario_id: string }[]).filter((l) => l.usuario_id !== 'u3')).toEqual([])
  })

  it('com o custo restrito, o fechamento sincronizado não traz honorário, variáveis nem custo', async () => {
    const fechamentos = async (token: string) => (await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${token}` } })).json().tabelas.fechamento_timesheet as Record<string, unknown>[]
    ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: true }))
    try {
      const doGestor = await fechamentos(gestorContabil)
      expect(doGestor.length).toBeGreaterThan(0)
      for (const l of doGestor) expect(['honorario', 'variaveis', 'custo_hora'].filter((c) => c in l)).toEqual([])
      expect((await fechamentos(adm)).some((l) => l.honorario != null)).toBe(true)
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: false }))
    }
  })

  it('o colega não descobre por evento quem vinculou a extensão', async () => {
    const codigo = await ferramenta(app, marina, 'extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' })
    ok(codigo)
    const troca = await app.inject({ method: 'POST', url: '/v1/ferramentas/extensao.vincular', payload: { codigo: codigo.corpo.dados.codigo, versao_extensao: '1.0.0', nome: 'Notebook' }, headers: { 'idempotency-key': chave('horas') } })
    expect(troca.statusCode, troca.body).toBe(200)
    const q = { ferramenta: 'extensao.vincular', so_linha_do_tempo: false, visao: 'tela' }
    const doAdm = await ferramenta(app, adm, 'evento.listar', q)
    ok(doAdm)
    expect((doAdm.corpo.dados.linhas as { ator_id: string }[]).some((e) => e.ator_id === 'u8')).toBe(true)
    const doColega = await ferramenta(app, ana, 'evento.listar', q)
    ok(doColega)
    expect((doColega.corpo.dados.linhas as { ator_id: string }[]).filter((e) => e.ator_id !== 'u3')).toEqual([])

    // Nem a ciência, a revogação ou uma pausa recusada.
    const bruno = await entrar(app, { escritorio_id: ESC, usuario_id: 'u4' })
    // Sem vínculo, a pausa é recusada (e a recusa vira evento).
    await banco()`update vinculo_extensao set usuario_id = 'ninguem' where escritorio_id = ${ESC} and usuario_id = 'u4'`
    try {
      expect((await ferramenta(app, bruno, 'extensao.pausar', { ate: '30min' })).status).toBe(422)
    } finally {
      await banco()`update vinculo_extensao set usuario_id = 'u4' where escritorio_id = ${ESC} and usuario_id = 'ninguem'`
    }
    await ferramenta(app, marina, 'extensao.captura.consentir', { termo_versao: '1', aceita: false })
    ok(await ferramenta(app, marina, 'extensao.revogar', {}))
    // A pausa (mesmo recusada) é só de quem tentou: nem o Administrador lê.
    const pausa = { ...q, ferramenta: 'extensao.pausar' }
    const daPessoa = await ferramenta(app, bruno, 'evento.listar', pausa)
    ok(daPessoa)
    expect((daPessoa.corpo.dados.linhas as unknown[]).length).toBeGreaterThan(0)
    for (const token of [adm, gestorContabil, ana]) {
      const r = await ferramenta(app, token, 'evento.listar', pausa)
      ok(r)
      expect(r.corpo.dados.linhas).toEqual([])
    }
    for (const nome of ['extensao.captura.consentir', 'extensao.revogar']) {
      const outra = { ...q, ferramenta: nome }
      const todos = await ferramenta(app, adm, 'evento.listar', outra)
      ok(todos)
      expect((todos.corpo.dados.linhas as { ator_id: string }[]).some((e) => e.ator_id === 'u4' || e.ator_id === 'u8'), nome).toBe(true)
      const vistos = await ferramenta(app, ana, 'evento.listar', outra)
      ok(vistos)
      expect((vistos.corpo.dados.linhas as { ator_id: string }[]).filter((e) => e.ator_id !== 'u3'), nome).toEqual([])
    }
  })

  it('o contexto que vai à extensão não leva CPF', async () => {
    const [c5] = await banco()`select documento from cliente where escritorio_id = ${ESC} and id = 'c5'`
    await banco()`insert into atividade_pulso (escritorio_id, usuario_id, dispositivo_id, minuto, em, fonte, tela, cliente_id)
      values (${ESC}, 'u8', 'web', date_trunc('minute', now()), now(), 'plataforma', 'crm', 'c5')`
    try {
      const contexto = async () => {
        const r = await ferramenta(app, marina, 'timesheet.contexto_atual', {})
        ok(r)
        return r.corpo.dados.cliente as { id: string; documento: string | null }
      }
      expect(await contexto()).toMatchObject({ id: 'c5', documento: c5.documento })
      await banco()`update cliente set documento = '529.982.247-25' where escritorio_id = ${ESC} and id = 'c5'`
      expect(await contexto()).toMatchObject({ id: 'c5', documento: null })
    } finally {
      await banco()`update cliente set documento = ${c5.documento} where escritorio_id = ${ESC} and id = 'c5'`
      await banco()`delete from atividade_pulso where escritorio_id = ${ESC} and usuario_id = 'u8' and em > now() - interval '1 hour'`
    }
  })

  it('endereço de banco, e-mail, mensageiro ou curinga solto não vira portal', async () => {
    const [portal] = await banco()`select id from portal_extensao where escritorio_id = ${ESC} limit 1`
    const bancosEArquivos = ['www.caixa.gov.br', 'itaubba.com.br', 'sicoob.coop.br', 'banco.b.br', 'box.com', 'wetransfer.com', 'mail.zoho.com', 'xn--ita-yla.com.br', 'itau.com.br']
    bancosEArquivos.push('bnb.gov.br', 'brb.com.br', 'banestes.com.br', 'banese.com.br', 'bancoamazonia.com.br', 'cresol.com.br', 'unicred.com.br', 'daycoval.com.br', 'bmg.com.br', 'bv.com.br', 'btgpactual.com.br', 'c6bank.com', 'nubank.com', 'pagbank.com', 'pagseguro.com.br', 'mercadopago.com', 'asaas.com.br', 'santandernegocioseempresas.com.br', 'safraempresas.com.br', 'onedrive.com', 'mediafire.com', 'pcloud.com', 'mail.protonmail.com', 'webmail.locaweb.com.br', 'zoho.com.br', 'sicredicentro.com.br', 'viacredi.ailos.coop.br', 'internetbanking.caixa.gov.br', 'x.conectividade.caixa.gov.br')
    bancosEArquivos.push('viacredi.coop.br', 'cecred.coop.br', 'credicoamo.coop.br', 'primacredi.coop.br', 'uniprime.com.br', 'credisis.com.br', 'sisprimedobrasil.com.br', 'portal-sicoob.com.br', 'sicoobsc.com.br')
    for (const dominio of ['*.com.br', 'com.br', 'mail.google.com', 'web.whatsapp.com', 'https://exemplo.com.br/entrar', ...bancosEArquivos]) {
      const pedido = await ferramenta(app, marina, 'extensao.portal.pedir', { portal: 'Portal de teste', dominio, motivo: 'teste' })
      expect(pedido.status, `${dominio}: ${JSON.stringify(pedido.corpo)}`).toBe(400)
      expect((await ferramenta(app, adm, 'extensao.portal.configurar', { portal_id: portal.id, dominio })).status, dominio).toBe(400)
    }
    // Cooperativa que não é de crédito entra; da Caixa, só as páginas do FGTS, o endereço exato.
    for (const dominio of ['portal.prefeituradeteste.sp.gov.br', 'unimed.coop.br', 'sescoop.coop.br', 'cresolucoes.com.br', 'conectividadesocial.caixa.gov.br', 'conectividade.caixa.gov.br', 'empregador.caixa.gov.br', 'consulta-crf.caixa.gov.br'])
      ok(await ferramenta(app, marina, 'extensao.portal.pedir', { portal: `Portal ${dominio}`, dominio, motivo: 'teste' }))
  })
})

/** Contesta, e o Administrador recusa: daí em diante só o Gestor muda. */
async function recusada(id: string, atras: number, motivo: 'tempo' | 'nao_era_trabalho', correcao_dados?: Record<string, string>) {
  await medida(id, h(atras, '01:00'), h(atras, '03:00'))
  ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao(id)), motivo, correcao: 'não foi assim', ...(correcao_dados ? { correcao_dados } : {}) }))
  ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: false, motivo_recusa: 'os sinais mostram' }))
}
const decidida = async (atras: number) =>
  (await banco()`select id, cliente_id, confianca from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio >= ${h(atras, '00:00')} and inicio < ${h(atras, '07:00')}`) as unknown as { id: string; cliente_id: string; confianca: string }[]

describe('o ajuste do Gestor depois da recusa', () => {
  it('parte da sessão como está: o pedido recusado não volta junto', async () => {
    await recusada('ss-h-ajuste', 21, 'tempo', { inicio: h(21, '00:00'), fim: h(21, '05:00') })
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-ajuste', aceita: true, ajuste: { cliente_id: 'c5' } }))
    expect((await vivas(21)).map((s) => [s.inicio, s.minutos])).toEqual([[iso(h(21, '01:00')), 120]])
    const [nova] = await decidida(21)
    expect(nova.cliente_id).toBe('c5')

    // A trilha fica: o pedido, o motivo, a recusa e quem recusou; o ajuste vai em campo próprio.
    for (const id of ['ss-h-ajuste', nova.id]) {
      const c = (await linha(id)).contestacao as Record<string, unknown> & { anteriores: Record<string, unknown>[]; ajuste: Record<string, unknown> }
      expect(c).toMatchObject({ status: 'recusada', motivo: 'tempo', motivo_recusa: 'os sinais mostram', decidido_por: 'u1', ajuste: { cliente_id: 'c5', por: 'u1' } })
      expect(c.correcao_dados).toEqual({ inicio: h(21, '00:00'), fim: h(21, '05:00') })
      expect(c.anteriores).toHaveLength(1)
      expect(c.anteriores[0]).toMatchObject({ status: 'recusada', motivo_recusa: 'os sinais mostram' })
    }
    const [evento] = await banco()`select texto from evento where escritorio_id = ${ESC} and nome = 'sessao_trabalho.ajustar' and resultado_ref = 'ss-h-ajuste'`
    expect(evento.texto).toContain('mudou o cliente')
    // Já ajustada, aceitar sem dizer o que muda não traz de volta o pedido recusado; e não se tira o cliente.
    await recusa(adm, 'timesheet.decidir_contestacao', { sessao_id: nova.id, aceita: true }, 'ajuste')
    await recusa(adm, 'timesheet.decidir_contestacao', { sessao_id: nova.id, aceita: true, ajuste: { cliente_id: null } }, 'tem cliente')
    await recusa(adm, 'timesheet.decidir_contestacao', { sessao_id: nova.id, aceita: true, ajuste: { atividade_id: null } }, 'tem atividade')

    // O que nasceu do ajuste segue só do Gestor.
    const partes = [parte(h(21, '01:00'), h(21, '05:00'))]
    await recusa(marina, 'timesheet.confirmar', { ...(await daSessao(nova.id)), partes }, 'só o Gestor')
    await recusa(marina, 'timesheet.lancar', { cliente_id: 'c3', inicio: h(21, '01:00'), fim: h(21, '04:00'), sobreposicao: 'substituir' }, 'só o Gestor')
    await recusa(marina, 'timesheet.contestar', { ...(await daSessao(nova.id)), motivo: 'tempo', correcao: 'de novo' }, 'só o Gestor')
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: nova.id, aceita: true, ajuste: { fim: h(21, '02:00') } }))
    expect(await contando(21)).toBe(60)
  })

  it('com "não era trabalho" recusado, ajustar o cliente não apaga as horas', async () => {
    await recusada('ss-h-era-trabalho', 22, 'nao_era_trabalho')
    expect((await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-era-trabalho', aceita: true, ajuste: {} })).status).toBe(400)
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-era-trabalho', aceita: true, ajuste: { cliente_id: 'c5' } }))
    expect(await contando(22)).toBe(120)
  })

  it('o item de uma sessão recusada não a troca', async () => {
    await recusada('ss-h-com-item', 23, 'tempo')
    await banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em, sugestao, sessao_ref_id)
      values (${ESC}, 'ic-h-recusada', 'u8', 'fiscal', ${dia(23)}, ${h(23, '01:00')}, ${h(23, '03:00')}, 'sessao_longa', 'teste', 'teste', 'pendente', now() + interval '7 days', ${banco().json({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'x', minutos: 360 })}, 'ss-h-com-item')`
    await recusa(marina, 'timesheet.confirmar', await doItem('ic-h-recusada'), 'só o Gestor')
    expect(await contando(23)).toBe(120)
  })

  it('o descarte contestado e recusado ainda pode ser revisto', async () => {
    await sessao('ss-h-descarte', { confianca: 'automatica', derivacao: 'eventos', setor_id: 'contabil', anomalia: banco().json({ tipo: 'sessao_longa', texto: 'longa' }), inicio: h(24, '01:00'), fim: h(24, '02:00') })
    ok(await ferramenta(app, gestorContabil, 'timesheet.revisar_anomalia', { ...(await daSessao('ss-h-descarte')), revisao: 'descartada', motivo: 'ficou aberta' }))
    ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao('ss-h-descarte')), motivo: 'tempo', correcao: 'trabalhei' }))
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-descarte', aceita: false, motivo_recusa: 'não' }))
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-descarte', aceita: true }))
    expect(await contando(24)).toBe(60)
    expect((await linha('ss-h-descarte')).substituida_por).toBeNull()
  })
})

describe('o que o "manter" cortou volta quando quem cortou sai', () => {
  /** Medida 1h–4h e, por cima, um lançamento 2h–5h com "manter": 4 h no relógio. */
  const cortada = async (atras: number) => {
    await medida(`ss-h-corte-${atras}`, h(atras, '01:00'), h(atras, '04:00'))
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(atras, '02:00'), fim: h(atras, '05:00'), sobreposicao: 'manter' })
    ok(r)
    expect(await contando(atras)).toBe(240)
    return r.corpo.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
  }

  it('movido para outro dia: o dia antigo fica com as 3 h e os dois são revistos', async () => {
    const id = await cortada(25)
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u8'`
    ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, inicio: h(27, '02:00'), fim: h(27, '05:00') }))
    expect([await contando(25), await contando(27)]).toEqual([180, 180])
    const marcados = await banco()`select to_char(dia, 'YYYY-MM-DD') as dia from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u8' order by 1`
    expect(marcados.map((m) => m.dia)).toEqual([dia(27), dia(25)])
  })

  it('descartado: volta na hora, sem derivar; o trecho que a pessoa descarta depois não volta', async () => {
    const id = await cortada(28)
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(id)) }))
    expect((await vivas(28)).reduce((t, s) => t + s.minutos, 0)).toBe(180)
    const [primeiro] = (await banco()`select id, inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${h(28, '02:00')}`) as unknown as { id: string }[]
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(primeiro.id)) }))
    expect(await contando(28)).toBe(60)
  })

  it('trocado por outro e o outro descartado: o trecho volta do mesmo jeito', async () => {
    await cortada(29)
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c3', inicio: h(29, '02:00'), fim: h(29, '05:00'), sobreposicao: 'substituir' })
    ok(r)
    expect(await contando(29)).toBe(240)
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(r.corpo.linhas.sessao_trabalho.find((s: { origem: string; substituida_por: string | null }) => s.origem === 'manual' && !s.substituida_por).id)) }))
    expect(await contando(29)).toBe(180)
  })
})

describe('cada corte volta só no trecho que cortou', () => {
  /** Medida 1h–4h e, no meio, um lançamento 2h–3h com "manter"; devolve o lançamento e a sobra das 3h. */
  const cortadaNoMeio = async (atras: number) => {
    await medida(`ss-h-meio-${atras}`, h(atras, '01:00'), h(atras, '04:00'))
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(atras, '02:00'), fim: h(atras, '03:00'), sobreposicao: 'manter' })
    ok(r)
    const id = r.corpo.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    const [sobra] = (await banco()`select id from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${h(atras, '03:00')}`) as unknown as { id: string }[]
    return { id, sobra: sobra.id }
  }

  it('o trecho descartado não volta quando o lançamento estica por cima e sai', async () => {
    const { id, sobra } = await cortadaNoMeio(44)
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(sobra)) }))
    ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, fim: h(44, '04:00') }))
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(id)) }))
    expect(await contando(44)).toBe(120)
  })

  it('nem quando ele se move para lá e depois para outro horário', async () => {
    const { id, sobra } = await cortadaNoMeio(36)
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(sobra)) }))
    ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, inicio: h(36, '03:00'), fim: h(36, '04:00') }))
    expect(await contando(36)).toBe(180)
    ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, inicio: h(36, '05:00'), fim: h(36, '06:00') }))
    expect(await contando(36)).toBe(180)
  })

  it('quem já existia e passou a cobrir o trecho o devolve quando sai', async () => {
    await medida('ss-h-herdeiro', h(37, '01:00'), h(37, '04:00'))
    ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(37, '02:00'), fim: h(37, '04:00'), sobreposicao: 'manter' }))
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c3', inicio: h(37, '04:00'), fim: h(37, '05:00') })
    ok(r)
    const id = r.corpo.linhas.sessao_trabalho[0].id as string
    ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, inicio: h(37, '03:00'), sobreposicao: 'substituir' }))
    expect(await contando(37)).toBe(240)
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(id)) }))
    expect(await contando(37)).toBe(180)
  })

  it('o cronômetro que substitui quem cortou e é descartado devolve a capturada', async () => {
    const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    const minhas = async () => {
      const s = await banco()`select inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and substituida_por is null and confianca <> 'estimada' and inicio >= ${ha(105)}`
      return Math.round(s.reduce((t, x) => t + (Date.parse(x.fim as string) - Date.parse(x.inicio as string)) / 60_000, 0))
    }
    await sessao('ss-h-rafael', { ator_id: 'u7', usuario_dono_id: 'u7', confianca: 'automatica', derivacao: 'eventos', inicio: ha(100), fim: ha(40) })
    const c = await ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c3', cronometro: true })
    ok(c)
    const id = c.corpo.linhas.sessao_trabalho[0].id as string
    await banco()`update sessao_trabalho set inicio = ${ha(120)}, fim = ${ha(120)} where escritorio_id = ${ESC} and id = ${id}`
    ok(await ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c5', inicio: ha(90), fim: ha(60), sobreposicao: 'manter' }))
    ok(await ferramenta(app, rafael, 'timesheet.cronometro.parar', { sessao_id: id, sobreposicao: 'substituir' }))
    ok(await ferramenta(app, rafael, 'timesheet.descartar', { ...(await daSessao(id)) }))
    expect(await minhas()).toBe(30)
    // O tempo de hoje do u7 sai: outro arquivo deriva o dia dele e conta com a fila vazia.
    await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and inicio >= ${ha(121)}`
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u7'`
  })

  it('o descarte feito depois de uma recusa ainda pode ser revisto', async () => {
    await sessao('ss-h-recusada-descartada', { confianca: 'automatica', derivacao: 'eventos', setor_id: 'contabil', anomalia: banco().json({ tipo: 'sessao_longa', texto: 'longa' }), inicio: h(38, '01:00'), fim: h(38, '03:00') })
    ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao('ss-h-recusada-descartada')), motivo: 'tempo', correcao: 'foi mais', correcao_dados: { fim: h(38, '05:00') } }))
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-recusada-descartada', aceita: false, motivo_recusa: 'não foi' }))
    ok(await ferramenta(app, gestorContabil, 'timesheet.revisar_anomalia', { ...(await daSessao('ss-h-recusada-descartada')), revisao: 'descartada', motivo: 'engano' }))
    expect(await contando(38)).toBe(0)
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-recusada-descartada', aceita: true }))
    expect(await contando(38)).toBe(120)
    // O pedido recusado segue recusado: o que se aceitou depois foi a volta da sessão.
    const c = (await linha('ss-h-recusada-descartada')).contestacao as Record<string, unknown>
    expect(c).toMatchObject({ status: 'recusada', correcao: 'foi mais', volta: { por: 'u1' } })
  })

  it('o ajuste de um lançamento leva o faturável e a descrição', async () => {
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', inicio: h(39, '01:00'), fim: h(39, '02:00'), faturavel: true, descricao: 'reunião' })
    ok(r)
    const id = r.corpo.linhas.sessao_trabalho[0].id as string
    ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao(id)), motivo: 'tempo', correcao: 'foi mais', correcao_dados: { fim: h(39, '03:00') } }))
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: false, motivo_recusa: 'não' }))
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: true, ajuste: { cliente_id: 'c5' } }))
    const [nova] = await banco()`select faturavel, descricao, cliente_id from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${h(39, '01:00')}`
    expect(nova).toMatchObject({ faturavel: true, descricao: 'reunião', cliente_id: 'c5' })
  })

  it('mexer em quem cortou uma sessão de mês fechado não tenta escrever nela', async () => {
    // Capturada 31/10 22h–1h, cortada por um lançamento de 1/11; outubro já está fechado na semente.
    const corte = { por: 'ss-h-novembro', inicio: '2026-11-01T03:00:00.000Z', fim: '2026-11-01T04:00:00.000Z', em: '2026-11-01T12:00:00.000Z' }
    await sessao('ss-h-outubro', { confianca: 'automatica', derivacao: 'eventos', inicio: '2026-10-31T22:00:00-03:00', fim: '2026-11-01T01:00:00-03:00', substituida_por: 'ss-h-novembro', cortada_por_sessao_id: 'ss-h-novembro', extras: banco().json({ cortes: [corte] }) })
    await sessao('ss-h-novembro', { origem: 'manual', confianca: 'confirmada', inicio: corte.inicio, fim: corte.fim })
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao('ss-h-novembro')) }))
    const voltou = await banco()`select inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${corte.inicio}`
    expect(voltou.map((s) => iso(s.fim as string))).toEqual([corte.fim])
  })
})

describe('cronômetro, teto e travas', () => {
  it('parar desconta o trecho em disputa e não mexe nele', async () => {
    const c = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c3', cronometro: true })
    ok(c)
    const id = c.corpo.linhas.sessao_trabalho[0].id as string
    const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    await banco()`update sessao_trabalho set inicio = ${ha(120)}, fim = ${ha(120)} where escritorio_id = ${ESC} and id = ${id}`
    for (const [nome, status, de, ate] of [['ss-h-pendente', 'pendente', 90, 70], ['ss-h-negada', 'recusada', 50, 40]] as const)
      await sessao(nome, { confianca: status === 'pendente' ? 'contestada' : 'automatica', derivacao: 'eventos', contestacao: banco().json({ status, motivo: status === 'pendente' ? 'nao_era_trabalho' : 'tempo', correcao: 'x', por: 'u8', confianca_antes: 'automatica' }), inicio: ha(de), fim: ha(ate) })
    ok(await ferramenta(app, marina, 'timesheet.cronometro.parar', { sessao_id: id }))
    const pedacos = await banco()`select inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and origem = 'manual' and substituida_por is null and inicio >= ${ha(121)} order by inicio`
    const total = pedacos.reduce((t, s) => t + (Date.parse(s.fim as string) - Date.parse(s.inicio as string)) / 60_000, 0)
    expect([pedacos.length, Math.round(total)]).toEqual([3, 90])
    for (const nome of ['ss-h-pendente', 'ss-h-negada']) expect((await linha(nome)).substituida_por).toBeNull()

    // A disputa que sai ou encolhe devolve o trecho ao cronômetro: o total do período não muda.
    const noPeriodo = async () => {
      const s = await banco()`select inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and confianca <> 'estimada' and inicio >= ${ha(121)}`
      return Math.round(s.reduce((t, x) => t + (Date.parse(x.fim as string) - Date.parse(x.inicio as string)) / 60_000, 0))
    }
    expect(await noPeriodo()).toBe(120)
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-pendente', aceita: true }))
    expect(await noPeriodo()).toBe(120)
    expect((await linha('ss-h-pendente')).substituida_por).not.toBeNull()
  })

  it('a disputada que encolhe devolve ao cronômetro o que sobrou', async () => {
    const bruno = await entrar(app, { escritorio_id: ESC, usuario_id: 'u4' })
    const c = await ferramenta(app, bruno, 'timesheet.lancar', { cliente_id: 'c5', cronometro: true })
    ok(c)
    const id = c.corpo.linhas.sessao_trabalho[0].id as string
    const setor = c.corpo.linhas.sessao_trabalho[0].setor_id as string
    const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    const inicio = ha(100)
    await banco()`update sessao_trabalho set inicio = ${inicio}, fim = ${inicio} where escritorio_id = ${ESC} and id = ${id}`
    const de = ha(90)
    await sessao('ss-h-encolhe', { ator_id: 'u4', usuario_dono_id: 'u4', setor_id: setor, cliente_id: 'c5', atividade_id: null, confianca: 'contestada', derivacao: 'eventos', inicio: de, fim: ha(70), contestacao: banco().json({ status: 'pendente', motivo: 'tempo', correcao: 'foram 5 min', por: 'u4', confianca_antes: 'automatica', correcao_dados: { fim: new Date(Date.parse(de) + 5 * 60_000).toISOString() } }) })
    const total = async () => {
      const s = await banco()`select inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u4' and substituida_por is null and confianca <> 'estimada' and inicio >= ${inicio}`
      return Math.round(s.reduce((t, x) => t + (Date.parse(x.fim as string) - Date.parse(x.inicio as string)) / 60_000, 0))
    }
    ok(await ferramenta(app, bruno, 'timesheet.cronometro.parar', { sessao_id: id }))
    const antes = await total()
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-encolhe', aceita: true }))
    expect([antes, await total()]).toEqual([100, 100])
  })

  it('o dia revisto volta a pedir revisão quando o medido cresce', async () => {
    ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 4 }))
    try {
      ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(33, '00:00'), fim: h(33, '03:00') }))
      await sinais(ESC, 'u8', h(33, '03:10'), h(33, '05:00'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
      await derivar(ESC, 'u8', dia(33), dia(33))
      const marcada = async () => (await banco()`select id, anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and anomalia ->> 'tipo' = 'dia_longo' and inicio >= ${h(33, '00:00')} and inicio < ${h(33, '12:00')}`)[0]
      const primeira = await marcada()
      ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { sessao_id: String(primeira.id), revisao: 'mantida' }))
      await derivar(ESC, 'u8', dia(33), dia(33))
      expect((await marcada()).anomalia).toHaveProperty('revisada_em')
      await sinais(ESC, 'u8', h(33, '05:01'), h(33, '06:40'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
      await derivar(ESC, 'u8', dia(33), dia(33))
      expect((await marcada()).anomalia).not.toHaveProperty('revisada_em')
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 14 }))
    }
  })

  /** Segura a trava da pessoa, deixa `pedido` chegar nela, faz o que quem escreve faria e solta. */
  const enquantoEscreve = async <T>(pedido: () => Promise<T>, escrever: (tx: ReturnType<typeof banco>) => Promise<unknown>): Promise<T> => {
    let resposta: Promise<T> | undefined
    await noEscritorio(sqlApi(), { sub: 'u8', escritorio_id: ESC }, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('timesheet:' || public.escritorio_atual() || ':' || ${'u8'}, 0))`
      resposta = pedido()
      resposta.catch(() => {})
      for (let i = 0; i < 100; i++) {
        const [e] = await banco()`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`
        if (e.n > 0) break
        await new Promise((r) => setTimeout(r, 20))
      }
      await escrever(tx as never)
    })
    return resposta!
  }

  it('reconstruir trava a pessoa antes dos itens dela', async () => {
    await banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em)
      values (${ESC}, 'ic-h-vencido', 'u8', 'fiscal', ${dia(34)}, ${h(34, '01:00')}, ${h(34, '02:00')}, 'buraco', 'teste', 'teste', 'pendente', now() - interval '1 day')`
    const r = await enquantoEscreve(
      () => ferramenta(app, adm, 'timesheet.reconstruir', { de: dia(34), ate: dia(34), usuario_id: 'u8' }),
      (tx) => tx`update item_confirmacao set texto = 'mexido' where id = 'ic-h-vencido'`,
    )
    ok(r)
  })

  it('o fechamento espera quem escreve, sem impasse', async () => {
    const mes = dia(33).slice(0, 7)
    await sessao('ss-h-aberto', { ator_id: 'u7', usuario_dono_id: 'u7', origem: 'manual', confianca: 'confirmada', ao_vivo: true, extras: banco().json({ cronometro: true }), inicio: h(33, '06:00'), fim: h(33, '06:00') })
    try {
      await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u8', ${dia(33)}) on conflict do nothing`
      const r = await enquantoEscreve(
        () => ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: mes }),
        (tx) => tx`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u8', ${dia(33)}) on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now()`,
      )
      // Recusado pelo cronômetro aberto (e não por impasse): o mês segue aberto.
      expect(r.status, JSON.stringify(r.corpo)).toBe(422)
      expect(r.corpo.mensagem).toContain('cronômetro aberto')
    } finally {
      await banco()`delete from sessao_trabalho where id = 'ss-h-aberto'`
    }
  })

  it('impasse no banco responde "tente de novo", não erro interno', async () => {
    for (const codigo of ['40P01', '55P03']) {
      await banco().unsafe(`create or replace function provocar_h() returns trigger language plpgsql as $$ begin if new.rotulo = 'provocar' then raise exception using errcode = '${codigo}'; end if; return new; end $$;
        create or replace trigger provocar_h before insert on sessao_trabalho for each row execute function provocar_h();`)
      try {
        const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', rotulo: 'provocar', inicio: h(40, '01:00'), fim: h(40, '02:00') })
        expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([503, 'SERVICO_INDISPONIVEL'])
      } finally {
        await banco().unsafe('drop trigger provocar_h on sessao_trabalho; drop function provocar_h();')
      }
    }
  })

  it('o erro na derivação de uma pessoa não segura as outras', async () => {
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC}`
    await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u8', ${dia(41)}), (${ESC}, 'u3', ${dia(41)})`
    let chamadas = 0
    // A primeira transação lista quem tem marca; a segunda é a da primeira pessoa.
    const comEscritorio = <T>(escritorio: string, fn: (tx: never) => Promise<T>) => (++chamadas === 2 ? Promise.reject(new Error('caiu')) : (noEscritorio(sqlApi(), { sub: 'u8', escritorio_id: escritorio }, fn as never) as Promise<T>))
    await expect(derivarPendentes(comEscritorio as never, ESC)).rejects.toThrow('caiu')
    expect(await banco()`select usuario_id from derivacao_pendente where escritorio_id = ${ESC} and dia = ${dia(41)}`).toHaveLength(1)
    await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and dia = ${dia(41)}`
  })

  it('o teto vale para o dia somado, e a anomalia revista volta quando o lançamento estica', async () => {
    ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 4 }))
    try {
      // Lançado mais medido: cada um abaixo do teto, o dia acima.
      ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(30, '00:00'), fim: h(30, '03:00') }))
      await sinais(ESC, 'u8', h(30, '03:10'), h(30, '05:00'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
      await derivar(ESC, 'u8', dia(30), dia(30))
      const [marcada] = await banco()`select anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and derivacao = 'eventos' and substituida_por is null and inicio = ${h(30, '03:10')}`
      expect(marcada.anomalia).toMatchObject({ tipo: 'dia_longo' })

      const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', setor_id: 'fiscal', atividade_id: 'FIS-010', inicio: h(31, '00:00'), fim: h(31, '05:00') })
      ok(r)
      const id = r.corpo.linhas.sessao_trabalho[0].id as string
      ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { sessao_id: id, revisao: 'mantida' }))
      ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, descricao: 'só o texto' }))
      expect(((await linha(id)).anomalia as { revisada_em?: string }).revisada_em).toBeTruthy()
      ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, fim: h(31, '05:30') }))
      expect((await linha(id)).anomalia).toMatchObject({ tipo: 'dia_longo' })
      expect(((await linha(id)).anomalia as { revisada_em?: string }).revisada_em).toBeUndefined()
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 14 }))
    }
  })

  it('a derivação trava a pessoa antes de tirar as marcas: quem escreve não entra em impasse', async () => {
    await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u8', ${dia(32)}) on conflict do nothing`
    const comEscritorio = <T>(escritorio: string, fn: (tx: never) => Promise<T>) => noEscritorio(sqlApi(), { sub: 'u8', escritorio_id: escritorio }, fn as never) as Promise<T>
    let derivando: Promise<unknown> = Promise.resolve()
    // Como uma escrita da pessoa: trava dela primeiro, marca do dia depois.
    await noEscritorio(sqlApi(), { sub: 'u8', escritorio_id: ESC }, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('timesheet:' || public.escritorio_atual() || ':' || ${'u8'}, 0))`
      derivando = derivarPendentes(comEscritorio as never, ESC)
      derivando.catch(() => {})
      for (let i = 0; i < 100; i++) {
        const [e] = await banco()`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`
        if (e.n > 0) break
        await new Promise((r) => setTimeout(r, 20))
      }
      await tx`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u8', ${dia(32)}) on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now()`
    })
    await derivando
    expect(await banco()`select 1 from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u8' and dia = ${dia(32)}`).toHaveLength(0)
  })

  it('estimativa não se contesta', async () => {
    await sessao('ss-h-estimativa', { derivacao: 'eventos', inicio: h(37, '01:00'), fim: h(37, '02:00') })
    await recusa(marina, 'timesheet.contestar', { ...(await daSessao('ss-h-estimativa')), motivo: 'tempo', correcao: 'foi mais' }, 'Estimativa')
    expect((await linha('ss-h-estimativa')).confianca).toBe('estimada')
  })

  it('confirmar sem mudar um dia longo já revisto não pede revisão de novo', async () => {
    ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 4 }))
    try {
      // Lançado mais medido, cada um abaixo do teto e o dia acima: a marca vai na sessão que conta.
      ok(await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(26, '00:00'), fim: h(26, '03:00') }))
      await sinais(ESC, 'u8', h(26, '03:10'), h(26, '05:00'), { tarefa_id: 't3', cliente_id: 'c3', naHora: true })
      await derivar(ESC, 'u8', dia(26), dia(26))
      // O dia inteiro (a semente tem tempo à tarde, e a marca vai na última sessão medida).
      const marcadas = async () => (await banco()`select id, confianca, anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and anomalia ->> 'tipo' = 'dia_longo' and inicio >= ${h(26, '00:00')} and inicio < ${h(25, '00:00')}`) as unknown as { id: string; confianca: string; anomalia: { revisada_em?: string; total_revisto_seg?: number } }[]
      const [medido] = await marcadas()
      expect(medido).toBeTruthy()
      ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { sessao_id: medido.id, revisao: 'mantida' }))
      ok(await ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao(medido.id)) }))
      await derivar(ESC, 'u8', dia(26), dia(26))
      expect((await marcadas()).map((s) => [s.confianca, !!s.anomalia.revisada_em, (s.anomalia.total_revisto_seg ?? 0) > 4 * 3600])).toEqual([['confirmada', true, true]])
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 14 }))
    }
  })

  it('o relatório de integrantes abre para o Gestor e o Colaborador', async () => {
    const q = { de: dia(30), ate: dia(1) }
    for (const token of [gestorContabil, rafael, adm]) ok(await ferramenta(app, token, 'timesheet.relatorio.integrantes', q))
  })

  it('com o custo restrito, o custo da máquina também não sai para o Gestor', async () => {
    await sessao('ss-h-maquina', { ator_tipo: 'integrante', ator_id: 'ig-fiscal', usuario_dono_id: 'u2', setor_id: 'contabil', confianca: 'automatica', custo: banco().json({ centavos: 4321, maquina_seg: 60, passos: 1, poupadas_min: 5 }), inicio: h(1, '01:00'), fim: h(1, '01:01') })
    const sincronizadas = async (token: string) => (await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${token}` } })).json().tabelas.sessao_trabalho as { id: string; custo?: { centavos?: number } }[]
    const centavos = async (token: string) => {
      const lista = await ferramenta(app, token, 'timesheet.listar_sessoes', { visao: 'tela', de: h(1, '00:00'), ate: h(1, '07:00') })
      ok(lista)
      return [(await sincronizadas(token)).find((s) => s.id === 'ss-h-maquina')!.custo, (lista.corpo.dados.linhas as { id: string; custo?: { centavos?: number } }[]).find((s) => s.id === 'ss-h-maquina')!.custo].map((c) => c?.centavos)
    }
    ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: true }))
    try {
      expect(await centavos(gestorContabil)).toEqual([undefined, undefined])
      expect(await centavos(adm)).toEqual([4321, 4321])
      // O evento do integrante leva o mesmo custo.
      await banco()`insert into evento (escritorio_id, nome, ator_tipo, ator_id, usuario_dono_id, setor_id, ferramenta, nivel, resultado, origem, texto, custo, seq, hash, hash_anterior)
        values (${ESC}, 'execucao.concluir', 'integrante', 'ig-fiscal', 'u2', 'contabil', 'teste.custo', 'executar', 'ok', 'job', 'teste de custo', ${banco().json({ centavos: 4321 })}, 999999999, 'teste', 'teste')`
      try {
        const doEvento = async (token: string) => {
          const r = await ferramenta(app, token, 'evento.listar', { ferramenta: 'teste.custo', so_linha_do_tempo: false, visao: 'tela' })
          ok(r)
          return (r.corpo.dados.linhas as { custo?: { centavos?: number } }[]).map((e) => e.custo?.centavos)
        }
        expect(await doEvento(gestorContabil)).toEqual([undefined])
        expect(await doEvento(adm)).toEqual([4321])
      } finally {
        await banco().begin(async (tx) => {
          await tx`set local session_replication_role = replica`
          await tx`delete from evento where ferramenta = 'teste.custo'`
        })
      }
      const rel = await ferramenta(app, gestorContabil, 'timesheet.relatorio.integrantes', { de: dia(2), ate: dia(0) })
      ok(rel)
      expect((rel.corpo.dados.linhas as Record<string, unknown>[]).filter((l) => 'centavos' in l)).toEqual([])
    } finally {
      ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: false }))
    }
  })
})

/** Fechar exige o custo-hora; os meses antigos destes testes não têm o da semente. */
const custoAntigo = () => banco()`insert into custo_hora (escritorio_id, id, competencia, modo, horas_produtivas, valor, definido_por) values (${ESC}, 'ch-h-antigo', '2025-01', 'direto', 100, 50, 'u1') on conflict do nothing`

/** Reabre um mês que o teste fechou (por fora da API, que não reabre) e apaga o que ele gravou. */
const desfazerMes = (competencia: string, de: string, ate: string) =>
  banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`delete from fechamento_timesheet where escritorio_id = ${ESC} and competencia = ${competencia}`
    await tx`delete from custo_hora where escritorio_id = ${ESC} and id = 'ch-h-antigo'`
    await tx`delete from sessao_trabalho where escritorio_id = ${ESC} and inicio >= ${de} and inicio < ${ate}`
    await tx`delete from derivacao_pendente where escritorio_id = ${ESC} and dia >= ${de.slice(0, 10)} and dia < ${ate.slice(0, 10)}`
  })

describe('o cronômetro com trecho em disputa', () => {
  const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  type Pedaco = { id: string; cliente_id: string; inicio: Date; fim: Date }

  /** Três horas de cronômetro do u7, paradas com a hora do meio em disputa ("não era trabalho"). */
  async function parado(fazer: (x: { pedacos: Pedaco[]; aceitar: () => Promise<void>; contado: () => Promise<[string, number][]> }) => Promise<void>) {
    const c = await ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c3', cronometro: true })
    ok(c)
    const id = c.corpo.linhas.sessao_trabalho[0].id as string
    const desde = ha(181)
    try {
      await banco()`update sessao_trabalho set inicio = ${ha(180)}, fim = ${ha(180)} where escritorio_id = ${ESC} and id = ${id}`
      await sessao('ss-h-disputa', { ator_id: 'u7', usuario_dono_id: 'u7', confianca: 'contestada', derivacao: 'eventos', inicio: ha(120), fim: ha(60), contestacao: banco().json({ status: 'pendente', motivo: 'nao_era_trabalho', correcao: 'x', por: 'u7', confianca_antes: 'automatica' }) })
      ok(await ferramenta(app, rafael, 'timesheet.cronometro.parar', { sessao_id: id }))
      const pedacos = (await banco()`select id, cliente_id, inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and origem = 'manual' and substituida_por is null and inicio >= ${desde} order by inicio`) as unknown as Pedaco[]
      expect(pedacos).toHaveLength(2)
      await fazer({
        pedacos,
        aceitar: async () => ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-disputa', aceita: true })),
        /** Minutos que contam desde o começo do cronômetro, por cliente. */
        contado: async () => {
          const s = await banco()`select cliente_id, sum(extract(epoch from fim - inicio) / 60)::int as minutos from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and substituida_por is null and confianca <> 'estimada' and inicio >= ${desde} group by 1 order by 1`
          return s.map((x) => [String(x.cliente_id), Number(x.minutos)])
        },
      })
    } finally {
      // Também o que foi movido para outro dia. Outro arquivo conta com a fila do u7 vazia.
      await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and (id in (${id}, 'ss-h-disputa') or extras ->> 'cronometro_id' = ${id})`
      await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u7'`
    }
  }

  it('descartados os dois pedaços, a disputa que sai não faz o cronômetro renascer', () =>
    parado(async ({ pedacos, aceitar, contado }) => {
      for (const p of pedacos) ok(await ferramenta(app, rafael, 'timesheet.descartar', { ...(await daSessao(String(p.id))) }))
      expect(await contado()).toEqual([['c3', 60]])
      await aceitar()
      expect(await contado()).toEqual([])
    }))

  it('movidos os dois pedaços para outro dia, o trecho em disputa não volta', () =>
    parado(async ({ pedacos, aceitar, contado }) => {
      for (const [i, p] of pedacos.entries()) ok(await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: p.id, inicio: h(45, `0${i + 1}:00`), fim: h(45, `0${i + 2}:00`) }))
      await aceitar()
      expect(await contado()).toEqual([])
    }))

  it('o trecho volta no cliente que a pessoa corrigiu', () =>
    parado(async ({ pedacos, aceitar, contado }) => {
      for (const p of pedacos) ok(await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: p.id, cliente_id: 'c5' }))
      await aceitar()
      expect(await contado()).toEqual([['c5', 180]])
    }))

  it('com um pedaço descartado e o outro de pé, o trecho volta', () =>
    parado(async ({ pedacos, aceitar, contado }) => {
      ok(await ferramenta(app, rafael, 'timesheet.descartar', { ...(await daSessao(pedacos[0].id)) }))
      await aceitar()
      expect(await contado()).toEqual([['c3', 120]])
    }))
})

describe('mês fechado: a marca que não se escreve', () => {
  const junho = (hora: string) => `2025-06-30T${hora}:00-03:00`
  const julho = (hora: string) => `2025-07-01T${hora}:00-03:00`
  const lancar = async (cliente_id: string, inicio: string, fim: string, sobreposicao: 'manter' | 'substituir') => {
    const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id, inicio, fim, sobreposicao })
    ok(r)
    return (r.corpo.linhas.sessao_trabalho as { id: string; origem: string; substituida_por: string | null }[]).find((s) => s.origem === 'manual' && !s.substituida_por)!.id
  }
  const emJulho = async () => {
    const [s] = await banco()`select coalesce(sum(extract(epoch from fim - inicio) / 60), 0)::int as minutos from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and confianca <> 'estimada' and inicio >= ${julho('00:00')} and inicio < ${julho('07:00')}`
    return s.minutos as number
  }
  /** Medida de 30/6 22h a 1/7 1h, cortada em julho por um lançamento, e junho fechado. */
  async function comJunhoFechado(fazer: (lancado: string) => Promise<void>) {
    try {
      await custoAntigo()
      await medida('ss-h-junho', junho('22:00'), julho('01:00'))
      const a = await lancar('c5', julho('00:00'), julho('01:00'), 'manter')
      ok(await ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: '2025-06' }))
      await fazer(a)
    } finally {
      await desfazerMes('2025-06', junho('00:00'), julho('12:00'))
    }
  }

  it('quem substitui o lançamento herda a marca: descartado, o trecho volta', () =>
    comJunhoFechado(async () => {
      const b = await lancar('c3', julho('00:00'), julho('01:00'), 'substituir')
      ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(b)) }))
      expect(await emJulho()).toBe(60)
    }))

  it('o que voltou e foi descartado não volta outra vez', () =>
    comJunhoFechado(async (a) => {
      ok(await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: a, fim: julho('00:30') }))
      expect(await emJulho()).toBe(60)
      const [voltou] = await banco()`select id from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${julho('00:30')}`
      ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(String(voltou.id))) }))
      const editado = await ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: a, fim: julho('01:00') })
      ok(editado)
      const [atual] = await banco()`select id from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and origem = 'manual' and inicio = ${julho('00:00')}`
      ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(String(atual.id))) }))
      expect(await emJulho()).toBe(30)
    }))

  it('lançar por cima do que entrou na fotografia diz por quê e a partir de quando dá', async () => {
    try {
      await custoAntigo()
      await medida('ss-h-junho', junho('22:00'), julho('01:00'))
      ok(await ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: '2025-06' }))
      const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: julho('00:00'), fim: julho('02:00'), sobreposicao: 'manter' })
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'COMPETENCIA_FECHADA'])
      expect(r.corpo.mensagem).toContain('comece depois das 01:00')
      await lancar('c5', julho('01:00'), julho('02:00'), 'manter')
    } finally {
      await desfazerMes('2025-06', junho('00:00'), julho('12:00'))
    }
  })

  it('a marca de outra pessoa que chega durante o fechamento fica para o relógio', async () => {
    const em = (hora: string) => `2025-03-10T${hora}:00-03:00`
    try {
      await custoAntigo()
      await sessao('ss-h-marco', { confianca: 'confirmada', origem: 'manual', inicio: em('01:00'), fim: em('02:00') })
      await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u8', '2025-03-10') on conflict do nothing`
      let resposta: Awaited<ReturnType<typeof ferramenta>> | undefined
      await noEscritorio(sqlApi(), { sub: 'u8', escritorio_id: ESC }, async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended('timesheet:' || public.escritorio_atual() || ':' || ${'u8'}, 0))`
        const pedido = ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: '2025-03' }).then((r) => (resposta = r))
        for (let i = 0; i < 100; i++) {
          const [e] = await banco()`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`
          if (e.n > 0) break
          await new Promise((r) => setTimeout(r, 20))
        }
        await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, 'u3', '2025-03-10') on conflict do nothing`
        void pedido
      })
      for (let i = 0; i < 250 && !resposta; i++) await new Promise((r) => setTimeout(r, 20))
      ok(resposta!)
      expect((await banco()`select usuario_id from derivacao_pendente where escritorio_id = ${ESC} and dia = '2025-03-10'`).map((m) => m.usuario_id)).toEqual(['u3'])
    } finally {
      await desfazerMes('2025-03', em('00:00'), em('23:00'))
    }
  })
})

/** Para o cronômetro de `dono` como se tivesse corrido de `de` até `ate` (instantes passados). */
async function cronometrado(token: string, de: string, ate: string, corpo: Record<string, unknown> = {}) {
  const c = await ferramenta(app, token, 'timesheet.lancar', { cliente_id: 'c3', cronometro: true })
  ok(c)
  const id = c.corpo.linhas.sessao_trabalho[0].id as string
  await banco()`update sessao_trabalho set inicio = ${de}, fim = ${de} where escritorio_id = ${ESC} and id = ${id}`
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(ate))
  try {
    ok(await ferramenta(app, token, 'timesheet.cronometro.parar', { sessao_id: id, ...corpo }))
  } finally {
    vi.useRealTimers()
  }
  return id
}

const contestadaPorEla = (dono: string) => banco().json({ status: 'pendente', motivo: 'nao_era_trabalho', correcao: 'x', por: dono, confianca_antes: 'automatica' })

describe('o pedaço de cronômetro que sai de um mês aberto, com o anterior fechado', () => {
  const junho = (hora: string) => `2025-06-30T${hora}:00-03:00`
  const julho = (hora: string, dia = '01') => `2025-07-${dia}T${hora}:00-03:00`
  const emJulho = async () => {
    const [s] = await banco()`select coalesce(sum(extract(epoch from fim - inicio) / 60), 0)::int as minutos from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and confianca <> 'estimada' and inicio >= ${julho('00:00')} and inicio < ${julho('00:00', '03')}`
    return s.minutos as number
  }

  it.each([
    ['descartado', 0, async (id: string) => ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(id)) })],
    ['movido para outro dia', 120, (id: string) => ferramenta(app, marina, 'timesheet.lancamento.editar', { sessao_id: id, inicio: julho('00:00', '02'), fim: julho('02:00', '02') })],
    ['substituído por um lançamento', 180, () => ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: julho('00:00'), fim: julho('03:00'), sobreposicao: 'substituir' })],
    [
      'contestado como não sendo trabalho, e aceito',
      0,
      async (id: string) => {
        ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao(id)), motivo: 'nao_era_trabalho', correcao: 'x' }))
        return ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: true })
      },
    ],
  ])('%s: o mês aberto aceita', async (_, sobram, tirar) => {
    try {
      await custoAntigo()
      await sessao('ss-h-junho', { confianca: 'contestada', derivacao: 'eventos', inicio: junho('22:00'), fim: julho('00:00'), contestacao: contestadaPorEla('u8') })
      const cronometro = await cronometrado(marina, junho('23:30'), julho('02:00'))
      ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-junho', aceita: false, motivo_recusa: 'os sinais mostram' }))
      ok(await ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: '2025-06' }))
      expect(await emJulho()).toBe(120)
      const [pedaco] = await banco()`select id from sessao_trabalho where escritorio_id = ${ESC} and extras ->> 'cronometro_id' = ${cronometro} and substituida_por is null`
      ok(await tirar(String(pedaco.id)))
      expect(await emJulho()).toBe(sobram)
    } finally {
      await desfazerMes('2025-06', junho('00:00'), julho('00:00', '04'))
    }
  })

  it('lançar sobre o que ficou fora da fotografia diz que ficou fora, e a hora só quando ajuda', async () => {
    try {
      await custoAntigo()
      await sessao('ss-h-contestada', { confianca: 'contestada', derivacao: 'eventos', inicio: junho('22:00'), fim: julho('01:00'), contestacao: contestadaPorEla('u8') })
      await sessao('ss-h-estimada', { derivacao: 'eventos', inicio: junho('10:00'), fim: junho('11:00') })
      ok(await ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: '2025-06', sem_estimadas: true }))
      const tentar = async (inicio: string, fim: string) => {
        const r = await ferramenta(app, marina, 'timesheet.lancar', { cliente_id: 'c5', inicio, fim })
        expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'COMPETENCIA_FECHADA'])
        return r.corpo.mensagem as string
      }
      const contestada = await tentar(julho('00:30'), julho('02:00'))
      expect(contestada).toContain('ficou fora do fechamento (contestada)')
      expect(contestada).toContain('comece depois das 01:00')
      const estimada = await tentar(junho('10:30'), junho('11:30'))
      expect(estimada).toContain('ficou fora do fechamento (estimada)')
      expect(estimada).not.toContain('comece depois')
    } finally {
      await desfazerMes('2025-06', junho('00:00'), julho('12:00'))
    }
  })

  it('a estimativa do mês fechado não prende o cronômetro', async () => {
    try {
      await custoAntigo()
      await sessao('ss-h-estimada', { derivacao: 'eventos', inicio: junho('23:00'), fim: julho('01:00') })
      ok(await ferramenta(app, adm, 'timesheet.fechar_mes', { competencia: '2025-06', sem_estimadas: true }))
      await cronometrado(marina, julho('00:30'), julho('02:00'))
      expect(await emJulho()).toBe(90)
    } finally {
      await desfazerMes('2025-06', junho('00:00'), julho('12:00'))
    }
  })
})

describe('o pedaço que sai e volta, e o cronômetro que parou todo em disputa', () => {
  const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const disputa = (id: string, de: number, ate: number, extra: Record<string, unknown> = {}) =>
    sessao(id, { ator_id: 'u7', usuario_dono_id: 'u7', confianca: 'contestada', derivacao: 'eventos', inicio: ha(de), fim: ha(ate), contestacao: contestadaPorEla('u7'), ...extra })
  const aceitar = async (id: string) => ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: true }))

  /** Minutos do u7 que contam desde `de` minutos atrás, e o que os testes daqui deixam para trás. */
  async function comCronometro(de: number, fazer: (x: { pedacos: () => Promise<{ id: string; inicio: string; fim: string }[]>; contado: () => Promise<number> }) => Promise<void>) {
    const desde = ha(de + 1)
    try {
      await fazer({
        pedacos: async () => (await banco()`select id, inicio, fim from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and origem = 'manual' and substituida_por is null and inicio >= ${desde} order by inicio`) as unknown as { id: string; inicio: string; fim: string }[],
        contado: async () => {
          const [s] = await banco()`select coalesce(sum(extract(epoch from fim - inicio) / 60), 0)::int as minutos from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and substituida_por is null and confianca <> 'estimada' and inicio >= ${desde}`
          return s.minutos as number
        },
      })
    } finally {
      await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and (inicio >= ${desde} or extras ? 'cronometro_id')`
      await banco()`delete from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u7'`
    }
  }

  /** 9h–12h com a hora do meio em disputa e a primeira hora já descartada: sobra a última. */
  async function comUltimoPedaco(fazer: (ultimo: { id: string; inicio: string; fim: string }) => Promise<void>) {
    await comCronometro(180, async ({ pedacos, contado }) => {
      await disputa('ss-h-meio', 120, 60)
      await cronometrado(rafael, ha(180), new Date().toISOString())
      const [primeiro, ultimo] = await pedacos()
      ok(await ferramenta(app, rafael, 'timesheet.descartar', { ...(await daSessao(primeiro.id)) }))
      await fazer(ultimo)
      await aceitar('ss-h-meio')
      expect(await contado()).toBe(120)
    })
  }

  it('movido por engano e trazido de volta, o trecho em disputa volta quando a disputa sai', () =>
    comUltimoPedaco(async (p) => {
      ok(await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: p.id, inicio: h(45, '01:00'), fim: h(45, '02:00') }))
      ok(await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: p.id, inicio: iso(p.inicio), fim: iso(p.fim) }))
    }))

  it('descartado na revisão e devolvido pela contestação, o trecho em disputa volta também', () =>
    comUltimoPedaco(async (p) => {
      await banco()`update sessao_trabalho set setor_id = 'contabil', anomalia = ${banco().json({ tipo: 'sessao_longa', texto: 'longa' })} where escritorio_id = ${ESC} and id = ${p.id}`
      ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { ...(await daSessao(String(p.id))), revisao: 'descartada', motivo: 'engano' }))
      ok(await ferramenta(app, rafael, 'timesheet.contestar', { ...(await daSessao(String(p.id))), motivo: 'tempo', correcao: 'foi trabalho' }))
      ok(await ferramenta(app, gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: p.id, aceita: true }))
    }))

  it.each([
    ['o que voltou segue de pé: o segundo trecho também volta', false, 180],
    ['o que voltou foi levado para outro dia: o segundo trecho não volta', true, 0],
  ])('parado todo em disputa, %s', (_, levar, total) =>
    comCronometro(180, async ({ pedacos, contado }) => {
      await disputa('ss-h-antes', 181, 90)
      await disputa('ss-h-depois', 90, 0)
      await cronometrado(rafael, ha(180), new Date(Date.now() - 1000).toISOString())
      expect(await pedacos()).toEqual([])
      await aceitar('ss-h-antes')
      const [voltou] = await pedacos()
      if (levar) ok(await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: voltou.id, inicio: h(45, '01:00'), fim: h(45, '02:00') }))
      await aceitar('ss-h-depois')
      expect(Math.abs((await contado()) - total)).toBeLessThanOrEqual(1)
    }),
  )

  it('a estimativa que o Gestor já decidiu não tira hora do cronômetro', () =>
    comCronometro(180, async ({ contado }) => {
      await disputa('ss-h-meio', 120, 60, { confianca: 'estimada', contestacao: banco().json({ status: 'aceita', so_gestor: true, motivo: 'tempo', correcao: 'x', por: 'u7' }) })
      await cronometrado(rafael, ha(180), new Date().toISOString(), { sobreposicao: 'manter' })
      expect(await contado()).toBe(180)
    }))
})

describe('a anomalia na confirmação', () => {
  const nova = async (inicio: string) => (await banco()`select id, anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${inicio}`)[0]

  it('a revista não esconde o excesso de outro dia', async () => {
    await sessao('ss-h-revista', { confianca: 'automatica', derivacao: 'eventos', anomalia: banco().json({ tipo: 'sessao_longa', texto: 'longa' }), inicio: h(32, '00:00'), fim: h(32, '16:00') })
    ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { sessao_id: 'ss-h-revista', revisao: 'mantida' }))
    ok(await ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao('ss-h-revista')), partes: [parte(h(20, '00:00'), h(20, '15:30'))] }))
    const n = await nova(h(20, '00:00'))
    expect(n.anomalia).toMatchObject({ tipo: 'dia_longo' })
    expect(n.anomalia.revisada_em).toBeUndefined()
  })

  it('o descarte que a contestação desfez não passa para a confirmada', async () => {
    await sessao('ss-h-voltou', { setor_id: 'contabil', atividade_id: null, confianca: 'automatica', derivacao: 'eventos', anomalia: banco().json({ tipo: 'sessao_longa', texto: 'longa' }), inicio: h(34, '20:00'), fim: h(34, '21:00') })
    ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { ...(await daSessao('ss-h-voltou')), revisao: 'descartada', motivo: 'engano' }))
    ok(await ferramenta(app, marina, 'timesheet.contestar', { ...(await daSessao('ss-h-voltou')), motivo: 'tempo', correcao: 'foi trabalho' }))
    ok(await ferramenta(app, gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-h-voltou', aceita: true }))
    ok(await ferramenta(app, marina, 'timesheet.confirmar', { ...(await daSessao('ss-h-voltou')) }))
    const n = await nova(h(34, '20:00'))
    expect(n.anomalia).toBeNull()
    ok(await ferramenta(app, marina, 'timesheet.descartar', { ...(await daSessao(String(n.id))) }))
    await recusa(marina, 'timesheet.contestar', { ...(await daSessao(String(n.id))), motivo: 'tempo', correcao: 'x' }, 'já foi substituída')
  })
})
