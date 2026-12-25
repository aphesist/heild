import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { minutosDeFora, textoDoResto } from '@/dados/timesheet-tempo'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { traduzir } from '../src/executor/executor.ts'
import '../src/timesheet.ts'
import { derivar, doItem, doLote, periodoDoItem, sinais, daSessao } from './timesheet-ajuda.ts'

/**
 * Nenhum minuto fica sem sessão, sem resposta e sem pergunta: os roteiros da releitura do #93, um
 * por nome, e o que muda na resposta, na recusa e na migração.
 */

const ESC = 'esc-andrade'
const PASSOU = 'O período mudou: veja a pergunta de novo. A sessão dela mudou de horário: responda na própria sessão.'
const app = api()
let adm: string
let pessoa: string
const AGORA = Date.parse('2026-11-16T12:00:00-03:00')
const DIAS = ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13']

const h = (dia: string, hora: string) => `${dia}T${hora}:00-03:00`

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  pessoa = await entrar(app, { escritorio_id: ESC, usuario_id: 'u9' })
  // Este arquivo tem banco só dele: o que a semente tiver nestes dias (e nas vésperas) sai.
  await banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    const de = h('2026-11-02', '00:00')
    const ate = h('2026-11-13', '23:59')
    await tx`delete from item_confirmacao where usuario_id = 'u9' and dia in ${tx(DIAS)}`
    await tx`delete from sessao_trabalho where usuario_dono_id = 'u9' and inicio >= ${de} and inicio <= ${ate}`
    await tx`delete from evento where ator_id = 'u9' and criado_em >= ${de} and criado_em <= ${ate}`
  })
})
afterAll(() => app.close())

let n = 0
const sessao = async (dia: string, de: string, ate: string, confianca = 'automatica') => {
  const id = `ss-perg-${++n}`
  await banco()`
    insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, cliente_id, rotulo, origem, inicio, fim, confianca)
    values (${ESC}, ${id}, 'pessoa', 'u9', 'u9', 'fiscal', 'c5', 'teste', 'plataforma', ${h(dia, de)}, ${h(dia, ate)}, ${confianca})`
  return id
}
/** O dia cheio menos um buraco, de 10:10 a 10:45. */
async function diaComUmBuraco(dia: string) {
  await sessao(dia, '08:00', '10:10')
  await sessao(dia, '10:45', '12:00')
  await sessao(dia, '13:00', '18:00')
}
const item = async (dia: string, de: string, ate: string, o: { tipo?: string; situacao?: string; ref?: string; chave?: string } = {}) => {
  const id = `ic-perg-${++n}`
  await banco()`
    insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, sessao_ref_id, chave_derivacao, expira_em)
    values (${ESC}, ${id}, 'u9', 'fiscal', ${dia}, ${h(dia, de)}, ${h(dia, ate)}, ${o.tipo ?? 'portal'}, ${id}, 'teste', ${o.situacao ?? 'pendente'}, ${o.ref ?? null}, ${o.chave ?? null}, ${new Date(AGORA + 30 * 86_400_000).toISOString()})`
  return id
}
const ler = async (id: string) => (await banco()`select situacao, resultado, chave_derivacao from item_confirmacao where id = ${id}`)[0]!
const abertos = async (dia: string) =>
  (
    await banco()`
      select id, tipo, to_char(inicio at time zone 'America/Sao_Paulo', 'HH24:MI') || '-' || to_char(fim at time zone 'America/Sao_Paulo', 'HH24:MI') as faixa
      from item_confirmacao where usuario_id = 'u9' and dia = ${dia} and situacao in ('pendente','marcado') order by inicio, id`
  ).map((i) => ({ id: String(i.id), o: `${i.tipo} ${i.faixa}` }))
const faixas = async (dia: string) => (await abertos(dia)).map((i) => i.o)
const rodar = (dia: string) => derivar(ESC, 'u9', dia, dia, AGORA)
/** O dia volta a ficar vazio para o roteiro seguinte. */
const limparDia = (dia: string) =>
  banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`delete from item_confirmacao where usuario_id = 'u9' and dia = ${dia}`
    await tx`delete from sessao_trabalho where usuario_dono_id = 'u9' and inicio >= ${h(dia, '00:00')} and inicio <= ${h(dia, '23:59')}`
    await tx`delete from atividade_pulso where usuario_id = 'u9' and em >= ${h(dia, '00:00')} and em <= ${h(dia, '23:59')}`
    await tx`delete from pulso_portal where usuario_id = 'u9' and dia = ${dia}`
  })
const usar = (nome: string, corpo: Record<string, unknown>, token = pessoa) => ferramenta(app, token, nome, corpo)
const feito = async (nome: string, corpo: Record<string, unknown>, token = pessoa) => {
  const r = await usar(nome, corpo, token)
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo
}
const recusa = async (nome: string, corpo: Record<string, unknown>, mensagem: string) => {
  const r = await usar(nome, corpo)
  expect(r.status, JSON.stringify(r.corpo)).toBe(422)
  expect(r.corpo.mensagem).toBe(mensagem)
}
const portal = (dia: string, de: string, ate: string) => sinais(ESC, 'u9', h(dia, de), h(dia, ate), { fonte: 'extensao', tela: null, portal: 'eCAC', metodo: 'url' })
const migrar = async () => {
  const sql = readFileSync(new URL('../../app/supabase/migrations/20261224120000_e7a_sem_registro_uma_vez.sql', import.meta.url), 'utf8')
  await banco()`alter table item_confirmacao drop constraint if exists e7a_sem_registro_uma_vez`
  await banco().unsafe(sql)
}

