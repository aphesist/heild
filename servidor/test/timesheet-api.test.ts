import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * As ferramentas do Timesheet (BE-E7A): permissão por papel e setor, contestação, lançamento
 * manual e cronômetro, o custo-hora que não vaza, os dois escritórios que não se veem, o
 * fechamento, a extensão e os relatórios.
 */

const ESC = 'esc-andrade'
const app = api()
let adm: string // u1, Administrador
let gestorContabil: string // u2
let rafael: string // u7, fiscal
let ana: string // u3, dp
let helena: string // h-u1, outro escritório

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  gestorContabil = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
  helena = await entrar(app, { escritorio_id: 'esc-horizonte', usuario_id: 'h-u1' })
})
afterAll(() => app.close())

const h = (dia: string, hora: string) => `2026-12-${dia}T${hora}:00-03:00`
const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)
const lancar = async (token: string, entrada: Record<string, unknown>) => {
  const r = await ferramenta(app, token, 'timesheet.lancar', entrada)
  ok(r)
  return r.corpo.linhas.sessao_trabalho.find((s: { origem: string }) => s.origem === 'manual') as Record<string, any>
}
const linha = async (id: string) => (await banco()`select * from sessao_trabalho where id = ${id}`)[0]

describe('lançamento manual e cronômetro', () => {
  it('lança, edita guardando a versão, repete em outro dia e não mexe no lançamento de outra pessoa', async () => {
    const s = await lancar(rafael, { cliente_id: 'c3', atividade_id: 'FIS-010', inicio: h('01', '09:00'), fim: h('01', '10:00'), descricao: 'Apuração fora do sistema', faturavel: true })
    expect(s).toMatchObject({ usuario_dono_id: 'u7', confianca: 'confirmada', pacote: 'contabil', faturavel: true })

    const editada = await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: s.id, fim: h('01', '10:30') })
    ok(editada)
    const depois = await linha(s.id)
    expect(new Date(depois.fim as string).toISOString()).toBe(new Date(h('01', '10:30')).toISOString())
    expect(depois.versoes).toHaveLength(1)
    expect((depois.versoes as any[])[0]).toMatchObject({ por: 'u7' })

    const dup = await ferramenta(app, rafael, 'timesheet.lancamento.duplicar', { sessao_id: s.id, dia: '2026-12-02' })
    ok(dup)
    const nova = dup.corpo.linhas.sessao_trabalho[0]
    expect(nova).toMatchObject({ lancamento_de: s.id, inicio: new Date(h('02', '09:00')).toISOString() })

    const alheio = await ferramenta(app, ana, 'timesheet.lancamento.editar', { sessao_id: s.id, fim: h('01', '11:00') })
    expect(alheio.status).toBe(403)
  })

  it('cruzar uma sessão capturada pede a escolha; substituir tira a capturada da contagem', async () => {
    await banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id: 'ss-capturada', ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: 'Capturada', origem: 'plataforma', inicio: h('03', '09:00'), fim: h('03', '10:00'), confianca: 'automatica', pacote: 'contabil' } as never)}`
    const entrada = { cliente_id: 'c3', atividade_id: 'FIS-010', inicio: h('03', '09:30'), fim: h('03', '11:00') }
    const sem = await ferramenta(app, rafael, 'timesheet.lancar', entrada)
    expect(sem.status).toBe(422)
    expect(sem.corpo.mensagem).toContain('manter as duas ou substituir')
    const nova = await lancar(rafael, { ...entrada, sobreposicao: 'substituir' })
    expect((await linha('ss-capturada')).substituida_por).toBe(nova.id)
  })

  it('um cronômetro por vez; parar usa a hora do servidor', async () => {
    const c = await lancar(rafael, { cliente_id: 'c3', cronometro: true })
    expect(c.ao_vivo).toBe(true)
    const outro = await ferramenta(app, rafael, 'timesheet.lancar', { cliente_id: 'c5', cronometro: true })
    expect(outro.status).toBe(422)
    const parar = await ferramenta(app, rafael, 'timesheet.cronometro.parar', { sessao_id: c.id })
    ok(parar)
    const s = await linha(c.id)
    expect(s.ao_vivo).toBe(false)
    expect(Date.parse(s.fim as string) - Date.parse(s.inicio as string)).toBeGreaterThanOrEqual(60_000)
    expect((await ferramenta(app, rafael, 'timesheet.cronometro.parar', { sessao_id: c.id })).status).toBe(422)
  })

  it('a mesma chave não lança duas vezes', async () => {
    const k = chave('lanc')
    const entrada = { cliente_id: 'c3', inicio: h('04', '09:00'), fim: h('04', '09:30') }
    const a = await ferramenta(app, rafael, 'timesheet.lancar', entrada, { chave: k })
    const b = await ferramenta(app, rafael, 'timesheet.lancar', entrada, { chave: k })
    ok(a)
    expect(b.cabecalhos['idempotent-replayed']).toBe('true')
    const [{ n }] = await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and inicio = ${entrada.inicio}`
    expect(n).toBe(1)
  })
})

