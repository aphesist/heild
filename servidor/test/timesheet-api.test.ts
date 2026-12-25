import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, entrar, ferramenta, operacao } from './ajuda.ts'
import { doItem, doLote, daSessao } from './timesheet-ajuda.ts'
import { carregarPerfil } from '../src/auth/sessao.ts'
import { config } from '../src/config.ts'
import { sincronizar } from '../src/executor/sincronizar.ts'
import { noEscritorio, sqlApi, type Tx } from '../src/banco/pg.ts'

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
    const s = await lancar(rafael, { cliente_id: 'c1', atividade_id: 'CTB-015', setor_id: 'contabil', inicio: h('07', '09:00'), fim: h('07', '10:00') })
    const corpo = { ...(await daSessao(s.id)), motivo: 'tempo', correcao: 'Foram só 30 minutos', correcao_dados: { fim: h('07', '09:30') } }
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

  it('a rentabilidade é do Administrador e de quem gere Gestão ou Financeiro', async () => {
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

describe('o custo-hora não se deduz', () => {
  it('com a restrição, o Gestor que vê a rentabilidade recebe só a faixa da margem', async () => {
    await banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'vs-teste-gestao', 'u2', 'gestao_atendimento', 'gestao', '2025-01-01')`
    try {
      const q = { competencia: '2026-10', limite: 100 }
      const aberto = await ferramenta(app, gestorContabil, 'timesheet.relatorio.rentabilidade', q)
      ok(aberto)
      expect(aberto.corpo.dados.custo_hora).toBeGreaterThan(0)
      ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: true }))
      for (const agrupar of ['cliente', 'setor']) {
        const r = await ferramenta(app, gestorContabil, 'timesheet.relatorio.rentabilidade', { ...q, agrupar })
        ok(r)
        const d = r.corpo.dados
        expect(d.custo_hora).toBeUndefined()
        expect([d.totais.custo, d.totais.margem]).toEqual([null, null])
        for (const l of d.linhas) expect([l.custo, l.margem, l.margem_pct]).toEqual([null, null, null])
        // Sem valor em reais nenhum: com as horas, honorário ou variáveis exatos fechariam a conta.
        expect(JSON.stringify(d)).not.toMatch(/"(honorario|variaveis)":/)
        expect(d.linhas.some((l: { faixa_margem: string | null }) => l.faixa_margem !== null)).toBe(true)
      }
      // Com o mês aberto, nem a faixa: mudando hora a hora, ela entregaria o custo.
      const emAberto = await ferramenta(app, gestorContabil, 'timesheet.relatorio.rentabilidade', { ...q, competencia: '2026-12' })
      ok(emAberto)
      expect(emAberto.corpo.dados.linhas.length).toBeGreaterThan(0)
      expect((emAberto.corpo.dados.linhas as { faixa_margem: string | null }[]).filter((l) => l.faixa_margem !== null)).toEqual([])
      expect(emAberto.corpo.dados.totais.deficitarios).toBe(0)
      const doAdm = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', q)
      expect(doAdm.corpo.dados.totais.custo).toBeGreaterThan(0)
    } finally {
      await banco()`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-teste-gestao'`
      ok(await ferramenta(app, adm, 'timesheet.configurar', { custo_hora_so_administrador: false }))
    }
  })
})