describe('os roteiros em que a pergunta sumia', () => {
  it('pulsos atrasados viram item de portal, a pessoa diz que não era trabalho: o resto segue perguntado', async () => {
    const dia = DIAS[0]!
    await diaComUmBuraco(dia)
    await rodar(dia)
    const [antes] = await abertos(dia)
    expect(antes!.o).toBe('buraco 10:10-10:45')

    await portal(dia, '10:11', '10:29')
    await rodar(dia)
    const depois = await abertos(dia)
    // O mesmo item, encolhido no lugar: não há troca que possa perder o intervalo.
    expect(depois.map((i) => i.o)).toEqual(['portal 10:11-10:29', 'buraco 10:29-10:45'])
    expect(depois[1]!.id).toBe(antes!.id)

    await feito('timesheet.descartar', await doItem(depois[0]!.id))
    await rodar(dia)
    await rodar(dia)
    expect(await abertos(dia)).toEqual([{ id: antes!.id, o: 'buraco 10:29-10:45' }])
  })

  it('a sessão que encurtou o buraco é descartada: o que ela não cobria segue perguntado', async () => {
    const dia = DIAS[1]!
    await diaComUmBuraco(dia)
    await rodar(dia)
    const curta = await sessao(dia, '10:10', '10:20')
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 10:20-10:45'])
    // "Não era trabalho" na sessão é resposta: esses 10 minutos não voltam.
    await feito('timesheet.descartar', { ...(await daSessao(curta)) })
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 10:20-10:45'])
  })

  it('o lançamento que encurtou o buraco é apagado: o intervalo inteiro volta (apagar não é resposta)', async () => {
    const dia = DIAS[2]!
    await diaComUmBuraco(dia)
    await rodar(dia)
    const [antes] = await abertos(dia)
    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, '10:10'), fim: h(dia, '10:20') })
    const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 10:20-10:45'])
    await feito('timesheet.descartar', { ...(await daSessao(lancado)) })
    await rodar(dia)
    expect(await abertos(dia)).toEqual([{ id: antes!.id, o: 'buraco 10:10-10:45' }])
  })

  it('na migração, a repetida que cruza em parte não leva o pedaço descoberto junto', async () => {
    const dia = DIAS[3]!
    await diaComUmBuraco(dia)
    await rodar(dia)
    const [derivada] = await abertos(dia)
    await banco()`alter table item_confirmacao drop constraint e7a_sem_registro_uma_vez`
    await banco()`update item_confirmacao set fim = ${h(dia, '10:30')} where id = ${derivada!.id}`
    const marcada = await item(dia, '10:20', '10:45', { tipo: 'buraco', situacao: 'marcado' })
    await migrar()
    expect(await ler(derivada!.id)).toEqual({ situacao: 'expirado', resultado: 'recalculado', chave_derivacao: null })
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 10:10-10:20', 'buraco 10:20-10:45'])
    expect((await ler(marcada)).situacao).toBe('marcado')
    // Quem responde a tela velha não lê "passaram os 7 dias".
    await recusa('timesheet.confirmar', { ...(await doItem(derivada!.id)), partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, '10:10'), fim: h(dia, '10:30') }] }, 'O período foi recalculado: veja a pergunta nova.')
    await recusa('timesheet.descartar', await doItem(derivada!.id), 'O período foi recalculado: veja a pergunta nova.')
  })

  it('dia no teto de perguntas: o resto de um item que já existia entra assim mesmo', async () => {
    const dia = DIAS[4]!
    await feito('timesheet.configurar', { itens_dia: 1 }, adm)
    await diaComUmBuraco(dia)
    await rodar(dia)
    await sessao(dia, '10:20', '10:30')
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 10:10-10:20', 'buraco 10:30-10:45'])
    // E o portal que nasce dentro de uma pergunta aberta também é resto dela.
    await portal(dia, '10:31', '10:45')
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 10:10-10:20', 'portal 10:31-10:45'])
    await feito('timesheet.configurar', { itens_dia: 8 }, adm)
  })
})

