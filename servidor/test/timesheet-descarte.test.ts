import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { doItem, doLote, periodoDoItem, daSessao } from './timesheet-ajuda.ts'
import '../src/timesheet.ts'

/** Descartar ("não era trabalho") só vale para a pergunta aberta. */
describe('descarte do item de confirmação', () => {
  const app = api()
  let t = ''
  beforeAll(async () => {
    t = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u1' })
  })
  afterAll(() => app.close())

  const h = (hora: string) => `2026-11-10T${hora}:00-03:00`
  const sessao = (id: string, de: string, ate: string) =>
    banco()`insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, rotulo, origem, inicio, fim, confianca, evidencias, pacote)
      values ('esc-andrade', ${id}, 'pessoa', 'u1', 'u1', 'fiscal', 'medido', 'plataforma', ${h(de)}, ${h(ate)}, 'automatica', '[]', 'contabil')`
  const item = (id: string, de: string, ate: string, ref: string | null = null) =>
    banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, sugestao, situacao, sessao_ref_id, expira_em)
      values ('esc-andrade', ${id}, 'u1', 'fiscal', '2026-11-10', ${h(de)}, ${h(ate)}, 'portal', ${id}, '—', ${banco().json({ rotulo: 'do item', atividade_id: 'FIS-019' })}, 'pendente', ${ref}, ${'2026-12-01T00:00:00Z'})`
  const ler = async (id: string) => (await banco()`select situacao, resultado, sessao_id from item_confirmacao where id = ${id}`)[0]!
  const contando = async (de: string, ate: string) =>
    (await banco()`select count(*)::int n from sessao_trabalho where usuario_dono_id = 'u1' and confianca = 'confirmada' and substituida_por is null and inicio >= ${h(de)} and fim <= ${h(ate)}`)[0]!.n
  const usar = (nome: string, corpo: Record<string, unknown>) => ferramenta(app, t, nome, corpo)
  const recusa = async (nome: string, corpo: Record<string, unknown>, mensagem: string) => {
    const r = await usar(nome, corpo)
    expect(r.status, JSON.stringify(r.corpo)).toBe(422)
    expect(r.corpo.mensagem).toBe(mensagem)
  }

  const migrar = async () => {
    const sql = readFileSync(new URL('../../app/supabase/migrations/20261224120000_e7a_sem_registro_uma_vez.sql', import.meta.url), 'utf8')
    await banco()`alter table item_confirmacao drop constraint e7a_sem_registro_uma_vez`
    await banco().unsafe(sql)
  }

  it('confirmado numa tela, "não era trabalho" na outra que não viu: recusa, e a hora segue contando', async () => {
    await item('ic-x1', '05:00', '05:30')
    expect((await usar('timesheet.confirmar', await doItem('ic-x1'))).status).toBe(200)
    const antes = await ler('ic-x1')
    await recusa('timesheet.descartar', await doItem('ic-x1'), 'Este item já foi confirmado: o tempo segue contando.')
    expect(await ler('ic-x1')).toEqual(antes)
    expect(await contando('05:00', '05:30')).toBe(1)
  })

  it('descartado e vencido são recusados dizendo o estado, ao descartar e ao confirmar', async () => {
    await item('ic-x2', '05:30', '06:00')
    expect((await usar('timesheet.descartar', await doItem('ic-x2'))).status).toBe(200)
    await recusa('timesheet.descartar', await doItem('ic-x2'), 'Este item já saiu como “não era trabalho”.')
    await recusa('timesheet.confirmar', await doItem('ic-x2'), 'Este item já saiu como “não era trabalho”.')

    await item('ic-x3', '06:00', '06:30')
    await banco()`update item_confirmacao set situacao = 'expirado', expira_em = now() - interval '1 day' where id = 'ic-x3'`
    await recusa('timesheet.descartar', await doItem('ic-x3'), 'Este item venceu: passaram os 7 dias.')
    await recusa('timesheet.confirmar', await doItem('ic-x3'), 'Este item venceu: passaram os 7 dias.')
    expect((await ler('ic-x3')).situacao).toBe('expirado')
  })

  it('o marcado ainda se descarta', async () => {
    await item('ic-x4', '06:30', '07:00')
    expect((await usar('timesheet.marcar', { item_id: 'ic-x4', marcado: true })).status).toBe(200)
    expect((await usar('timesheet.descartar', await doItem('ic-x4'))).status).toBe(200)
    expect((await ler('ic-x4')).situacao).toBe('descartado')
  })

  // Todas as sessões do intervalo, como estão: o que prova que fechar a pergunta não mexe em hora.
  const horas = (de: string, ate: string) =>
    banco()`select confianca, origem, inicio, fim, substituida_por is null as viva from sessao_trabalho where usuario_dono_id = 'u1' and inicio >= ${h(de)} and fim <= ${h(ate)} order by inicio, substituida_por nulls last`
  const semPergunta = async (id: string, sessaoId: string) =>
    expect(await ler(id)).toEqual({ situacao: 'confirmado', resultado: 'confirmado pela sessão', sessao_id: sessaoId })
  const nova = async (antiga: string) => String((await banco()`select substituida_por from sessao_trabalho where id = ${antiga}`)[0]!.substituida_por)

  it('confirmar a sessão direto fecha o item dela, com sugestão ou sem, e não muda hora nenhuma', async () => {
    // O controle, sem item: o que a confirmação faz com as horas por si.
    await sessao('ss-ctrl', '03:00', '03:30')
    expect((await usar('timesheet.confirmar', { ...(await daSessao('ss-ctrl')) })).status).toBe(200)
    const controle = (await horas('03:00', '03:30')).map((s) => [s.confianca, s.origem, s.viva, s.fim - s.inicio])

    for (const [sid, iid, de, ate, sugestao] of [
      ['ss-x5', 'ic-x5', '07:00', '07:30', true],
      ['ss-x8', 'ic-x8', '03:30', '04:00', false],
    ] as const) {
      await sessao(sid, de, ate)
      await item(iid, de, ate, sid)
      if (!sugestao) await banco()`update item_confirmacao set sugestao = '{}'::jsonb where id = ${iid}`
      expect((await usar('timesheet.confirmar', { ...(await daSessao(sid)) })).status).toBe(200)
      await semPergunta(iid, await nova(sid))
      const depois = await horas(de, ate)
      expect(depois.map((s) => [s.confianca, s.origem, s.viva, s.fim - s.inicio])).toEqual(controle)
      await recusa('timesheet.descartar', await doItem(iid), 'Este item já foi confirmado: o tempo segue contando.')
      await recusa('timesheet.confirmar', await doItem(iid), 'Este item já foi confirmado: o tempo segue contando.')
      expect(await horas(de, ate)).toEqual(depois)
    }
  })

  it('corrigir a sessão também fecha; confirmar pelo item leva junto o outro item da mesma sessão', async () => {
    await sessao('ss-x9', '02:00', '02:30')
    await item('ic-x9', '02:00', '02:30', 'ss-x9')
    const corrigida = await usar('timesheet.confirmar', { ...(await daSessao('ss-x9')), partes: [{ inicio: h('02:00'), fim: h('02:20'), cliente_id: null, atividade_id: 'FIS-019', rotulo: 'corrigido' }] })
    expect(corrigida.status, JSON.stringify(corrigida.corpo)).toBe(200)
    await semPergunta('ic-x9', await nova('ss-x9'))

    await sessao('ss-y1', '01:00', '01:30')
    await item('ic-y1', '01:00', '01:30', 'ss-y1')
    await item('ic-y2', '01:00', '01:30', 'ss-y1')
    const r = await usar('timesheet.confirmar_lote', await doLote(['ic-y1', 'ic-y2']))
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados).toMatchObject({ confirmados: ['ic-y1'], recusados: [{ item_id: 'ic-y2', encerrado: true }] })
    await semPergunta('ic-y2', await nova('ss-y1'))
    expect((await ler('ic-y1')).situacao).toBe('confirmado')
    expect(await contando('01:00', '01:30')).toBe(1)
  })

  it('outra pergunta aberta sobre a sessão não passa por "não era esta" já feito', async () => {
    await sessao('ss-y3', '00:00', '00:30')
    await item('ic-y3', '00:00', '00:30', 'ss-y3')
    expect((await usar('timesheet.nao_era_esta', { sessao_id: 'ss-y3' })).status).toBe(200)
    expect((await banco()`select tipo from item_confirmacao where sessao_ref_id = 'ss-y3' order by tipo`).map((i) => i.tipo)).toEqual(['nao_era_esta', 'portal'])
  })

  // Dado antigo: a sessão confirmada e a pergunta ainda aberta.
  const reabrir = (id: string) => banco()`update item_confirmacao set situacao = 'pendente', resultado = null, sessao_id = null where id = ${id}`

  it('pergunta que ficou aberta com a sessão já confirmada: não sai como "não era trabalho", e a migração a fecha', async () => {
    await reabrir('ic-x5')
    await recusa('timesheet.descartar', await doItem('ic-x5'), 'O tempo deste item já foi confirmado na sessão e segue contando.')
    expect((await ler('ic-x5')).situacao).toBe('pendente')
    const antes = await horas('07:00', '07:30')
    await migrar()
    await semPergunta('ic-x5', await nova('ss-x5'))
    expect(await horas('07:00', '07:30')).toEqual(antes)
    await reabrir('ic-x5')
  })

  it('descartar a sessão fecha a pergunta sobre ela como "não era trabalho"', async () => {
    await sessao('ss-x6', '07:30', '08:00')
    await item('ic-x6', '07:30', '08:00', 'ss-x6')
    expect((await usar('timesheet.descartar', { ...(await daSessao('ss-x6')) })).status).toBe(200)
    expect(await ler('ic-x6')).toEqual({ situacao: 'descartado', resultado: 'descartado na sessão', sessao_id: null })
    await recusa('timesheet.descartar', await doItem('ic-x6'), 'Este item já saiu como “não era trabalho”.')
  })

  it('a chamada direta ao repositório segue a mesma regra', async () => {
    const direta = async (metodo: string, id: string, ...resto: unknown[]) =>
      app.inject({ method: 'POST', url: '/v1/operacoes', headers: { authorization: `Bearer ${t}`, 'idempotency-key': `descarte-${metodo}-${id}` }, payload: { comando: { tipo: 'operacao', operacao: `itensConfirmacao.${metodo}`, argumentos: [id, ...resto] } } })
    for (const [metodo, id, mensagem] of [
      ['descartar', 'ic-x1', 'Este item já foi confirmado: o tempo segue contando.'],
      ['descartar', 'ic-x3', 'Este item venceu: passaram os 7 dias.'],
      ['descartar', 'ic-x5', 'O tempo deste item já foi confirmado na sessão e segue contando.'],
    ] as const) {
      const antes = await ler(id)
      const r = await direta(metodo, id, { periodo: await periodoDoItem(id) })
      expect(r.statusCode, r.body).not.toBe(200)
      expect(r.json().mensagem ?? r.body).toContain(mensagem)
      expect(await ler(id)).toEqual(antes)
    }
  })

  it('a migração devolve a "confirmado" o item descartado depois de confirmado, e não mexe no resto', async () => {
    await item('ic-x7', '04:00', '04:30')
    expect((await usar('timesheet.confirmar', await doItem('ic-x7'))).status).toBe(200)
    const confirmado = await ler('ic-x7')
    await banco()`update item_confirmacao set situacao = 'descartado', resultado = 'não era trabalho' where id = 'ic-x7'`
    await migrar()
    expect(await ler('ic-x7')).toEqual(confirmado)
    expect((await ler('ic-x2')).situacao).toBe('descartado')
    expect((await ler('ic-x6')).situacao).toBe('descartado')
    expect(await contando('04:00', '04:30')).toBe(1)
  })
})