describe('quem recebe o Timesheet na sincronização', () => {
  const tabelas = async (token: string) => (await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${token}` } })).json().tabelas as Record<string, Record<string, any>[]>
  const DA_EQUIPE = ['sessao_trabalho', 'item_confirmacao', 'pulso_portal', 'fechamento_timesheet', 'vinculo_extensao', 'ausencia', 'custo_hora']

  it('o app do cliente não recebe tempo, custo, pausa nem ausência, nem as linhas do próprio cliente', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    const [{ n }] = await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and cliente_id = 'c1'`
    expect(n).toBeGreaterThan(0)
    const t = await tabelas(cliente)
    for (const nome of DA_EQUIPE) expect(t[nome] ?? [], nome).toEqual([])
    // Na carga incremental também: nem os ids do que ele não lê.
    const inc = await app.inject({ method: 'GET', url: '/v1/sincronizar?desde=0', headers: { authorization: `Bearer ${cliente}` } })
    expect(inc.statusCode).toBe(200)
    expect((inc.json().removidas as { tabela: string }[]).filter((x) => DA_EQUIPE.includes(x.tabela))).toEqual([])
  })

  it('o estado da extensão é só da pessoa; a ausência, dela, do Administrador e de quem gere o setor dela', async () => {
    const donos = (l: Record<string, any>[] | undefined) => [...new Set((l ?? []).map((x) => String(x.usuario_id)))].sort()
    const [meu, doGestor, doAdm, daAna] = [await tabelas(rafael), await tabelas(gestorContabil), await tabelas(adm), await tabelas(ana)]
    expect(donos(meu.vinculo_extensao)).toEqual(['u7'])
    expect(donos(doGestor.vinculo_extensao)).toEqual(['u2'])
    expect(donos(doAdm.vinculo_extensao)).toEqual(['u1'])
    const inteiras = (l: Record<string, any>[]) => l.filter((x) => x.tipo !== 'ausente')
    expect(donos(inteiras(daAna.ausencia))).toEqual(['u3'])
    expect(donos(inteiras(meu.ausencia))).toEqual([])
    // u2 gere o contábil: a ausência de quem é do pessoal não é dele.
    expect(donos(inteiras(doGestor.ausencia))).toEqual(['u2'])
    expect(donos(inteiras(doAdm.ausencia))).toEqual(['u2', 'u3'])
    // Do colega, só "ausente": quem e quando, sem motivo, observação nem substituto.
    for (const t of [daAna, meu, doGestor]) {
      expect(donos(t.ausencia)).toEqual(['u2', 'u3'])
      for (const l of t.ausencia.filter((x) => x.tipo === 'ausente'))
        expect(Object.keys(l).sort()).toEqual(['atualizado_em', 'criado_em', 'escritorio_id', 'fim', 'id', 'inicio', 'tipo', 'usuario_id', 'versao_linha'])
    }
  })

  it('fora da demonstração, só a janela recente sobe: sessão velha fica para os relatórios', async () => {
    const ontem = Date.now() - 86_400_000
    const sessao = (id: string, inicio: string, fim: string) => ({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', rotulo: id, origem: 'plataforma', inicio, fim, confianca: 'automatica', pacote: 'contabil' })
    await banco()`insert into sessao_trabalho ${banco()(sessao('ss-antiga', '2025-03-02T09:00:00-03:00', '2025-03-02T10:00:00-03:00') as never)}`
    await banco()`insert into sessao_trabalho ${banco()(sessao('ss-recente', new Date(ontem - 3_600_000).toISOString(), new Date(ontem).toISOString()) as never)}`
    // Direto na função: o token de demonstração não vale com a demonstração desligada.
    const sincronizadas = (usuario: string) =>
      noEscritorio(sqlApi(), { sub: usuario, escritorio_id: ESC }, async (tx) => {
        const perfil = await carregarPerfil(tx, usuario)
        const foto = await sincronizar(tx, { ctx: { ator: { tipo: 'pessoa', perfil: perfil! }, origem: 'tela' } } as never)
        // Classe 3 (ARQUITETURA 6.1): os pulsos de portal não vão na sincronização, nem com janela.
        expect(foto.tabelas.pulso_portal).toBeUndefined()
        return foto.tabelas.sessao_trabalho as { id: string; usuario_dono_id: string }[]
      })
    config.demonstracao = false
    try {
      const ids = (await sincronizadas('u1')).map((x) => x.id)
      expect(ids).toContain('ss-recente')
      expect(ids).not.toContain('ss-antiga')
      // O Colaborador busca só o próprio, com a mesma janela.
      const minhas = await sincronizadas('u7')
      expect(minhas.map((x) => x.id)).toContain('ss-recente')
      expect(minhas.map((x) => x.id)).not.toContain('ss-antiga')
      expect([...new Set(minhas.map((x) => x.usuario_dono_id))]).toEqual(['u7'])
    } finally {
      config.demonstracao = true
      await banco()`delete from sessao_trabalho where escritorio_id = ${ESC} and id in ('ss-recente', 'ss-antiga')`
    }
  })
})

describe('fora da demonstração, só as ferramentas tipadas escrevem o tempo', () => {
  it('nenhum campo forjado entra pela escrita genérica, nem na própria sessão', async () => {
    const s = await lancar(rafael, { cliente_id: 'c3', inicio: h('08', '09:00'), fim: h('08', '10:00') })
    await banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em)
      values (${ESC}, 'ic-teste', 'u7', 'fiscal', '2026-12-08', ${h('08', '11:00')}, ${h('08', '11:30')}, 'buraco', 'teste', 'teste', 'pendente', now() + interval '7 days')`
    const forjada = { ator_tipo: 'integrante', ator_id: 'ig-fiscal', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', rotulo: 'Forjada', origem: 'plataforma', confianca: 'automatica', derivacao: 'execucao:ex-1', custo: { centavos: 999999 }, inicio: h('08', '13:00'), fim: h('08', '18:00'), pacote: 'contabil' }
    const comandos = [
      { tipo: 'operacao', operacao: 'sessoes.criar', argumentos: [forjada] },
      { tipo: 'operacao', operacao: 'sessoes.atualizar', argumentos: [s.id, { origem: 'plataforma', confianca: 'automatica', contestacao: null }] },
      { tipo: 'operacao', operacao: 'sessoes.abrirAoVivo', argumentos: [forjada] },
      { tipo: 'operacao', operacao: 'itensConfirmacao.atualizar', argumentos: ['ic-teste', { situacao: 'confirmado' }] },
      { tipo: 'linhas', gravar: [{ tabela: 'sessao_trabalho', linha: { ...forjada, id: 'ss-forjada' } }], remover: [] },
      { tipo: 'operacao', operacao: 'ausencias.criar', argumentos: [{ usuario_id: 'u7', tipo: 'atestado', inicio: '2027-02-01', fim: '2027-02-02', registrada_por: 'u7', observacao: 'x' }] },
      { tipo: 'operacao', operacao: 'vinculosExtensao.atualizar', argumentos: ['ve-u7', { pausada_ate: null }] },
      { tipo: 'linhas', gravar: [{ tabela: 'ausencia', linha: { id: 'au-forjada', usuario_id: 'u7', tipo: 'ferias', inicio: '2027-02-01', fim: '2027-02-02', registrada_por: 'u7' } }], remover: [] },
    ]
    config.demonstracao = false
    try {
      for (const c of comandos) {
        const r = await operacao(app, rafael, c)
        expect([r.status, r.corpo.codigo], JSON.stringify(c)).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
      }
      expect((await banco()`select 1 from ausencia where id = 'au-forjada'`).length).toBe(0)
      // A ferramenta tipada continua valendo.
      ok(await ferramenta(app, rafael, 'timesheet.lancamento.editar', { sessao_id: s.id, fim: h('08', '10:15') }))
    } finally {
      config.demonstracao = true
    }
    // Na demonstração a porta fica aberta, e a ausência por linha continua caindo no papel de quem chama.
    const porLinha = await operacao(app, rafael, comandos.at(-1)!)
    expect([porLinha.status, porLinha.corpo.codigo]).toEqual([403, 'PAPEL_INSUFICIENTE'])
    const [{ n }] = await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and (rotulo = 'Forjada' or derivacao = 'execucao:ex-1')`
    expect(n).toBe(0)
    expect((await linha(s.id)).origem).toBe('manual')
  })

  it('o Gestor não descarta o tempo de outra pessoa pela ferramenta', async () => {
    const s = await lancar(rafael, { cliente_id: 'c1', atividade_id: 'CTB-015', inicio: h('08', '19:00'), fim: h('08', '19:30') })
    expect((await ferramenta(app, gestorContabil, 'timesheet.descartar', { ...(await daSessao(s.id)) })).status).toBe(403)
    expect((await linha(s.id)).substituida_por).toBeNull()
  })
})