describe('a resposta que vale e o que a recusa diz', () => {
  it('confirmar só uma parte do "sem registro": o resto fica escrito na resposta e não volta', async () => {
    expect(textoDoResto(1)).toBe('o outro 1 min fica como não trabalhado')
    expect(textoDoResto(25)).toBe('os outros 25 min ficam como não trabalhados')
    expect(minutosDeFora({ inicio: h(DIAS[5]!, '10:10'), fim: h(DIAS[5]!, '10:45') }, [{ inicio: h(DIAS[5]!, '10:00'), fim: h(DIAS[5]!, '10:50') }])).toBe(0)
    for (const [dia, ate, resto] of [
      [DIAS[5]!, '10:20', ' · os outros 25 min ficam como não trabalhados'],
      [DIAS[6]!, '10:44', ' · o outro 1 min fica como não trabalhado'],
    ] as const) {
      await diaComUmBuraco(dia)
      await rodar(dia)
      const [aberto] = await abertos(dia)
      await feito('timesheet.confirmar', { ...(await doItem(aberto!.id)), partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'Apuração', inicio: h(dia, '10:10'), fim: h(dia, ate) }] })
      expect((await ler(aberto!.id)).resultado).toBe(`FIS-002 Apuração${resto}`)
      await rodar(dia)
      expect(await faixas(dia)).toEqual([])
    }
  })

  it('"não era esta" sobre sessão já confirmada: descartar o item não apaga o tempo confirmado', async () => {
    const dia = DIAS[7]!
    const s = await sessao(dia, '09:00', '09:30')
    await feito('timesheet.confirmar', { ...(await daSessao(s)) })
    const [{ substituida_por: confirmada }] = (await banco()`select substituida_por from sessao_trabalho where id = ${s}`) as unknown as [{ substituida_por: string }]
    await feito('timesheet.nao_era_esta', { sessao_id: confirmada })
    const [aberto] = await abertos(dia)
    const horas = () => banco()`select inicio, fim, confianca from sessao_trabalho where usuario_dono_id = 'u9' and substituida_por is null and inicio >= ${h(dia, '00:00')} and inicio < ${h(dia, '23:59')} order by inicio`
    const antes = await horas()
    expect(antes.map((x) => x.confianca)).toEqual(['confirmada'])
    const r = await usar('timesheet.descartar', await doItem(aberto!.id))
    expect(r.status, JSON.stringify(r.corpo)).toBe(422)
    expect(await horas()).toEqual(antes)
  })

  it('contestação recusada fecha a pergunta sobre a sessão, com o porquê, e a migração fecha as antigas', async () => {
    const dia = DIAS[8]!
    const s = await sessao(dia, '09:00', '09:30')
    const q = await item(dia, '09:00', '09:30', { ref: s })
    await feito('timesheet.contestar', { ...(await daSessao(s)), motivo: 'tempo', correcao: 'foi menos' })
    await feito('timesheet.decidir_contestacao', { sessao_id: s, aceita: false, motivo_recusa: 'o relatório mostra os 30 min' }, adm)
    const fechado = await ler(q)
    expect(fechado).toMatchObject({ situacao: 'confirmado', resultado: 'mantido pela gestão: o relatório mostra os 30 min' })
    await recusa('timesheet.descartar', await doItem(q), 'Este item já foi confirmado: o tempo segue contando.')

    await banco()`update item_confirmacao set situacao = 'pendente', resultado = null, sessao_id = null where id = ${q}`
    await migrar()
    expect(await ler(q)).toEqual(fechado)
  })

  it('a migração não diz "confirmado" do que foi descartado depois, nem mexe em mês fechado', async () => {
    const dia = DIAS[8]!
    const velha = await sessao(dia, '11:00', '11:30')
    const nova = await sessao(dia, '11:00', '11:30', 'confirmada')
    await banco()`update sessao_trabalho set origem = 'confirmacao', substituida_por = 'descartada' where id = ${nova}`
    await banco()`update sessao_trabalho set substituida_por = ${nova} where id = ${velha}`
    const q = await item(dia, '11:00', '11:30', { ref: velha })
    // Outubro está fechado na semente: o item descartado dali não se mexe, mesmo com a sessão confirmada.
    const antigo = `ic-perg-${++n}`
    expect((await banco()`select 1 from fechamento_timesheet where escritorio_id = ${ESC} and competencia = '2026-10'`).length).toBeGreaterThan(0)
    await banco().begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, rotulo, origem, inicio, fim, confianca)
        values (${ESC}, 'ss-perg-fechada', 'pessoa', 'u9', 'u9', 'fiscal', 'teste', 'confirmacao', '2026-10-20T09:00:00-03:00', '2026-10-20T09:30:00-03:00', 'confirmada')`
      await tx`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, sessao_id, expira_em)
        values (${ESC}, ${antigo}, 'u9', 'fiscal', '2026-10-20', '2026-10-20T09:00:00-03:00', '2026-10-20T09:30:00-03:00', 'portal', ${antigo}, 'teste', 'descartado', 'ss-perg-fechada', now())`
    })
    await migrar()
    expect((await ler(q)).situacao).toBe('pendente')
    expect((await ler(antigo)).situacao).toBe('descartado')
  })

  it('a migração diz "recalculado" do que a derivação antiga venceu com o prazo no futuro', async () => {
    const dia = DIAS[0]!
    await limparDia(dia)
    await diaComUmBuraco(dia)
    await rodar(dia)
    const [derivada] = await abertos(dia)
    // Como o código antigo deixava a pergunta trocada: vencida, sem o porquê e com a chave presa.
    await banco()`update item_confirmacao set situacao = 'expirado', expira_em = ${new Date(Date.now() + 86_400_000).toISOString()} where id = ${derivada!.id}`
    const porPrazo = await item(dia, '14:00', '14:30', { situacao: 'expirado', chave: 'velha-por-prazo' })
    await banco()`update item_confirmacao set expira_em = ${new Date(Date.now() - 86_400_000).toISOString()} where id = ${porPrazo}`
    await migrar()
    expect(await ler(derivada!.id)).toEqual({ situacao: 'expirado', resultado: 'recalculado', chave_derivacao: null })
    expect(await ler(porPrazo)).toEqual({ situacao: 'expirado', resultado: null, chave_derivacao: 'velha-por-prazo' })
  })

  it('pedido de correção sobre contestação recusada é recusado: o item não se confirmaria nem se descartaria', async () => {
    const dia = DIAS[0]!
    await limparDia(dia)
    const s = await sessao(dia, '14:00', '14:30')
    await banco()`update sessao_trabalho set anomalia = ${banco().json({ tipo: 'sessao_longa', texto: 'teste' })} where id = ${s}`
    await feito('timesheet.contestar', { ...(await daSessao(s)), motivo: 'tempo', correcao: 'foi menos' })
    await feito('timesheet.decidir_contestacao', { sessao_id: s, aceita: false, motivo_recusa: 'fica' }, adm)
    const r = await usar('timesheet.revisar_anomalia', { sessao_id: s, revisao: 'corrigida' }, adm)
    expect([r.status, r.corpo.mensagem]).toEqual([422, 'A contestação desta sessão foi recusada: só o Gestor muda. Para corrigir, aceite a contestação de novo e diga a correção.'])
    expect(await banco()`select id from item_confirmacao where sessao_ref_id = ${s}`).toHaveLength(0)
    await feito('timesheet.revisar_anomalia', { sessao_id: s, revisao: 'mantida' }, adm)
  })

  it('violar a restrição de uma pergunta por intervalo vira recusa que diz o que houve, não erro interno', () => {
    const e = traduzir(Object.assign(new Error('conflicting key value'), { code: '23P01', constraint_name: 'e7a_sem_registro_uma_vez' }))
    expect([e.codigo, e.message]).toEqual(['REGRA_DE_NEGOCIO', 'Este intervalo já tem uma pergunta "sem registro" aberta.'])
  })
})

describe('confirmar um portal em parte: o resto volta a ser perguntado', () => {
  const parte = (dia: string, de: string, ate: string) => ({ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'Apuração', inicio: h(dia, de), fim: h(dia, ate) })
  const portais = async (dia: string) => (await faixas(dia)).filter((f) => f.startsWith('portal'))
  /** Manhã contada e a tarde inteira no portal. */
  async function tardeNoPortal(dia: string) {
    await limparDia(dia)
    await sessao(dia, '08:00', '12:00')
    await portal(dia, '13:00', '17:59')
    await rodar(dia)
    const [p] = await abertos(dia)
    expect(p!.o).toMatch(/^portal 13:00-1(7:5|8:0)/)
    return { id: p!.id, fim: p!.o.slice(-5) }
  }

  it.each([
    ['o começo', DIAS[1]!, '13:00', '13:30', (fim: string) => [`portal 13:30-${fim}`]],
    ['o meio', DIAS[2]!, '14:00', '14:30', (fim: string) => ['portal 13:00-14:00', `portal 14:30-${fim}`]],
    ['o fim', DIAS[3]!, '17:00', '18:00', () => ['portal 13:00-17:00']],
  ])('confirmado %s', async (_onde, dia, de, ate, resto) => {
    // Com o teto em 1: o resto de uma pergunta que já existia não passa por ele.
    await feito('timesheet.configurar', { itens_dia: 1 }, adm)
    const item_ = await tardeNoPortal(dia)
    const [{ expira_em }] = (await banco()`select expira_em from item_confirmacao where id = ${item_.id}`) as unknown as [{ expira_em: Date }]
    await feito('timesheet.confirmar', { ...(await doItem(item_.id)), partes: [parte(dia, de, ate)] })
    await rodar(dia)
    await rodar(dia)
    expect(await portais(dia)).toEqual(resto(item_.fim))
    for (const aberto of (await abertos(dia)).filter((a) => a.o.startsWith('portal')))
      expect((await banco()`select expira_em from item_confirmacao where id = ${aberto.id}`)[0]!.expira_em).toEqual(expira_em)
    // "Não era trabalho" no resto encerra: não volta outra vez.
    for (const aberto of (await abertos(dia)).filter((a) => a.o.startsWith('portal'))) await feito('timesheet.descartar', await doItem(aberto.id))
    await rodar(dia)
    expect(await portais(dia)).toEqual([])
    await feito('timesheet.configurar', { itens_dia: 8 }, adm)
  })
})

describe('confirmar em parte um item com pista que não é portal', () => {
  it.each(['nao_era_esta', 'sessao_longa'])('%s com o dia no teto: o resto é perguntado, com o mesmo prazo', async (tipo) => {
    const dia = DIAS[0]!
    await limparDia(dia)
    await sessao(dia, '10:00', '12:00')
    const s = await sessao(dia, '13:00', '18:00')
    // A outra pergunta do dia (08:00-10:00) já enche o teto.
    await feito('timesheet.configurar', { itens_dia: 1 }, adm)
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 08:00-10:00'])
    if (tipo === 'nao_era_esta') await feito('timesheet.nao_era_esta', { sessao_id: s })
    else await item(dia, '13:00', '18:00', { tipo, ref: s })
    const respondido = (await abertos(dia)).find((i) => i.o.startsWith(tipo))!
    const [{ expira_em }] = (await banco()`select expira_em from item_confirmacao where id = ${respondido.id}`) as unknown as [{ expira_em: Date }]
    await feito('timesheet.confirmar', { ...(await doItem(respondido.id)), partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, '13:00'), fim: h(dia, '15:00') }], sobreposicao: 'manter' })
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 08:00-10:00', 'buraco 15:00-18:00'])
    const resto = (await abertos(dia)).at(-1)!
    expect((await banco()`select expira_em from item_confirmacao where id = ${resto.id}`)[0]!.expira_em).toEqual(expira_em)
    await feito('timesheet.configurar', { itens_dia: 8 }, adm)
  })
})

describe('a resposta de uma tela desatualizada não alcança o que cresceu', () => {
  it('a sessão ainda contando que passou do "não era esta" não sai inteira pelo item', async () => {
    const dia = DIAS[1]!
    await limparDia(dia)
    const s = await sessao(dia, '09:00', '09:30')
    await banco()`update sessao_trabalho set ao_vivo = true where id = ${s}`
    await feito('timesheet.nao_era_esta', { sessao_id: s, sugestao: { cliente_id: 'c5', atividade_id: 'FIS-002' } })
    const [{ id }] = (await banco()`select id from item_confirmacao where sessao_ref_id = ${s}`) as unknown as [{ id: string }]
    const lido = await periodoDoItem(id)
    await banco()`update sessao_trabalho set fim = ${h(dia, '11:30')} where id = ${s}`

    await recusa('timesheet.descartar', { item_id: id, periodo: lido }, PASSOU)
    await recusa('timesheet.confirmar', { item_id: id, periodo: lido, partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, '09:00'), fim: h(dia, '09:30') }] }, PASSOU)
    const lote = await feito('timesheet.confirmar_lote', { item_ids: [id], periodos: { [id]: lido } })
    expect(lote.dados).toMatchObject({ confirmados: [], motivos: { m1: PASSOU } })
    const g = await app.inject({ method: 'POST', url: '/v1/operacoes', headers: { authorization: `Bearer ${pessoa}`, 'idempotency-key': 'viva-descartar' }, payload: { comando: { tipo: 'operacao', operacao: 'itensConfirmacao.descartar', argumentos: [id, { periodo: lido }], ids: [] } } })
    expect(g.statusCode, g.body).toBe(422)
    expect((await banco()`select substituida_por from sessao_trabalho where id = ${s}`)[0]!.substituida_por).toBeNull()
    // Pela sessão a pessoa vê o horário inteiro que está descartando.
    await feito('timesheet.descartar', { ...(await daSessao(s)) })
    expect((await ler(id)).situacao).toBe('descartado')
  })

  it('o "sem registro" que passou de 10 minutos para a tarde inteira recusa a resposta antiga', async () => {
    const dia = DIAS[4]!
    await limparDia(dia)
    await sessao(dia, '08:00', '12:00')
    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, '13:00'), fim: h(dia, '17:50') })
    const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    await rodar(dia)
    const [curta] = await abertos(dia)
    expect(curta!.o).toBe('buraco 17:50-18:00')
    const lido = await periodoDoItem(curta!.id)
    await feito('timesheet.marcar', { item_id: curta!.id, marcado: true })
    await feito('timesheet.descartar', { ...(await daSessao(lancado)) })
    await rodar(dia)
    expect(await abertos(dia)).toEqual([{ id: curta!.id, o: 'buraco 13:00-18:00' }])
    // A marca valia para os 10 minutos.
    expect((await ler(curta!.id)).situacao).toBe('pendente')

    const mudou = 'O período mudou: veja a pergunta de novo.'
    const velha = { item_id: curta!.id, periodo: lido }
    await recusa('timesheet.descartar', velha, mudou)
    await recusa('timesheet.confirmar', { ...velha, partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, '17:50'), fim: h(dia, '18:00') }] }, mudou)
    await recusa('timesheet.descartar', { item_id: curta!.id }, 'Diga o período que você leu no item (início e fim): a resposta vale para o que foi lido.')
    const generica = (operacao: string, argumentos: unknown[]) =>
      app.inject({ method: 'POST', url: '/v1/operacoes', headers: { authorization: `Bearer ${pessoa}`, 'idempotency-key': `velha-${operacao}` }, payload: { comando: { tipo: 'operacao', operacao, argumentos, ids: [] } } })
    for (const [operacao, argumentos] of [
      ['itensConfirmacao.descartar', [curta!.id, { periodo: lido }]],
      ['itensConfirmacao.confirmar', [curta!.id, 'sugestao', { periodo: lido }]],
      ['itensConfirmacao.descartar', [curta!.id]],
    ] as const) {
      const g = await generica(operacao, [...argumentos])
      expect(g.statusCode, g.body).toBe(422)
    }
    expect((await ler(curta!.id)).situacao).toBe('pendente')
    await feito('timesheet.descartar', await doItem(curta!.id))
  })

  it('no lote, o item que mudou desde a leitura fica de fora, com o porquê', async () => {
    const dia = DIAS[5]!
    await limparDia(dia)
    const q = await item(dia, '12:10', '12:40', { tipo: 'conflito', situacao: 'marcado' })
    await banco()`update item_confirmacao set sugestao = ${banco().json({ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', minutos: 30 })} where id = ${q}`
    const lote = await doLote([q])
    await banco()`update item_confirmacao set fim = ${h(dia, '12:50')} where id = ${q}`
    const r = await feito('timesheet.confirmar_lote', lote)
    expect(r.dados).toMatchObject({ confirmados: [], recusados: [{ item_id: q, codigo: 'm1' }], motivos: { m1: 'O período mudou: veja a pergunta de novo.' } })
    expect((await ler(q)).situacao).toBe('marcado')
  })

  it('a sessão de um "não era esta" que passou do período perguntado se responde nela', async () => {
    const dia = DIAS[6]!
    await limparDia(dia)
    const s = await sessao(dia, '18:00', '18:30')
    await feito('timesheet.nao_era_esta', { sessao_id: s })
    const [{ id }] = (await banco()`select id from item_confirmacao where sessao_ref_id = ${s}`) as unknown as [{ id: string }]
    await banco()`update sessao_trabalho set fim = ${h(dia, '19:00')} where id = ${s}`
    await recusa('timesheet.descartar', await doItem(id), PASSOU)
    await feito('timesheet.descartar', { ...(await daSessao(s)) })
    expect((await ler(id)).situacao).toBe('descartado')
  })

  it('o recalculado sem pergunta nova diz que saiu da lista', async () => {
    const dia = DIAS[7]!
    await limparDia(dia)
    const q = await item(dia, '18:00', '18:30', { situacao: 'expirado' })
    await banco()`update item_confirmacao set resultado = 'recalculado' where id = ${q}`
    await recusa('timesheet.descartar', await doItem(q), 'O período foi recalculado: esta pergunta saiu da lista.')
  })
})

