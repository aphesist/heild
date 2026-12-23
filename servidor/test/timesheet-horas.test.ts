import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, entrar, ferramenta } from './ajuda.ts'
import { derivar, sinais } from './timesheet-ajuda.ts'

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

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  gestorContabil = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
  marina = await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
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
    await recusa(marina, 'timesheet.confirmar', { sessao_id: 'ss-h-medida' }, 'já')
    expect(await contando(2)).toBe(60)
  })

  it('cinco capturadas esticadas uma a uma não viram cinco vezes o intervalo', async () => {
    const ids = [0, 1, 2, 3, 4].map((i) => `ss-h-pedaco-${i}`)
    for (const [i, id] of ids.entries()) await medida(id, h(3, `0${1 + Math.floor(i / 2)}:${i % 2 ? '30' : '00'}`), h(3, `0${1 + Math.floor((i + 1) / 2)}:${(i + 1) % 2 ? '30' : '00'}`))
    const partes = [parte(h(3, '01:00'), h(3, '03:30'))]
    ok(await ferramenta(app, marina, 'timesheet.confirmar', { sessao_id: ids[0], partes, sobreposicao: 'manter' }))
    for (const id of ids.slice(1)) await recusa(marina, 'timesheet.confirmar', { sessao_id: id, partes, sobreposicao: 'manter' }, 'já')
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
    ok(await ferramenta(app, marina, 'timesheet.contestar', { sessao_id: id, motivo: 'cliente', correcao: 'era de outro cliente' }))
    for (const sobreposicao of ['manter', 'substituir']) await recusa(marina, 'timesheet.lancar', { cliente_id: 'c5', inicio: h(5, '01:00'), fim: h(5, '02:00'), sobreposicao }, 'aguarda o Gestor')
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: false, motivo_recusa: 'o cliente está certo' }))
    expect(await contando(5)).toBe(60)
  })

  it('duas confirmações do mesmo horário ao mesmo tempo: só uma entra', async () => {
    await sessao('ss-h-par-a', { inicio: h(6, '01:00'), fim: h(6, '02:00') })
    await sessao('ss-h-par-b', { inicio: h(6, '03:00'), fim: h(6, '04:00') })
    const partes = [parte(h(6, '01:00'), h(6, '02:00'))]
    const r = await Promise.all(['ss-h-par-a', 'ss-h-par-b'].map((sessao_id) => ferramenta(app, marina, 'timesheet.confirmar', { sessao_id, partes, sobreposicao: 'manter' })))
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

    // E mexer numa sessão antiga não agenda o dia dela.
    await sessao('ss-h-antiga', { confianca: 'automatica', derivacao: 'eventos', inicio: h(100, '01:00'), fim: h(100, '02:00') })
    await banco()`update sessao_trabalho set rotulo = 'mexida' where escritorio_id = ${ESC} and id = 'ss-h-antiga'`
    expect(await banco()`select 1 from derivacao_pendente where escritorio_id = ${ESC} and usuario_id = 'u8' and dia = ${dia(100)}`).toHaveLength(0)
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
    ok(await ferramenta(app, marina, 'timesheet.confirmar', { sessao_id: 'ss-h-anomala' }))
    const [nova] = await banco()`select anomalia from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u8' and substituida_por is null and inicio = ${h(17, '01:00')}`
    expect(nova.anomalia).toMatchObject({ tipo: 'sessao_longa' })
  })

  it('confirmar além do teto do dia passa, mas fica marcado para outra pessoa', async () => {
    ok(await ferramenta(app, adm, 'timesheet.configurar', { teto_medido_horas: 4 }))
    try {
      await sessao('ss-h-comprida', { inicio: h(18, '00:30'), fim: h(18, '05:30') })
      ok(await ferramenta(app, marina, 'timesheet.confirmar', { sessao_id: 'ss-h-comprida' }))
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
    ok(await ferramenta(app, marina, 'timesheet.confirmar_lote', { item_ids: ['ic-h-feito', 'ic-h-pendente'] }))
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
    for (const dominio of ['*.com.br', 'com.br', 'mail.google.com', 'web.whatsapp.com', 'https://exemplo.com.br/entrar']) {
      const pedido = await ferramenta(app, marina, 'extensao.portal.pedir', { portal: 'Portal de teste', dominio, motivo: 'teste' })
      expect(pedido.status, `${dominio}: ${JSON.stringify(pedido.corpo)}`).toBe(400)
      expect((await ferramenta(app, adm, 'extensao.portal.configurar', { portal_id: portal.id, dominio })).status, dominio).toBe(400)
    }
    ok(await ferramenta(app, marina, 'extensao.portal.pedir', { portal: 'Portal de teste', dominio: 'portal.prefeituradeteste.sp.gov.br', motivo: 'teste' }))
  })
})