describe('lançamento manual não conta em dobro', () => {
  it('sobre outro lançamento só se substitui, na criação e na edição; no futuro não se lança', async () => {
    const a = await lancar(ana, { cliente_id: 'c1', inicio: h('09', '09:00'), fim: h('09', '10:00') })
    const entrada = { cliente_id: 'c1', inicio: h('09', '09:00'), fim: h('09', '10:00') }
    expect((await ferramenta(app, ana, 'timesheet.lancar', entrada)).status).toBe(422)
    expect((await ferramenta(app, ana, 'timesheet.lancar', { ...entrada, sobreposicao: 'manter' })).status).toBe(422)
    const b = await lancar(ana, { cliente_id: 'c1', inicio: h('09', '10:00'), fim: h('09', '11:00') })
    const estica = { sessao_id: b.id, inicio: h('09', '09:30') }
    expect((await ferramenta(app, ana, 'timesheet.lancamento.editar', estica)).status).toBe(422)
    ok(await ferramenta(app, ana, 'timesheet.lancamento.editar', { ...estica, sobreposicao: 'substituir' }))
    expect((await linha(a.id)).substituida_por).toBe(b.id)
    const futuro = await ferramenta(app, ana, 'timesheet.lancar', { cliente_id: 'c1', inicio: new Date(Date.now() + 3600_000).toISOString(), fim: new Date(Date.now() + 7200_000).toISOString() })
    expect(futuro.status, JSON.stringify(futuro.corpo)).toBe(422)
    expect(futuro.corpo.mensagem).toContain('ainda não aconteceu')
  })
})

