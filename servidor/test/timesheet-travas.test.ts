import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { configTimesheet } from '@heild/dominio'
import { travarPessoa } from '@heild/timesheet'
import { api, banco, entrar, ferramenta, operacao, type Chamada } from './ajuda.ts'
import { periodoDoItem, daSessao } from './timesheet-ajuda.ts'
import { abrirSessao } from '../src/auth/sessao.ts'
import { noEscritorio, sqlApi, type Tx } from '../src/banco/pg.ts'
import { executar } from '../src/executor/executor.ts'
import { operacoes } from '../src/executor/operacoes.ts'

/**
 * A ordem das travas do Timesheet (BE-E7A): a derivação pega a pessoa, a marca do dia e só
 * então as linhas. Quem escreve por fora das ferramentas `timesheet.*` pega na mesma ordem.
 * E a conferência (`validarApenas`) não grava.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string // u1, Administrador
let gestorContabil: string // u2
let rafael: string // u7, fiscal

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  gestorContabil = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
})
afterAll(() => app.close())

// Perto de hoje: dia antigo demais não se deriva e o gatilho não marca.
const DIA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(Date.now() - 3 * 86_400_000)
const h = (hora: string) => `${DIA}T${hora}:00-03:00`
const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)
const op = (token: string, operacaoNome: string, argumentos: unknown[]) => operacao(app, token, { tipo: 'operacao', operacao: operacaoNome, argumentos, ids: [] })

async function lancar(token: string, entrada: Record<string, unknown>) {
  const r = await ferramenta(app, token, 'timesheet.lancar', entrada)
  ok(r)
  return r.corpo.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual') as { id: string }
}

/** Espera outra transação parar numa trava e diz se é a da pessoa (consultiva) ou a de uma linha. */
async function quemEspera(): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const [w] = await banco()`
      select l.locktype from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()`
    if (w) return w.locktype === 'advisory' ? 'pessoa' : 'linha'
    await new Promise((r) => setTimeout(r, 25))
  }
  return 'ninguém'
}

/**
 * Faz o que a derivação faz (pessoa, marca do dia, linhas dela) com o pedido disparado no meio.
 * Na ordem certa, o pedido espera pela pessoa e os dois terminam; na oposta, um trava o outro.
 */
async function comADerivacaoNoMeio(usuarioId: string, linhas: (tx: Tx) => PromiseLike<unknown>, pedir: () => Promise<Chamada>) {
  await banco()`insert into derivacao_pendente (escritorio_id, usuario_id, dia) values (${ESC}, ${usuarioId}, ${DIA}) on conflict do nothing`
  let pedido!: Promise<Chamada>
  let espera = ''
  await noEscritorio(sqlApi(), { sub: usuarioId, escritorio_id: ESC }, async (tx) => {
    await travarPessoa(tx, usuarioId)
    await tx`delete from derivacao_pendente where usuario_id = ${usuarioId} and dia = ${DIA}`
    pedido = pedir()
    espera = await quemEspera()
    await linhas(tx)
  })
  return { espera, resposta: await pedido }
}