describe('contestação', () => {
  it('só o dono contesta; quem contestou não decide; o Gestor do setor decide', async () => {
    const s = await lancar(rafael, { cliente_id: 'c1', setor_id: 'contabil', inicio: h('07', '09:00'), fim: h('07', '10:00') })
    const corpo = { sessao_id: s.id, motivo: 'tempo', correcao: 'Foram só 30 minutos', correcao_dados: { fim: h('07', '09:30') } }
    // Regra do repositório (a mesma da tela): só o dono.
    expect((await ferramenta(app, ana, 'timesheet.contestar', corpo)).status).toBe(422)
    ok(await ferramenta(app, rafael, 'timesheet.contestar', corpo))
    expect((await linha(s.id)).confianca).toBe('contestada')
    const propria = await ferramenta(app, rafael, 'timesheet.decidir_contestacao', { sessao_id: s.id, aceita: true })
    expect(propria.corpo.mensagem).toContain('Quem contestou não decide')
    expect((await ferramenta(app, ana, 'timesheet.decidir_contestacao', { sessao_id: s.id, aceita: true })).status).toBe(403)
    ok(await ferramenta(app, gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: s.id, aceita: true }))
    const [nova] = await banco()`select fim, confianca from sessao_trabalho where id = (select substituida_por from sessao_trabalho where id = ${s.id})`
    expect(new Date(nova.fim as string).toISOString()).toBe(new Date(h('07', '09:30')).toISOString())
  })
})

describe('custo-hora é restrito', () => {
  it('só o Administrador define; o valor não vai a evento, diretório nem a outro papel', async () => {
    const entrada = { competencia: '2026-12', modo: 'direto', valor: 317.77 }
    expect((await ferramenta(app, gestorContabil, 'custo_hora.definir', entrada)).status).toBe(403)
    expect((await ferramenta(app, rafael, 'custo_hora.definir', entrada)).status).toBe(403)
    const r = await ferramenta(app, adm, 'custo_hora.definir', entrada)
    ok(r)
    const eventos = await banco()`select texto, argumentos_resumo::text as a from evento where escritorio_id = ${ESC} and ferramenta = 'custo_hora.definir' and resultado = 'ok'`
    expect(eventos.length).toBeGreaterThan(0)
    for (const e of eventos) expect(`${e.texto} ${e.a}`).not.toContain('317')

    const sinc = await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${rafael}` } })
    const tabelas = sinc.json().tabelas
    expect(tabelas.custo_hora ?? []).toEqual([])
    expect(sinc.body).not.toContain('317.77')

    // A API genérica também não deixa (o método do repositório exige o mesmo papel).
    const direto = await operacao(app, rafael, { tipo: 'operacao', operacao: 'custosHora.criar', argumentos: [{ competencia: '2026-12', modo: 'direto', gastos: [], horas_produtivas: 1, valor: 1, por_cargo: false, por_pacote: false, definido_por: 'u7', definido_por_nome: 'x' }] })
    expect(direto.status).toBe(403)
  })

  it('o Gestor lê o custo na sincronização; a restrição ao Administrador liga por configuração', async () => {
    const tabelas = async (token: string) => (await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${token}` } })).json().tabelas
    const antes = await tabelas(gestorContabil)
    expect(antes.custo_hora.length).toBeGreaterThan(0)
    expect(antes.fechamento_timesheet[0].custo_hora).toBeGreaterThan(0)
    ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: true }))
    const depois = await tabelas(gestorContabil)
    expect(depois.custo_hora).toEqual([])
    expect(depois.fechamento_timesheet.every((l: Record<string, unknown>) => l.custo_hora === undefined)).toBe(true)
    expect((await tabelas(adm)).custo_hora.length).toBeGreaterThan(0)
    ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: false }))
  })

  it('a rentabilidade é do Administrador (e de quem gere Gestão ou Financeiro); o valor, só do Administrador', async () => {
    const q = { competencia: '2026-11', limite: 5 }
    expect((await ferramenta(app, rafael, 'timesheet.relatorio.rentabilidade', q)).status).toBe(403)
    expect((await ferramenta(app, gestorContabil, 'timesheet.relatorio.rentabilidade', q)).status).toBe(403)
    const r = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', q)
    ok(r)
    expect(r.corpo.dados.custo_hora).toBeGreaterThan(0)
    expect(r.corpo.dados.linhas.length).toBe(5)
    const p2 = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', { ...q, cursor: r.corpo.dados.cursor })
    ok(p2)
    const nomes = [...r.corpo.dados.linhas, ...p2.corpo.dados.linhas].map((l: { id: string }) => l.id)
    expect(new Set(nomes).size).toBe(nomes.length)
    const setor = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', { competencia: '2026-10', agrupar: 'setor' })
    ok(setor)
    expect(setor.corpo.dados.fechada).toBe(true)
  })
})