describe('a pergunta sobre um lançamento que mudou de horário', () => {
  it('sai da lista, o horário antigo volta como "sem registro" (mesmo no teto) e se pode dizer "não era esta" de novo', async () => {
    const dia = DIAS[8]!
    await limparDia(dia)
    await feito('timesheet.configurar', { itens_dia: 1 }, adm)
    await sessao(dia, '08:00', '12:00')
    await sessao(dia, '13:00', '14:00')
    await sessao(dia, '14:30', '18:00')
    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, '14:00'), fim: h(dia, '14:30') })
    const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    await feito('timesheet.nao_era_esta', { sessao_id: lancado })
    const [velho] = await abertos(dia)
    expect(velho!.o).toBe('nao_era_esta 14:00-14:30')

    await feito('timesheet.lancamento.editar', { sessao_id: lancado, inicio: h(dia, '12:00'), fim: h(dia, '12:30') })
    // Entre a edição e a derivação, a resposta não alcança o horário novo.
    await recusa('timesheet.confirmar', { ...(await doItem(velho!.id)), partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, '14:00'), fim: h(dia, '14:30') }] }, PASSOU)
    await rodar(dia)
    expect(await faixas(dia)).toEqual(['buraco 14:00-14:30'])
    expect(await ler(velho!.id)).toMatchObject({ situacao: 'expirado', resultado: 'recalculado' })

    await feito('timesheet.nao_era_esta', { sessao_id: lancado })
    expect((await faixas(dia)).filter((f) => f.startsWith('nao_era_esta'))).toEqual(['nao_era_esta 12:00-12:30'])
    await feito('timesheet.configurar', { itens_dia: 8 }, adm)
  })
})