describe('o que já foi confirmado não conta de novo', () => {
  const sessao = (id: string, setor: string, inicio: string, fim: string) =>
    banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: setor, atividade_id: 'FIS-010', rotulo: id, origem: 'plataforma', inicio, fim, confianca: 'estimada', pacote: 'contabil' } as never)}`
  const item = (id: string, inicio: string, fim: string, sessaoRef: string | null = null, tipo = 'buraco') =>
    banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, fim, tipo, texto, pista, situacao, expira_em, sugestao, sessao_ref_id)
      values (${ESC}, ${id}, 'u7', 'fiscal', ${inicio.slice(0, 10)}, ${inicio}, ${fim}, ${tipo}, ${id}, 'teste', 'pendente', now() + interval '7 days', ${banco().json({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: id, minutos: 60 })}, ${sessaoRef})`
  const parte = (inicio: string, fim: string, mais: Record<string, unknown> = {}) => ({ cliente_id: 'c3', atividade_id: 'FIS-010', rotulo: 'Parte', inicio, fim, ...mais })
  const recusa = async (token: string, nome: string, corpo: Record<string, unknown>, trecho: string) => {
    const r = await ferramenta(app, token, nome, corpo)
    expect(r.status, JSON.stringify(r.corpo)).toBe(422)
    expect(r.corpo.mensagem).toContain(trecho)
  }
  // Só o começo da manhã, onde estes testes trabalham.
  const confirmadas = async (dia: string) =>
    (await banco()`select count(*)::int as n from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and confianca = 'confirmada' and substituida_por is null and inicio >= ${h(dia, '05:00')} and inicio < ${h(dia, '09:00')}`)[0].n

  it('sessão substituída não se confirma, corrige nem descarta de novo', async () => {
    await sessao('ss-d1', 'fiscal', h('04', '05:00'), h('04', '06:00'))
    ok(await ferramenta(app, rafael, 'timesheet.confirmar', { ...(await daSessao('ss-d1')) }))
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-d1')) }, 'já foi substituída')
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-d1')), partes: [parte(h('04', '05:00'), h('04', '06:00'))] }, 'já foi substituída')
    await recusa(rafael, 'timesheet.descartar', { ...(await daSessao('ss-d1')) }, 'já foi substituída')
    expect(await confirmadas('04')).toBe(1)
  })

  it('contestada espera o Gestor, e a decisão não vale sobre sessão já substituída nem sobre horário já confirmado', async () => {
    await sessao('ss-d2', 'contabil', h('07', '05:00'), h('07', '06:00'))
    // Só hora que conta se contesta (estimativa se confirma, corrige ou descarta).
    await banco()`update sessao_trabalho set confianca = 'automatica' where escritorio_id = ${ESC} and id = 'ss-d2'`
    ok(await ferramenta(app, rafael, 'timesheet.contestar', { ...(await daSessao('ss-d2')), motivo: 'tempo', correcao: 'Foi mais tarde', correcao_dados: { inicio: h('07', '06:00'), fim: h('07', '07:00') } }))
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-d2')) }, 'aguarda o Gestor')
    await recusa(rafael, 'timesheet.confirmar', { ...(await daSessao('ss-d2')), partes: [parte(h('07', '05:00'), h('07', '06:00'))] }, 'aguarda o Gestor')

    await lancar(rafael, { cliente_id: 'c3', inicio: h('07', '06:00'), fim: h('07', '07:00') })
    await recusa(gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-d2', aceita: true }, 'recuse')

    await banco()`update sessao_trabalho set substituida_por = 'descartada' where escritorio_id = ${ESC} and id = 'ss-d2'`
    await recusa(gestorContabil, 'timesheet.decidir_contestacao', { sessao_id: 'ss-d2', aceita: true }, 'já foi substituída')
    expect(await confirmadas('07')).toBe(1)
  })

  it('o item cuja sessão já foi resolvida, ou que repete outro, não vira hora de novo', async () => {
    await sessao('ss-d3', 'fiscal', h('10', '05:00'), h('10', '06:00'))
    await item('ic-d3', h('10', '05:00'), h('10', '06:00'), 'ss-d3')
    ok(await ferramenta(app, rafael, 'timesheet.confirmar', { ...(await daSessao('ss-d3')) }))
    await recusa(rafael, 'timesheet.confirmar', await doItem('ic-d3'), 'já foi confirmado')

    await item('ic-d4', h('10', '07:00'), h('10', '08:00'))
    // O banco não deixa duas perguntas "sem registro" no mesmo horário: a segunda é de portal.
    await item('ic-d5', h('10', '07:30'), h('10', '08:30'), null, 'portal')
    const lote = await ferramenta(app, rafael, 'timesheet.confirmar_lote', await doLote(['ic-d3', 'ic-d4', 'ic-d5']))
    ok(lote)
    expect(lote.corpo.dados.confirmados).toEqual(['ic-d4'])
    expect(lote.corpo.dados.recusados.map((x: { item_id: string }) => x.item_id)).toEqual(['ic-d3', 'ic-d5'])
    expect(await confirmadas('10')).toBe(2)
  })

  it('as partes não se sobrepõem, não vão ao futuro e não levam setor nem cliente de fora', async () => {
    await sessao('ss-d6', 'fiscal', h('11', '05:00'), h('11', '06:00'))
    await lancar(rafael, { cliente_id: 'c3', inicio: h('11', '07:00'), fim: h('11', '08:00') })
    const lida = await daSessao('ss-d6')
    const corrigir = (...partes: Record<string, unknown>[]) => ({ ...lida, partes })
    await recusa(rafael, 'timesheet.confirmar', corrigir(parte(h('11', '05:00'), h('11', '06:00')), parte(h('11', '05:30'), h('11', '06:30'))), 'se sobrepõem')
    await recusa(rafael, 'timesheet.confirmar', corrigir(parte(h('11', '07:30'), h('11', '08:30'))), 'hora confirmada')
    const amanha = Date.now() + 86_400_000
    await recusa(rafael, 'timesheet.confirmar', corrigir(parte(new Date(amanha).toISOString(), new Date(amanha + 3_600_000).toISOString())), 'ainda não aconteceu')
    await recusa(rafael, 'timesheet.confirmar', corrigir(parte(h('11', '05:00'), h('11', '06:00'), { setor_id: 'dp' })), 'um dos seus')
    await recusa(rafael, 'timesheet.confirmar', corrigir(parte(h('11', '05:00'), h('11', '06:00'), { cliente_id: 'c-de-fora' })), 'Não encontrei o cliente')
    await recusa(rafael, 'timesheet.lancar', { cliente_id: 'c3', setor_id: 'dp', inicio: h('11', '09:00'), fim: h('11', '10:00') }, 'um dos seus')

    // A marca de fora da jornada é das horas novas, pela jornada do escritório.
    const r = await ferramenta(app, rafael, 'timesheet.confirmar', corrigir(parte(h('11', '20:00'), h('11', '21:00'))))
    ok(r)
    const [nova] = await banco()`select fora_da_jornada from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' and inicio = ${h('11', '20:00')}`
    expect(nova.fora_da_jornada).toBe(true)

    // Sem setor escolhido, vale o da atividade; sem atividade, um da pessoa.
    expect((await lancar(ana, { cliente_id: 'c1', atividade_id: 'CTB-015', inicio: h('11', '11:00'), fim: h('11', '12:00') })).setor_id).toBe('contabil')
    expect((await lancar(ana, { cliente_id: 'c1', inicio: h('11', '09:00'), fim: h('11', '10:00') })).setor_id).toBe('dp')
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
    // A que aguarda confirmação aparece como estimada, e não entra na divisão por setor.
    const linhaDoCliente = async () => {
      const r = await ferramenta(app, adm, 'timesheet.relatorio.rentabilidade', { competencia: '2026-12', limite: 100 })
      return r.corpo.dados.linhas.find((l: { id: string }) => l.id === 'c5') as { horas_estimadas: number; por_setor: { horas: number }[] } | undefined
    }
    const antes = await linhaDoCliente()
    const somaPorSetor = (l: typeof antes) => (l?.por_setor ?? []).reduce((t, s) => t + s.horas, 0)
    expect(antes?.horas_estimadas).toBeGreaterThanOrEqual(2)
    ok(await ferramenta(app, rafael, 'timesheet.confirmar', { ...(await daSessao('ss-estimada')) }))
    expect(await horas('cliente', 'c5')).toBeCloseTo(cliente + 2, 2)
    expect(await horas('setor', 'fiscal')).toBeCloseTo(setor + 2, 2)
    expect(somaPorSetor(await linhaDoCliente())).toBeCloseTo(somaPorSetor(antes) + 2, 2)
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
    const confirmar = await ferramenta(app, helena, 'timesheet.confirmar', { ...(await daSessao(s.id)) })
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
    // O mês passado, e não um mês fixo: a reconstrução só alcança os 90 dias em que os sinais ficam guardados.
    const inicioDoMes = `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(Date.now()).slice(0, 7)}-01`
    const ultimoDia = new Date(Date.parse(`${inicioDoMes}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
    const mes = ultimoDia.slice(0, 7)
    // Trabalho da própria pessoa nesse mês, de madrugada, onde a semente não tem nada.
    await lancar(helena, { cliente_id: 'h-c1', atividade_id: 'CTB-016', inicio: `${mes}-10T02:00:00-03:00`, fim: `${mes}-10T03:00:00-03:00` })
    const custo = await ferramenta(app, helena, 'custo_hora.definir', { competencia: mes, modo: 'gastos', gastos: [{ nome: 'Folha', valor: 30000 }], horas_produtivas: 200 })
    ok(custo)
    ok(await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: mes }))
    const [f] = await banco()`select count(*)::int as n, min(custo_hora)::float as c from fechamento_timesheet where escritorio_id = 'esc-horizonte' and competencia = ${mes}`
    expect(f.n).toBeGreaterThan(0)
    expect(f.c).toBe(150)
    expect((await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: mes })).corpo.codigo).toBe('COMPETENCIA_FECHADA')
    const depois = await ferramenta(app, helena, 'timesheet.lancar', { atividade_id: 'CTB-016', inicio: `${mes}-25T04:00:00-03:00`, fim: `${mes}-25T05:00:00-03:00` })
    expect(depois.corpo.codigo).toBe('COMPETENCIA_FECHADA')
    const [s] = await banco()`select id, usuario_dono_id from sessao_trabalho where escritorio_id = 'esc-horizonte' and inicio >= ${`${mes}-01T00:00:00-03:00`} and inicio < ${`${inicioDoMes}T00:00:00-03:00`} and ator_tipo = 'pessoa' and substituida_por is null limit 1`
    const reconstruir = await ferramenta(app, helena, 'timesheet.reconstruir', { de: `${mes}-01`, ate: ultimoDia })
    ok(reconstruir)
    expect((await linha(String(s.id))).substituida_por).toBeNull()
  })
})

describe('o que o fechamento exige', () => {
  const MES = '2025-01'
  const sessao = (id: string, campos: Record<string, unknown>) =>
    banco()`insert into sessao_trabalho ${banco()({ escritorio_id: 'esc-horizonte', id, ator_tipo: 'pessoa', ator_id: 'h-u1', usuario_dono_id: 'h-u1', setor_id: 'contabil', cliente_id: 'h-c1', rotulo: id, pacote: 'contabil', atividade_id: 'CTB-016', ...campos } as never)}`

  it('não fecha com cronômetro aberto, e diz quantas estimadas ficam de fora', async () => {
    ok(await ferramenta(app, helena, 'custo_hora.definir', { competencia: MES, modo: 'direto', valor: 100 }))
    await sessao('ss-cronometro', { origem: 'manual', confianca: 'confirmada', ao_vivo: true, extras: banco().json({ cronometro: true }), inicio: `${MES}-10T09:00:00-03:00`, fim: `${MES}-10T09:00:00-03:00` })
    await sessao('ss-est-fechamento', { origem: 'plataforma', derivacao: 'eventos', confianca: 'estimada', inicio: `${MES}-11T09:00:00-03:00`, fim: `${MES}-11T11:30:00-03:00` })
    const aberto = await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: MES })
    expect([aberto.status, aberto.corpo.mensagem]).toEqual([422, expect.stringContaining('cronômetro aberto')])
    ok(await ferramenta(app, helena, 'timesheet.cronometro.parar', { sessao_id: 'ss-cronometro' }))
    const pendente = await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: MES })
    expect([pendente.status, pendente.corpo.mensagem]).toEqual([422, expect.stringContaining('1 sessão estimada')])
    expect(pendente.corpo.mensagem).toContain('2,5 h')
    await sessao('ss-contestada', { origem: 'plataforma', confianca: 'contestada', contestacao: banco().json({ status: 'pendente', motivo: 'tempo', correcao: 'x', por: 'h-u1', em: `${MES}-20T09:00:00-03:00`, confianca_antes: 'automatica' }), inicio: `${MES}-14T09:00:00-03:00`, fim: `${MES}-14T10:00:00-03:00` })
    expect((await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: MES })).corpo.mensagem).toContain('1 contestação aguardando')
    // Quem está gravando na competência segura o fechamento até terminar: a trava vem do gatilho,
    // não de quem escreve.
    let soltar = () => {}
    let pegou = () => {}
    const segurando = new Promise<void>((r) => (soltar = r))
    const comTrava = new Promise<void>((r) => (pegou = r))
    const escritor = noEscritorio(sqlApi(), { sub: 'h-u1', escritorio_id: 'esc-horizonte' }, async (tx) => {
      await tx`insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, cliente_id, setor_id, atividade_id, rotulo, origem, inicio, fim, confianca, pacote)
        values ('esc-horizonte', 'ss-na-corrida', 'pessoa', 'h-u1', 'h-u1', 'h-c1', 'contabil', 'CTB-016', 'na corrida', 'confirmacao', ${`${MES}-12T09:00:00-03:00`}, ${`${MES}-12T10:00:00-03:00`}, 'confirmada', 'contabil')`
      pegou()
      await segurando
    })
    await comTrava
    let fechou = false
    const pedido = ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: MES, sem_estimadas: true }).then((r) => ((fechou = true), r))
    await new Promise((r) => setTimeout(r, 400))
    expect(fechou).toBe(false)
    soltar()
    await escritor
    ok(await pedido)
    // O que foi gravado antes de o fechamento passar está na fotografia.
    const [f] = await banco()`select sum(horas)::float as h from fechamento_timesheet where escritorio_id = 'esc-horizonte' and competencia = ${MES}`
    expect(f.h).toBeGreaterThanOrEqual(1)
    const ids = await banco()`select id from fechamento_timesheet where escritorio_id = 'esc-horizonte' and competencia = ${MES}`
    for (const l of ids) expect(l.id).toMatch(/^ft-[0-9a-f-]{36}$/)
    await expect(noEscritorio(sqlApi(), { sub: 'h-u1', escritorio_id: 'esc-horizonte' }, (tx) => tx`delete from sessao_trabalho where id = 'ss-na-corrida'`)).rejects.toThrow(/fechada/)
  })

  it('no mês fechado, item só pode vencer: nada mais muda junto, nem a data sai dele', async () => {
    // Como o servidor grava (o gatilho vale para o papel dele, não para a semente).
    const comoServidor = <T>(fazer: (tx: Tx) => Promise<T>) => noEscritorio(sqlApi(), { sub: 'h-u1', escritorio_id: 'esc-horizonte' }, fazer)
    const item = (id: string, dia: string) =>
      comoServidor((tx) => tx`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, tipo, texto, pista, situacao, expira_em)
        values ('esc-horizonte', ${id}, 'h-u1', 'contabil', ${dia}, ${`${dia}T09:00:00-03:00`}, 'buraco', 'teste', 'teste', 'pendente', now())`)
    await expect(item('ic-no-fechado', `${MES}-12`)).rejects.toThrow(/fechada/)
    // Um item que ficou pendente no mês antes do fechamento (gravado como a semente grava).
    await banco()`insert into item_confirmacao (escritorio_id, id, usuario_id, setor_id, dia, inicio, tipo, texto, pista, situacao, expira_em)
      values ('esc-horizonte', 'ic-fechado', 'h-u1', 'contabil', ${`${MES}-13`}, ${`${MES}-13T09:00:00-03:00`}, 'buraco', 'teste', 'teste', 'pendente', now())`
    const muda = (set: (tx: Tx) => unknown) => comoServidor((tx) => tx`update item_confirmacao set ${set(tx) as never} where id = 'ic-fechado'`)
    await expect(muda((tx) => tx({ situacao: 'expirado', texto: 'outro' }))).rejects.toThrow(/fechada/)
    await expect(muda((tx) => tx({ dia: '2026-12-01' }))).rejects.toThrow(/fechada/)
    await expect(muda((tx) => tx({ situacao: 'confirmado' }))).rejects.toThrow(/fechada/)
    await muda((tx) => tx({ situacao: 'expirado' }))
  })

  it('não se reconstrói além da retenção dos pulsos: reescreveria o passado como estimado', async () => {
    const r = await ferramenta(app, adm, 'timesheet.reconstruir', { de: '2025-03-01', ate: '2025-03-31' })
    expect([r.status, r.corpo.mensagem]).toEqual([422, expect.stringContaining('90 dias')])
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