describe('estimativa não é hora real', () => {
  it('dia sem sinal só entra em custo e rentabilidade depois que a pessoa confirma', async () => {
    await banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id: 'ss-estimada', ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c5', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: 'Estimada', origem: 'plataforma', derivacao: 'eventos', inicio: h('16', '14:00'), fim: h('16', '16:00'), confianca: 'estimada', pacote: 'contabil' } as never)}`
    const horas = async (agrupar: 'cliente' | 'setor', id: string) => {
      const r = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', { competencia: '2026-12', agrupar, limite: 100 })
      ok(r)
      return r.corpo.dados.linhas.find((l: { id: string }) => l.id === id)?.horas ?? 0
    }
    const [cliente, setor] = [await horas('cliente', 'c5'), await horas('setor', 'fiscal')]
    ok(await ferramenta(app, rafael, 'timesheet.confirmar', { sessao_id: 'ss-estimada' }))
    expect(await horas('cliente', 'c5')).toBeCloseTo(cliente + 2, 2)
    expect(await horas('setor', 'fiscal')).toBeCloseTo(setor + 2, 2)
  })
})

describe('a API genérica tem as travas do módulo', () => {
  it('ninguém escreve no tempo dos outros por /v1/operacoes nem forja por método interno', async () => {
    const s = await lancar(ana, { cliente_id: 'c1', inicio: h('04', '14:00'), fim: h('04', '14:30') })
    const patch = await operacao(app, rafael, { tipo: 'operacao', operacao: 'sessoes.atualizar', argumentos: [s.id, { rotulo: 'trocado' }] })
    expect(patch.status).toBe(403)
    // `estender` não autoriza no repositório: aqui a sessão nem está ao vivo, e mesmo ao vivo a trava recusa.
    await banco()`update sessao_trabalho set ao_vivo = true where id = ${s.id}`
    const estender = await operacao(app, rafael, { tipo: 'operacao', operacao: 'sessoes.estender', argumentos: [s.id, h('04', '20:00')] })
    expect(estender.status).toBe(403)
    const intacta = await linha(s.id)
    expect([intacta.rotulo, new Date(intacta.fim as string).toISOString()]).toEqual([s.rotulo, s.fim])
    await banco()`update sessao_trabalho set ao_vivo = false where id = ${s.id}`

    const forjar = await operacao(app, rafael, { tipo: 'operacao', operacao: 'sessoes.substituir', argumentos: [{ ...s }, [], 'confirmou', { ator: { tipo: 'sistema' } }, 'timesheet.confirmar'] })
    expect(forjar.corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    const interna = await operacao(app, rafael, { tipo: 'operacao', operacao: 'ts.fechar_mes', argumentos: [{ competencia: '2026-11' }] })
    // O nome das operações internas nem passa pelo formato aceito de fora.
    expect(interna.status).toBe(400)

    const linhas = await operacao(app, rafael, { tipo: 'linhas', gravar: [{ tabela: 'sessao_trabalho', linha: { id: s.id, rotulo: 'por linha' } }], remover: [] })
    expect(linhas.status).toBe(403)
    expect((await linha(s.id)).rotulo).toBe(s.rotulo)
  })

  it('o outro escritório não lê nem altera', async () => {
    const s = await lancar(ana, { cliente_id: 'c1', inicio: h('04', '16:00'), fim: h('04', '16:30') })
    const confirmar = await ferramenta(app, helena, 'timesheet.confirmar', { sessao_id: s.id })
    expect([403, 404, 422]).toContain(confirmar.status)
    const lista = await ferramenta(app, helena, 'timesheet.listar_sessoes', { de: h('01', '00:00') })
    ok(lista)
    expect(lista.corpo.dados.linhas.map((l: { id: string }) => l.id)).not.toContain(s.id)
    const exportado = await ferramenta(app, helena, 'timesheet.exportar', { de: '2026-12-01', ate: '2026-12-31' })
    expect(JSON.stringify(exportado.corpo)).not.toContain(s.id)
  })

  it('o Colaborador lê só o próprio tempo', async () => {
    const r = await ferramenta(app, ana, 'timesheet.listar_sessoes', { de: h('01', '00:00') })
    ok(r)
    expect(r.corpo.dados.linhas.length).toBeGreaterThan(0)
    expect(r.corpo.dados.linhas.every((l: { usuario_id: string }) => l.usuario_id === 'u3')).toBe(true)
  })
})

describe('ausência e fechamento', () => {
  it('o Gestor registra ausência só de quem está no setor que gere', async () => {
    const corpo = { tipo: 'ferias', inicio: '2027-01-04', fim: '2027-01-08' }
    expect((await ferramenta(app, rafael, 'ausencia.registrar', { usuario_id: 'u7', ...corpo })).status).toBe(403)
    expect((await ferramenta(app, gestorContabil, 'ausencia.registrar', { usuario_id: 'u3', ...corpo })).status).toBe(403)
    ok(await ferramenta(app, adm, 'ausencia.registrar', { usuario_id: 'u3', ...corpo }))
  })

  it('o mês fechado vira fotografia e não muda mais', async () => {
    const custo = await ferramenta(app, helena, 'custo_hora.definir', { competencia: '2026-11', modo: 'gastos', gastos: [{ nome: 'Folha', valor: 30000 }], horas_produtivas: 200 })
    ok(custo)
    ok(await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: '2026-11' }))
    const [f] = await banco()`select count(*)::int as n, min(custo_hora)::float as c from fechamento_timesheet where escritorio_id = 'esc-horizonte' and competencia = '2026-11'`
    expect(f.n).toBeGreaterThan(0)
    expect(f.c).toBe(150)
    expect((await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: '2026-11' })).corpo.codigo).toBe('COMPETENCIA_FECHADA')
    const depois = await ferramenta(app, helena, 'timesheet.lancar', { atividade_id: 'CTB-016', inicio: '2026-11-25T09:00:00-03:00', fim: '2026-11-25T10:00:00-03:00' })
    expect(depois.corpo.codigo).toBe('COMPETENCIA_FECHADA')
    const [s] = await banco()`select id, usuario_dono_id from sessao_trabalho where escritorio_id = 'esc-horizonte' and inicio >= '2026-11-01' and inicio < '2026-12-01' and ator_tipo = 'pessoa' and substituida_por is null limit 1`
    const reconstruir = await ferramenta(app, helena, 'timesheet.reconstruir', { de: '2026-11-01', ate: '2026-11-30' })
    ok(reconstruir)
    expect((await linha(String(s.id))).substituida_por).toBeNull()
  })
})