describe('a operação genérica e a gravação por linhas travam a pessoa antes das linhas', () => {
  it('toda genérica de sessão e de item tem a preparação que trava', () => {
    const genericas = [...operacoes].filter(([nome]) => /^(sessoes|itensConfirmacao)\./.test(nome))
    expect(genericas.length).toBeGreaterThan(30)
    expect(genericas.filter(([, op]) => !op.preparar).map(([nome]) => nome)).toEqual([])
  })

  it('sessoes.decidirContestacao no meio de uma derivação', async () => {
    const s = await lancar(rafael, { cliente_id: 'c1', atividade_id: 'CTB-015', setor_id: 'contabil', inicio: h('09:00'), fim: h('10:00') })
    ok(await ferramenta(app, rafael, 'timesheet.contestar', { ...(await daSessao(s.id)), motivo: 'tempo', correcao: 'Foram só 30 minutos', correcao_dados: { fim: h('09:30') } }))
    const r = await comADerivacaoNoMeio(
      'u7',
      (tx) => tx`select id from sessao_trabalho where id = ${s.id} for update`,
      () => op(gestorContabil, 'sessoes.decidirContestacao', [s.id, true, '']),
    )
    ok(r.resposta)
    expect(r.espera).toBe('pessoa')
    const [linha] = await banco()`select substituida_por from sessao_trabalho where id = ${s.id}`
    expect(linha.substituida_por).toBeTruthy()
  })

  it('itensConfirmacao.confirmar no meio de uma derivação', async () => {
    const id = 'ic-travas'
    await banco()`insert into item_confirmacao ${banco()({ escritorio_id: ESC, id, usuario_id: 'u7', setor_id: 'fiscal', dia: DIA, inicio: h('11:00'), fim: h('11:20'), tipo: 'buraco', texto: 'Intervalo sem registro', pista: 'teste', sugestao: banco().json({ cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null }), situacao: 'pendente', expira_em: new Date(Date.now() + 7 * 86_400_000).toISOString() } as never)}`
    const periodo = await periodoDoItem(id)
    const r = await comADerivacaoNoMeio(
      'u7',
      (tx) => tx`select id from item_confirmacao where id = ${id} for update`,
      () => op(rafael, 'itensConfirmacao.confirmar', [id, 'sugestao', { periodo }]),
    )
    ok(r.resposta)
    expect(r.espera).toBe('pessoa')
    const [item] = await banco()`select situacao from item_confirmacao where id = ${id}`
    expect(item.situacao).toBe('confirmado')
  })

  it('gravação por linhas em sessao_trabalho no meio de uma derivação', async () => {
    const s = await lancar(rafael, { cliente_id: 'c3', atividade_id: 'FIS-010', inicio: h('14:00'), fim: h('15:00') })
    const r = await comADerivacaoNoMeio(
      'u7',
      (tx) => tx`select id from sessao_trabalho where id = ${s.id} for update`,
      () => operacao(app, rafael, { tipo: 'linhas', gravar: [{ tabela: 'sessao_trabalho', linha: { id: s.id, fim: h('15:30') } }], remover: [] }),
    )
    ok(r.resposta)
    expect(r.espera).toBe('pessoa')
    const [linha] = await banco()`select fim from sessao_trabalho where id = ${s.id}`
    expect(new Date(linha.fim as string).toISOString()).toBe(new Date(h('15:30')).toISOString())
  })

  it('sessoes.reconstruir mexe no período de todos: espera por quem está sendo derivado, citado ou não', async () => {
    const r = await comADerivacaoNoMeio(
      'u3',
      (tx) => tx`select id from sessao_trabalho where usuario_dono_id = 'u3' and inicio >= ${h('00:00')} for update`,
      () => op(adm, 'sessoes.reconstruir', [DIA, DIA, configTimesheet(), DIA]),
    )
    ok(r.resposta)
    expect(r.espera).toBe('pessoa')
  })
})

describe('a conferência não grava', () => {
  it('vincular_dispositivo com validarApenas deixa o código, os navegadores e o vínculo como estavam', async () => {
    ok(await ferramenta(app, rafael, 'extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }))
    const retrato = async () => ({
      codigos: await banco()`select codigo_hash, usado_em from extensao_codigo where escritorio_id = ${ESC} and usuario_id = 'u7' order by codigo_hash`,
      dispositivos: await banco()`select id, revogado_em from extensao_dispositivo where escritorio_id = ${ESC} and usuario_id = 'u7' order by id`,
      vinculos: await banco()`select * from vinculo_extensao where escritorio_id = ${ESC} and usuario_id = 'u7' order by id`,
    })
    const antes = await retrato()
    const sessao = await abrirSessao(sqlApi(), { sub: 'u7', escritorio_id: ESC, tipo: 'equipe', sid: 'vinculo', aal: 'aal2' })
    const conferir = (codigoHash: string) =>
      executar(sqlApi(), {
        sessao,
        comando: { tipo: 'operacao', operacao: 'ts.vincular_dispositivo', argumentos: [{ codigo_hash: codigoHash, dispositivo_id: 'dsp-conferencia', refresh_hash: 'x'.repeat(64), versao_extensao: '1.0.0' }], ids: [] },
        chave: null,
        validarApenas: true,
        rotulo: 'extensao.vincular',
        confiavel: true,
        entradaOriginal: {},
      })
    const r = await conferir(String(antes.codigos.at(-1)!.codigo_hash))
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo).toMatchObject({ resultado: 'validado' })
    expect(await retrato()).toEqual(antes)
    // A conferência continua recusando código que não vale.
    const ruim = await conferir('y'.repeat(64))
    expect(ruim.corpo, JSON.stringify(ruim.corpo)).toMatchObject({ erros: [{ mensagem: expect.stringContaining('Código de vínculo inválido') }] })
    expect(await retrato()).toEqual(antes)
  })
})
