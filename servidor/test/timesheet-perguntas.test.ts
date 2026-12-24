import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { minutosDeFora, textoDoResto } from '@/dados/timesheet-tempo'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { traduzir } from '../src/executor/executor.ts'
import '../src/timesheet.ts'
import { derivar, sinais } from './timesheet-ajuda.ts'

/**
 * Nenhum minuto fica sem sessão, sem resposta e sem pergunta: os roteiros da releitura do #93, um
 * por nome, e o que muda na resposta, na recusa e na migração.
 */

const ESC = 'esc-andrade'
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

    await feito('timesheet.descartar', { item_id: depois[0]!.id })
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
    await feito('timesheet.descartar', { sessao_id: curta })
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
    await feito('timesheet.descartar', { sessao_id: lancado })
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
    await recusa('timesheet.confirmar', { item_id: derivada!.id, partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'x', inicio: h(dia, '10:10'), fim: h(dia, '10:30') }] }, 'O período foi recalculado: veja a pergunta nova.')
    await recusa('timesheet.descartar', { item_id: derivada!.id }, 'O período foi recalculado: veja a pergunta nova.')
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
      await feito('timesheet.confirmar', { item_id: aberto!.id, partes: [{ cliente_id: 'c5', atividade_id: 'FIS-002', rotulo: 'Apuração', inicio: h(dia, '10:10'), fim: h(dia, ate) }] })
      expect((await ler(aberto!.id)).resultado).toBe(`FIS-002 Apuração${resto}`)
      await rodar(dia)
      expect(await faixas(dia)).toEqual([])
    }
  })

  it('"não era esta" sobre sessão já confirmada: descartar o item não apaga o tempo confirmado', async () => {
    const dia = DIAS[7]!
    const s = await sessao(dia, '09:00', '09:30')
    await feito('timesheet.confirmar', { sessao_id: s })
    const [{ substituida_por: confirmada }] = (await banco()`select substituida_por from sessao_trabalho where id = ${s}`) as unknown as [{ substituida_por: string }]
    await feito('timesheet.nao_era_esta', { sessao_id: confirmada })
    const [aberto] = await abertos(dia)
    const horas = () => banco()`select inicio, fim, confianca from sessao_trabalho where usuario_dono_id = 'u9' and substituida_por is null and inicio >= ${h(dia, '00:00')} and inicio < ${h(dia, '23:59')} order by inicio`
    const antes = await horas()
    expect(antes.map((x) => x.confianca)).toEqual(['confirmada'])
    const r = await usar('timesheet.descartar', { item_id: aberto!.id })
    expect(r.status, JSON.stringify(r.corpo)).toBe(422)
    expect(await horas()).toEqual(antes)
  })

  it('contestação recusada fecha a pergunta sobre a sessão, com o porquê, e a migração fecha as antigas', async () => {
    const dia = DIAS[8]!
    const s = await sessao(dia, '09:00', '09:30')
    const q = await item(dia, '09:00', '09:30', { ref: s })
    await feito('timesheet.contestar', { sessao_id: s, motivo: 'tempo', correcao: 'foi menos' })
    await feito('timesheet.decidir_contestacao', { sessao_id: s, aceita: false, motivo_recusa: 'o relatório mostra os 30 min' }, adm)
    const fechado = await ler(q)
    expect(fechado).toMatchObject({ situacao: 'confirmado', resultado: 'mantido pela gestão: o relatório mostra os 30 min' })
    await recusa('timesheet.descartar', { item_id: q }, 'Este item já foi confirmado: o tempo segue contando.')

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

  it('violar a restrição de uma pergunta por intervalo vira recusa que diz o que houve, não erro interno', () => {
    const e = traduzir(Object.assign(new Error('conflicting key value'), { code: '23P01', constraint_name: 'e7a_sem_registro_uma_vez' }))
    expect([e.codigo, e.message]).toEqual(['REGRA_DE_NEGOCIO', 'Este intervalo já tem uma pergunta "sem registro" aberta.'])
  })
})