describe('relatórios e exportação', () => {
  it('cobertura: cada um o seu; o Administrador todos, em páginas', async () => {
    const q = { de: '2026-12-01', ate: '2026-12-18' }
    const meu = await ferramenta(app, rafael, 'timesheet.relatorio.cobertura', q)
    ok(meu)
    expect(meu.corpo.dados.linhas.map((l: { usuario_id: string }) => l.usuario_id)).toEqual(['u7'])
    expect(meu.corpo.dados.linhas[0].horas_manuais).toBeGreaterThan(0)
    const todos = await ferramenta(app, adm, 'timesheet.relatorio.cobertura', { ...q, limite: 3 })
    ok(todos)
    expect(todos.corpo.dados.linhas).toHaveLength(3)
    const mais = await ferramenta(app, adm, 'timesheet.relatorio.cobertura', { ...q, limite: 3, cursor: todos.corpo.dados.cursor })
    ok(mais)
    expect(mais.corpo.dados.linhas[0].usuario_id > todos.corpo.dados.linhas[2].usuario_id).toBe(true)
    expect((await ferramenta(app, rafael, 'timesheet.relatorio.cobertura', { ...q, usuario_id: 'u3' })).status).toBe(403)
    expect((await ferramenta(app, adm, 'timesheet.relatorio.cobertura', { de: '2026-01-01', ate: '2026-12-31' })).status).toBe(422)
    ok(await ferramenta(app, adm, 'timesheet.relatorio.integrantes', q))
  })

  it('exporta o próprio em páginas sem repetir; exportar os outros é de Gestor para cima', async () => {
    const q = { de: '2026-12-01', ate: '2026-12-31', limite: 2 }
    const p1 = await ferramenta(app, rafael, 'timesheet.exportar_proprio', q)
    ok(p1)
    const p2 = await ferramenta(app, rafael, 'timesheet.exportar_proprio', { ...q, cursor: p1.corpo.dados.cursor })
    ok(p2)
    const linhas = [...p1.corpo.dados.linhas, ...p2.corpo.dados.linhas]
    expect(new Set(linhas.map((l: { id: string }) => l.id)).size).toBe(linhas.length)
    expect(linhas.every((l: { pessoa_id: string }) => l.pessoa_id === 'u7')).toBe(true)
    expect((await ferramenta(app, rafael, 'timesheet.exportar', q)).status).toBe(403)
    const gestor = await ferramenta(app, gestorContabil, 'timesheet.exportar', { ...q, limite: 500 })
    ok(gestor)
    expect(gestor.corpo.dados.linhas.every((l: { setor_id: string }) => l.setor_id === 'contabil')).toBe(true)
  })
})