/** A sessão capturada que segue contando: o fim anda a cada pulso. */
const aoVivo = async (dia: string, de: string, ate: string) => {
  const id = await sessao(dia, de, ate)
  await banco()`update sessao_trabalho set ao_vivo = true where id = ${id}`
  return id
}
const andar = (id: string, dia: string, ate: string) => banco()`update sessao_trabalho set fim = ${h(dia, ate)} where id = ${id}`
const viva = async (id: string) => (await banco()`select substituida_por from sessao_trabalho where id = ${id}`)[0]!.substituida_por
let chave = 0
const direta = (operacao: string, argumentos: unknown[]) =>
  app.inject({ method: 'POST', url: '/v1/operacoes', headers: { authorization: `Bearer ${pessoa}`, 'idempotency-key': `sessao-${++chave}` }, payload: { comando: { tipo: 'operacao', operacao, argumentos, ids: [] } } })

const MUDOU_A_SESSAO = 'O horário da sessão mudou: veja a sessão de novo.'
const DIGA = 'Diga a sessão como você a leu (início, fim, cliente e atividade): a resposta vale para o que foi lido.'
const MUDOU_O_DONO = 'O cliente ou a atividade da sessão mudou: veja a sessão de novo.'
const SAIU = 'O período foi recalculado: esta pergunta saiu da lista.'
/** Um lançamento de c5 e o "não era esta" aberto sobre ele, com c3 sugerido. */
const lancadoPerguntado = async (dia: string, de: string, ate: string) => {
  const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, de), fim: h(dia, ate) })
  const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
  await feito('timesheet.nao_era_esta', { sessao_id: lancado, sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010' } })
  const [{ id }] = (await banco()`select id from item_confirmacao where sessao_ref_id = ${lancado} and situacao in ('pendente','marcado') order by expira_em desc, id desc limit 1`) as unknown as [{ id: string }]
  return { lancado, item: id }
}
const donoDe = async (id: string) => (await banco()`select cliente_id, atividade_id, substituida_por from sessao_trabalho where id = ${id}`)[0]!
const parteDe = (dia: string, de: string, ate: string) => ({ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, de), fim: h(dia, ate) })

