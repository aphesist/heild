import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'
import { doLote, daSessao } from './timesheet-ajuda.ts'
import { config } from '../src/config.ts'
import { invalidarEscritorio } from '../src/auth/cache-perfil.ts'

/**
 * Segunda revisão do Timesheet: confirmar e parar o cronômetro não contam em dobro, a revisão
 * de anomalia se contesta, o evento não conta horas e a ausência só se muda por ferramenta.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string // u1
let gestorContabil: string // u2
let gestorBpo: string // u8
let rafael: string // u7, fiscal
let ana: string // u3, dp

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  gestorContabil = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
  gestorBpo = await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
})
afterAll(() => app.close())

// Novembro está aberto neste escritório, e a madrugada não tem nada de outro teste.
const h = (dia: string, hora: string) => `2026-11-${dia}T${hora}:00-03:00`
const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)
const recusa = async (token: string, nome: string, corpo: Record<string, unknown>, trecho: string) => {
  const r = await ferramenta(app, token, nome, corpo)
  expect(r.status, JSON.stringify(r.corpo)).toBe(422)
  expect(r.corpo.mensagem).toContain(trecho)
}
const sessao = (id: string, campos: Record<string, unknown>) =>
  banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: id, origem: 'plataforma', confianca: 'estimada', pacote: 'contabil', ...campos } as never)}`
const linha = async (id: string) => (await banco()`select * from sessao_trabalho where id = ${id}`)[0]
const vivas = async (dono: string, de: string, ate: string) =>
  (await banco()`select id, origem, confianca, inicio, fim, extras from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = ${dono} and substituida_por is null and inicio >= ${de} and inicio < ${ate} order by inicio`) as unknown as Record<string, any>[]
const minutos = (s: Record<string, any>) => (Date.parse(s.fim) - Date.parse(s.inicio)) / 60_000

describe('confirmar não infla o tempo', () => {
  it('trabalho de integrante não vira hora de pessoa', async () => {
    await sessao('ss-r-integrante', { ator_tipo: 'integrante', ator_id: 'ig-fiscal', inicio: h('03', '01:00'), fim: h('03', '02:00') })
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-r-integrante')) }, 'integrante')
    expect((await linha('ss-r-integrante')).substituida_por).toBeNull()
  })

  it('sessão longa confirmada em lote grava os minutos sugeridos, não o intervalo inteiro', async () => {
    await sessao('ss-r-longa', { inicio: h('04', '00:30'), fim: h('04', '05:30') })
    await banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em, sugestao, sessao_ref_id)
      values (${ESC}, 'ic-r-longa', 'u7', 'fiscal', '2026-11-04', ${h('04', '00:30')}, ${h('04', '05:30')}, 'sessao_longa', 'longa', 'teste', 'pendente', now() + interval '7 days', ${banco().json({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'longa', minutos: 15 })}, 'ss-r-longa')`
    ok(await ferramenta(app, rafael, 'timesheet.confirmar_lote', await doLote(['ic-r-longa'])))
    const s = await vivas('u7', h('04', '00:00'), h('04', '06:00'))
    expect(s.map((x) => [x.confianca, minutos(x)])).toEqual([['confirmada', 15]])
  })

  it('sobre captura que já conta, pede a escolha', async () => {
    await sessao('ss-r-medida', { confianca: 'automatica', inicio: h('05', '01:00'), fim: h('05', '02:00') })
    await sessao('ss-r-est', { inicio: h('05', '03:00'), fim: h('05', '04:00') })
    const partes = [{ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'esticada', inicio: h('05', '01:30'), fim: h('05', '04:00') }]
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-r-est')), partes }, 'manter as duas ou substituir')
    ok(await ferramenta(app, rafael, 'timesheet.confirmar', { ...(await daSessao('ss-r-est')), partes, sobreposicao: 'substituir' }))
    expect((await vivas('u7', h('05', '00:00'), h('05', '06:00'))).map((x) => minutos(x))).toEqual([150])
  })

  it('parar o cronômetro confere o que aconteceu enquanto ele corria', async () => {
    const c = await ferramenta(app, ana, 'timesheet.lancar', { cliente_id: 'c1', cronometro: true })
    ok(c)
    const id = c.corpo.linhas.sessao_trabalho[0].id as string
    const ha = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    await banco()`update sessao_trabalho set inicio = ${ha(120)}, fim = ${ha(120)} where escritorio_id = ${ESC} and id = ${id}`
    await sessao('ss-r-durante', { usuario_dono_id: 'u3', ator_id: 'u3', setor_id: 'dp', cliente_id: 'c1', confianca: 'confirmada', origem: 'confirmacao', inicio: ha(60), fim: ha(30) })
    try {
      await recusa(ana, 'timesheet.cronometro.parar', { sessao_id: id }, 'substitua ou ajuste')
      await recusa(ana, 'timesheet.cronometro.parar', { sessao_id: id, sobreposicao: 'manter' }, 'substitua ou ajuste')
      expect((await linha(id)).ao_vivo).toBe(true)
      ok(await ferramenta(app, ana, 'timesheet.cronometro.parar', { sessao_id: id, sobreposicao: 'substituir' }))
      expect((await linha('ss-r-durante')).substituida_por).toBe(id)
    } finally {
      await banco()`update sessao_trabalho set ao_vivo = false where escritorio_id = ${ESC} and id = ${id}`
    }
  })

  it('dois lançamentos do mesmo horário ao mesmo tempo: só um entra', async () => {
    const entrada = { cliente_id: 'c3', inicio: h('06', '01:00'), fim: h('06', '02:00') }
    const r = await Promise.all([ferramenta(app, rafael, 'timesheet.lancar', entrada), ferramenta(app, rafael, 'timesheet.lancar', entrada)])
    expect(r.map((x) => x.status).sort()).toEqual([200, 422])
    expect(await vivas('u7', h('06', '00:00'), h('06', '06:00'))).toHaveLength(1)
  })

  it('depois de uma contestação recusada, a sessão só muda pelo Gestor', async () => {
    await sessao('ss-r-recusada', { setor_id: 'contabil', cliente_id: 'c1', confianca: 'automatica', inicio: h('09', '01:00'), fim: h('09', '02:00') })
    ok(await ferramenta(app, rafael, 'timesheet.contestar', { ...(await daSessao('ss-r-recusada')), motivo: 'tempo', correcao: 'menos' }))
    ok(await ferramenta(app, gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-r-recusada', aceita: false, motivo_recusa: 'os sinais cobrem a hora' }))
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-r-recusada')) }, 'só o Gestor')
    await recusa(rafael, 'timesheet.descartar', { ...(await daSessao('ss-r-recusada')) }, 'só o Gestor')
    // Também não se troca por baixo: lançar, confirmar outra ou parar o cronômetro por cima, substituindo.
    const porCima = { cliente_id: 'c3', inicio: h('09', '01:00'), fim: h('09', '02:00') }
    for (const sobreposicao of ['manter', 'substituir']) await recusa(rafael, 'timesheet.lancar', { ...porCima, sobreposicao }, 'só o Gestor')
    await sessao('ss-r-vizinha', { inicio: h('09', '02:00'), fim: h('09', '03:00') })
    const partes = [{ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'por cima', inicio: h('09', '01:30'), fim: h('09', '03:00') }]
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-r-vizinha')), partes, sobreposicao: 'substituir' }, 'só o Gestor')
    expect(await linha('ss-r-recusada')).toMatchObject({ substituida_por: null, confianca: 'automatica' })

    // O Gestor muda: volta à decisão e aceita com o ajuste. Recusar de novo não faz nada.
    await recusa(gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-r-recusada', aceita: false, motivo_recusa: 'x' }, 'já foi recusada')
    ok(await ferramenta(app, gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-r-recusada', aceita: true, ajuste: { fim: h('09', '01:45') } }))
    expect((await vivas('u7', h('09', '01:00'), h('09', '02:00'))).map((s) => [s.confianca, minutos(s)])).toEqual([['confirmada', 45]])
  })

  it('lançamento recusado não se edita nem se estica', async () => {
    const r = await ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c1', atividade_id: 'CTB-015', setor_id: 'contabil', inicio: h('13', '01:00'), fim: h('13', '02:00') })
    ok(r)
    const id = r.corpo.linhas.sessao_trabalho[0].id as string
    ok(await ferramenta(app, rafael, 'timesheet.contestar', { ...(await daSessao(id)), motivo: 'tempo', correcao: 'foi menos' }))
    await recusa(rafael, 'timesheet.lancamento.editar', { sessao_id: id, fim: h('13', '04:00') }, 'aguarda o Gestor')
    ok(await ferramenta(app, gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: id, aceita: false, motivo_recusa: 'não' }))
    await recusa(rafael, 'timesheet.lancamento.editar', { sessao_id: id, fim: h('13', '04:00') }, 'só o Gestor')
    expect(new Date((await linha(id)).fim as string).toISOString()).toBe(new Date(h('13', '02:00')).toISOString())
  })
})

describe('a revisão de anomalia de outra pessoa', () => {
  it('não é a própria; descartar exige motivo, avisa, e a pessoa contesta', async () => {
    const anomalia = banco().json({ tipo: 'sessao_longa', texto: 'longa' })
    await sessao('ss-r-anomala', { setor_id: 'contabil', cliente_id: 'c1', confianca: 'automatica', anomalia, inicio: h('10', '01:00'), fim: h('10', '02:00') })
    await sessao('ss-r-do-gestor', { usuario_dono_id: 'u2', ator_id: 'u2', setor_id: 'contabil', cliente_id: 'c1', confianca: 'automatica', anomalia, inicio: h('10', '01:00'), fim: h('10', '02:00') })
    await recusa(gestorContabil, 'timesheet.revisar_anomalia', { sessao_id: 'ss-r-do-gestor', revisao: 'mantida' }, 'própria anomalia')
    await recusa(gestorContabil, 'timesheet.revisar_anomalia', { sessao_id: 'ss-r-anomala', revisao: 'descartada' }, 'motivo')
    ok(await ferramenta(app, gestorContabil, 'timesheet.revisar_anomalia', { ...(await daSessao('ss-r-anomala')), revisao: 'descartada', motivo: 'ficou aberta no almoço' }))
    const avisos = await banco()`select corpo from notificacao where escritorio_id = ${ESC} and 'u7' = any(destinatario_ids) and titulo like 'Uma sessão sua%'`
    expect(avisos.map((a) => a.corpo)).toEqual([expect.stringContaining('ficou aberta no almoço')])

    ok(await ferramenta(app, rafael, 'timesheet.contestar', { ...(await daSessao('ss-r-anomala')), motivo: 'tempo', correcao: 'Trabalhei a hora toda' }))
    expect((await linha('ss-r-anomala')).substituida_por).toBe('descartada')
    await recusa(gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-r-anomala', aceita: true }, 'Quem descartou')
    ok(await ferramenta(app, adm, 'timesheet.decidir_contestacao', { sessao_id: 'ss-r-anomala', aceita: true }))
    expect(await linha('ss-r-anomala')).toMatchObject({ substituida_por: null, confianca: 'automatica' })
  })
})

describe('o que o colega vê e o que se escreve por fora', () => {
  it('o evento do tempo não conta hora nem motivo, e o colega não o lê', async () => {
    const eventos = await banco()`select texto, argumentos_resumo from evento where escritorio_id = ${ESC} and resultado = 'ok' and (ferramenta like 'timesheet.confirmar%' or ferramenta like 'timesheet.contestar' or ferramenta like 'timesheet.decidir%' or ferramenta like 'timesheet.lanca%' or ferramenta like 'timesheet.revisar%' or ferramenta like 'timesheet.cronometro%')`
    expect(eventos.length).toBeGreaterThan(5)
    for (const e of eventos) {
      expect(e.texto).not.toMatch(/\d\d:\d\d|FIS-|almoço|os sinais/)
      expect(e.argumentos_resumo).toBeNull()
    }
    // O evento só sobe por consulta: o Administrador o lê, o colega não.
    const q = { ferramenta: 'timesheet.contestar', so_linha_do_tempo: false, visao: 'tela' }
    const doAdm = await ferramenta(app, adm, 'evento.listar', q)
    ok(doAdm)
    expect(doAdm.corpo.dados.linhas.length).toBeGreaterThan(0)
    const doColega = await ferramenta(app, ana, 'evento.listar', q)
    ok(doColega)
    // Só o que ela mesma tentou (outro arquivo deixa uma recusa dela).
    expect((doColega.corpo.dados.linhas as { ator_id: string }[]).filter((e) => e.ator_id !== 'u3')).toEqual([])
    expect((doAdm.corpo.dados.linhas as { ator_id: string }[]).some((e) => e.ator_id === 'u7')).toBe(true)
  })

  it('a ausência se cancela por ferramenta, só por quem gere o setor da pessoa', async () => {
    const r = await ferramenta(app, adm, 'ausencia.registrar', { usuario_id: 'u7', tipo: 'atestado', inicio: '2027-03-01', fim: '2027-03-02', observacao: 'sigiloso' })
    ok(r)
    const id = r.corpo.linhas.ausencia[0].id as string
    const [evento] = await banco()`select texto, argumentos_resumo from evento where escritorio_id = ${ESC} and resultado_ref = ${id}`
    expect(`${evento.texto} ${JSON.stringify(evento.argumentos_resumo)}`).not.toMatch(/atestado|sigiloso/i)

    config.demonstracao = false
    try {
      // Colaborador: a escrita genérica é recusada antes do papel (o Gestor, fora da demonstração, exige segundo fator).
      const generica = await operacao(app, rafael, { tipo: 'operacao', operacao: 'ausencias.atualizar', argumentos: [id, { observacao: 'outra' }] })
      expect([generica.status, generica.corpo.codigo]).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
    } finally {
      config.demonstracao = true
    }
    await recusa(gestorBpo, 'ausencia.cancelar', { ausencia_id: id }, 'Não encontrei')
    ok(await ferramenta(app, adm, 'ausencia.cancelar', { ausencia_id: id }))
    expect((await banco()`select arquivado_em from ausencia where id = ${id}`)[0].arquivado_em).not.toBeNull()
    // O banco é um só para os arquivos de teste: a ausência não fica para os outros.
    await banco()`delete from ausencia where id = ${id}`
  })

  it('com a carteira ligada, a exportação e a rentabilidade do Gestor não trazem cliente de fora dela', async () => {
    // Uma sessão dentro e outra fora, para as listas não passarem vazias.
    for (const [id, cliente, hora] of [['ss-r-dentro', 'c2', '01'], ['ss-r-fora', 'c1', '03']])
      await sessao(id, { usuario_dono_id: 'u2', ator_id: 'u2', setor_id: 'contabil', cliente_id: cliente, confianca: 'confirmada', origem: 'confirmacao', inicio: h('16', `${hora}:00`), fim: h('16', `${hora}:45`) })
    await banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'vs-r-gestao', 'u2', 'gestao_atendimento', 'gestao', '2025-01-01')`
    await banco()`update escritorio set carteira_ligada = true where id = ${ESC}`
    await banco()`delete from carteira_cliente where escritorio_id = ${ESC} and usuario_id = 'u2'`
    await banco()`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${ESC}, 'u2', 'c2')`
    invalidarEscritorio(ESC)
    try {
      const r = await ferramenta(app, gestorContabil, 'timesheet.exportar', { de: '2026-11-01', ate: '2026-11-30', limite: 500 })
      ok(r)
      const linhas = r.corpo.dados.linhas as { id: string; cliente_id: string | null }[]
      expect(linhas.map((l) => l.id)).toContain('ss-r-dentro')
      expect([...new Set(linhas.map((l) => l.cliente_id).filter(Boolean))]).toEqual(['c2'])
      for (const competencia of ['2026-11', '2026-10']) {
        const rent = await ferramenta(app, gestorContabil, 'timesheet.relatorio.rentabilidade', { competencia, limite: 100 })
        ok(rent)
        expect((rent.corpo.dados.linhas as { id: string }[]).map((l) => l.id)).toEqual(['c2'])
      }
    } finally {
      await banco()`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-r-gestao'`
      await banco()`update escritorio set carteira_ligada = false where id = ${ESC}`
      invalidarEscritorio(ESC)
    }
  })
})