describe('quem responde pela própria sessão diz o que leu', () => {
  it('a sessão que foi de 10:00 a 11:30 não sai, não se confirma nem se contesta pela leitura antiga', async () => {
    const dia = DIAS[0]!
    await limparDia(dia)
    const s = await aoVivo(dia, '09:00', '10:00')
    const lida = await daSessao(s)
    await andar(s, dia, '11:30')

    await recusa('timesheet.descartar', lida, MUDOU_A_SESSAO)
    await recusa('timesheet.confirmar', lida, MUDOU_A_SESSAO)
    await recusa('timesheet.confirmar', { ...lida, partes: [parteDe(dia, '09:00', '10:00')] }, MUDOU_A_SESSAO)
    await recusa('timesheet.contestar', { ...lida, motivo: 'tempo', correcao: 'menos' }, MUDOU_A_SESSAO)
    await recusa('timesheet.descartar', { sessao_id: s }, DIGA)
    await recusa('timesheet.confirmar', { sessao_id: s }, DIGA)
    await recusa('timesheet.contestar', { sessao_id: s, motivo: 'tempo', correcao: 'menos' }, DIGA)
    // O caminho direto ao repositório segue a mesma regra.
    const periodo = lida.periodo
    for (const [operacao, argumentos] of [
      ['sessoes.descartar', [s, { periodo }]],
      ['sessoes.confirmar', [s, { periodo }]],
      ['sessoes.corrigir', [s, [parteDe(dia, '09:00', '10:00')], { periodo }]],
      ['sessoes.contestar', [s, { motivo: 'tempo', correcao: 'menos' }, { periodo }]],
      ['sessoes.descartar', [s]],
    ] as const) {
      const g = await direta(operacao, [...argumentos])
      expect(g.statusCode, `${operacao} ${g.body}`).toBe(422)
    }
    expect(await viva(s)).toBeNull()
    await feito('timesheet.descartar', await daSessao(s))
    expect(await viva(s)).toBe('descartada')
  })

  it('a que conta anda até 5 minutos no fim sem perder a resposta (4 e 5 entram, 6 não); no início, nada', async () => {
    const dia = DIAS[1]!
    await limparDia(dia)
    for (const [de, ate, andou, entra] of [['09:00', '09:30', '09:34', true], ['09:40', '10:10', '10:15', true], ['10:20', '10:40', '10:46', false]] as const) {
      const sessaoViva = await aoVivo(dia, de, ate)
      const lida = await daSessao(sessaoViva)
      await andar(sessaoViva, dia, andou)
      if (entra) await feito('timesheet.descartar', lida)
      else await recusa('timesheet.descartar', lida, MUDOU_A_SESSAO)
    }

    // Um sinal atrasado puxa o início um minuto para trás: a pessoa precisa ver.
    const atrasada = await aoVivo(dia, '11:00', '11:30')
    const antesDoSinal = await daSessao(atrasada)
    await banco()`update sessao_trabalho set inicio = ${h(dia, '10:59')} where id = ${atrasada}`
    await recusa('timesheet.descartar', antesDoSinal, MUDOU_A_SESSAO)
    await recusa('timesheet.confirmar', antesDoSinal, MUDOU_A_SESSAO)
    await feito('timesheet.descartar', await daSessao(atrasada))

    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, '13:00'), fim: h(dia, '14:00') })
    const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    const antes = await daSessao(lancado)
    await feito('timesheet.lancamento.editar', { sessao_id: lancado, fim: h(dia, '14:01') })
    await recusa('timesheet.descartar', antes, MUDOU_A_SESSAO)
  })

  it('o "não era esta" de sessão que segue contando aceita a resposta com até 5 minutos a mais', async () => {
    const dia = DIAS[2]!
    await limparDia(dia)
    const s = await aoVivo(dia, '09:00', '09:30')
    await feito('timesheet.nao_era_esta', { sessao_id: s })
    const [{ id }] = (await banco()`select id from item_confirmacao where sessao_ref_id = ${s}`) as unknown as [{ id: string }]
    const lido = await periodoDoItem(id)
    await andar(s, dia, '09:36')
    await recusa('timesheet.descartar', { item_id: id, periodo: lido }, PASSOU)
    await andar(s, dia, '09:34')
    await feito('timesheet.descartar', { item_id: id, periodo: lido })
    expect(await viva(s)).toBe('descartada')
  })

  it('a tela velha não desfaz a edição de um lançamento que encurtou, mesmo antes de o relógio passar', async () => {
    const dia = DIAS[3]!
    await limparDia(dia)
    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, '14:00'), fim: h(dia, '15:00') })
    const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    await feito('timesheet.nao_era_esta', { sessao_id: lancado })
    const [{ id }] = (await banco()`select id from item_confirmacao where sessao_ref_id = ${lancado}`) as unknown as [{ id: string }]
    const velho = await doItem(id)
    await feito('timesheet.lancamento.editar', { sessao_id: lancado, fim: h(dia, '14:30') })
    await recusa('timesheet.confirmar', { ...velho, partes: [parteDe(dia, '14:00', '15:00')] }, PASSOU)
    await recusa('timesheet.descartar', velho, PASSOU)
    expect((await banco()`select count(*)::int as n from sessao_trabalho where usuario_dono_id = 'u9' and inicio >= ${h(dia, '00:00')} and inicio <= ${h(dia, '23:59')} and substituida_por is null`)[0]!.n).toBe(1)
  })

  it('o item de conflito sobre sessão que cresceu não leva o que a pessoa não viu', async () => {
    const dia = DIAS[4]!
    await limparDia(dia)
    const s = await aoVivo(dia, '15:00', '15:30')
    const q = await item(dia, '15:00', '15:30', { tipo: 'conflito', ref: s })
    await andar(s, dia, '18:00')
    await recusa('timesheet.descartar', await doItem(q), PASSOU)
    expect(await viva(s)).toBeNull()
  })

  it('sobre cronômetro rodando não se abre "não era esta": parado, abre', async () => {
    const dia = DIAS[5]!
    await limparDia(dia)
    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', cronometro: true })
    const crono = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    const rodando = 'O cronômetro ainda conta: só se pergunta sobre ele depois que parar.'
    await recusa('timesheet.nao_era_esta', { sessao_id: crono }, rodando)
    expect((await banco()`select count(*)::int as n from item_confirmacao where sessao_ref_id = ${crono}`)[0]!.n).toBe(0)
    await banco()`update sessao_trabalho set inicio = inicio - interval '30 minutes', fim = fim - interval '30 minutes' where id = ${crono}`
    await feito('timesheet.cronometro.parar', { sessao_id: crono })
    const [{ id }] = (await banco()`select id from sessao_trabalho where usuario_dono_id = 'u9' and origem = 'manual' and substituida_por is null and inicio > now() - interval '40 days' order by criado_em desc limit 1`) as unknown as [{ id: string }]
    await feito('timesheet.nao_era_esta', { sessao_id: id })
    await feito('timesheet.descartar', await daSessao(id))
  })

  it('no lote direto, o primeiro recusado não segura os outros; todos recusados, a recusa aparece', async () => {
    const dia = DIAS[6]!
    await limparDia(dia)
    const sugestao = banco().json({ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', minutos: 30 })
    const a = await item(dia, '12:10', '12:40', { situacao: 'marcado' })
    const b = await item(dia, '12:50', '13:00', { situacao: 'marcado' })
    await banco()`update item_confirmacao set sugestao = ${sugestao} where id in ${banco()([a, b])}`
    const { periodos } = await doLote([a, b])
    await banco()`update item_confirmacao set fim = ${h(dia, '12:45')} where id = ${a}`

    const todos = await direta('itensConfirmacao.confirmarLote', [[a], { periodos }])
    expect(todos.statusCode, todos.body).toBe(422)
    expect(todos.json().mensagem).toBe('O período mudou: veja a pergunta de novo.')
    const g = await direta('itensConfirmacao.confirmarLote', [[a, b], { periodos }])
    expect(g.statusCode, g.body).toBe(200)
    expect((await ler(a)).situacao).toBe('marcado')
    expect((await ler(b)).situacao).toBe('confirmado')
  })

  it('a edição que só troca o cliente, a atividade ou a tarefa aposenta a pergunta: resposta antiga não desfaz a troca', async () => {
    const dia = DIAS[7]!
    await limparDia(dia)
    const trocas = [
      { cliente_id: 'c1' },
      { atividade_id: 'FIS-001' },
    ]
    const perguntas: string[] = []
    for (const [k, troca] of trocas.entries()) {
      const { lancado, item: q } = await lancadoPerguntado(dia, `0${8 + k}:00`, `0${8 + k}:30`)
      await feito('timesheet.marcar', { item_id: q, marcado: true })
      const velho = await doItem(q)
      const velhoLote = await doLote([q])
      await feito('timesheet.lancamento.editar', { sessao_id: lancado, ...troca })
      expect(await ler(q)).toMatchObject({ situacao: 'expirado', resultado: 'recalculado' })
      await recusa('timesheet.confirmar', velho, SAIU)
      await recusa('timesheet.descartar', velho, SAIU)
      const lote = await feito('timesheet.confirmar_lote', velhoLote)
      expect(lote.dados.confirmados).toEqual([])
      expect(Object.values(lote.dados.motivos)).toEqual([SAIU])
      expect(await donoDe(lancado)).toMatchObject({ cliente_id: 'c5', atividade_id: 'FIS-002', substituida_por: null, ...troca })
      perguntas.push(q)
    }
    // O caminho direto ao repositório (o que o aplicativo usa na demonstração) segue a mesma regra.
    const direto = await lancadoPerguntado(dia, '10:00', '10:30')
    const g = await direta('sessoes.editarManual', [direto.lancado, { cliente_id: 'c1' }])
    expect(g.statusCode, g.body).toBe(200)
    expect(await ler(direto.item)).toMatchObject({ situacao: 'expirado', resultado: 'recalculado' })

    // O que não é cliente, atividade nem tarefa não mexe na pergunta.
    const outra = await lancadoPerguntado(dia, '11:00', '11:30')
    await feito('timesheet.lancamento.editar', { sessao_id: outra.lancado, descricao: 'com a ata', cliente_id: 'c5', fim: h(dia, '11:30') })
    // (O "não era esta" já nasce marcado.)
    expect((await ler(outra.item)).situacao).toBe('marcado')
    await feito('timesheet.confirmar', await doItem(outra.item))
    expect(await donoDe(outra.lancado)).toMatchObject({ cliente_id: 'c5' })
    // E a pessoa pode perguntar de novo sobre o lançamento que corrigiu.
    const { n: antigas } = (await banco()`select count(*)::int as n from item_confirmacao where id in ${banco()(perguntas)} and situacao = 'expirado'`)[0]!
    expect(antigas).toBe(2)
  })

  it('trocando o cliente junto com o horário, a pergunta fica com a regra do horário: recusada, e o trecho que sobrou volta', async () => {
    const dia = DIAS[8]!
    await limparDia(dia)
    const { lancado, item: q } = await lancadoPerguntado(dia, '14:00', '16:00')
    const velho = await doItem(q)
    await feito('timesheet.lancamento.editar', { sessao_id: lancado, cliente_id: 'c1', fim: h(dia, '15:00') })
    await recusa('timesheet.confirmar', velho, PASSOU)
    await rodar(dia)
    expect(await ler(q)).toMatchObject({ situacao: 'expirado', resultado: 'recalculado' })
    const sobrou = await banco()`select 1 from item_confirmacao where usuario_id = 'u9' and dia = ${dia} and situacao = 'pendente' and inicio <= ${h(dia, '15:00')} and fim >= ${h(dia, '16:00')}`
    expect(sobrou.length).toBe(1)
    expect(await donoDe(lancado)).toMatchObject({ cliente_id: 'c1' })
  })

  it('o que se responde pela sessão leva o cliente e a atividade lidos: trocados, a resposta antiga é recusada', async () => {
    const dia = DIAS[0]!
    await limparDia(dia)
    const r = await feito('timesheet.lancar', { cliente_id: 'c5', atividade_id: 'FIS-002', inicio: h(dia, '14:00'), fim: h(dia, '15:00') })
    const lancado = r.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual').id as string
    const gaveta = await daSessao(lancado)
    await feito('timesheet.lancamento.editar', { sessao_id: lancado, cliente_id: 'c1' })
    // A gaveta aberta antes da troca não a desfaz.
    await recusa('timesheet.confirmar', { ...gaveta, partes: [parteDe(dia, '14:00', '15:00')] }, MUDOU_O_DONO)
    await recusa('timesheet.descartar', gaveta, MUDOU_O_DONO)
    await recusa('timesheet.contestar', { ...gaveta, motivo: 'tempo', correcao: 'menos' }, MUDOU_O_DONO)
    const agora = await daSessao(lancado)
    await feito('timesheet.lancamento.editar', { sessao_id: lancado, atividade_id: 'FIS-001' })
    await recusa('timesheet.descartar', agora, MUDOU_O_DONO)
    // Sem o cliente e a atividade, não se sabe o que foi lido.
    const { inicio, fim } = (await daSessao(lancado)).periodo
    await recusa('timesheet.descartar', { sessao_id: lancado, periodo: { inicio, fim } }, DIGA)
    expect(await donoDe(lancado)).toMatchObject({ cliente_id: 'c1', atividade_id: 'FIS-001', substituida_por: null })
    await feito('timesheet.descartar', await daSessao(lancado))
  })
})
