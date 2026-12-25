import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ferramentaTipada, traduzirOperacao } from '@heild/dominio'
import { ferramentaDireta } from '@heild/timesheet'
import { setorDaPessoa } from '../../pacotes/timesheet/src/base.ts'
import { api, banco, entrar, ferramenta } from './ajuda.ts'
import { doLote } from './timesheet-ajuda.ts'
import { noEscritorio, sqlApi, type Tx } from '../src/banco/pg.ts'

/**
 * A tela do Timesheet no modo `api` (BE-E7A): cada chamada de repositório que ela faz vira
 * ferramenta tipada com uma entrada que o servidor aceita. A lista sai do próprio código das
 * telas: chamada nova sem tradução derruba este teste.
 */

const ESC = 'esc-andrade'
const REPOSITORIOS = 'sessoes|itensConfirmacao|ausencias|custosHora|duracoesPadrao|equivalencias|conectoresCore|portaisExtensao|vinculosExtensao|pulsos'
const LEITURAS = new Set(['listar', 'obter', 'sobrepostas'])

const fontes = (pasta: string): string[] =>
  readdirSync(pasta, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? (f.name === 'nucleo' ? [] : fontes(join(pasta, f.name))) : /\.tsx?$/.test(f.name) ? [join(pasta, f.name)] : []))
const chamadasDaTela = () => [...new Set(fontes(join(import.meta.dirname, '../../app/src')).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(new RegExp(`repos\\.(${REPOSITORIOS})\\.([a-zA-Z]+)\\(`, 'g'))].filter((m) => !LEITURAS.has(m[2])).map((m) => `${m[1]}.${m[2]}`)))].sort()

const inicio = '2026-12-10T09:00:00-03:00'
const fim = '2026-12-10T10:00:00-03:00'
const CACHE: Record<string, Record<string, unknown>> = {
  'sessao_trabalho ss-1': { id: 'ss-1', versao_linha: 7, usuario_dono_id: 'u7', cliente_id: 'c3', tarefa_id: 't1', rotulo: 'Antes', inicio, fim, anomalia: { tipo: 'sessao_longa', texto: '8h seguidas' } },
  'ausencia au-1': { id: 'au-1', usuario_id: 'u7', tipo: 'folga', inicio: '2027-01-04', fim: '2027-01-05', substituto_id: null },
  'duracao_padrao dp-1': { id: 'dp-1', atividade_id: 'FIS-010' },
  'conector_core co-1': { id: 'co-1', core: 'Alterdata', modo: 'API ePlugin' },
}
const obter = (tabela: string, id: string) => CACHE[`${tabela} ${id}`] as never

const lancamento = { cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null, rotulo: 'Guia', setor_id: 'fiscal', inicio, fim, descricao: '', faturavel: true }
const parte = { cliente_id: null, atividade_id: 'INT-REUNIAO', rotulo: 'Reunião interna', inicio, fim }

const lido = { inicio, fim }
const lida = { ...lido, cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null, rotulo: 'DCTFWeb', setor_id: 'fiscal' }

/** Os argumentos como as telas mandam (já sem o `ctx`), por chamada. */
const DA_TELA: Record<string, unknown[][]> = {
  'sessoes.abrirAoVivo': [[{ cliente_id: 'c3', tarefa_id: 't1', conversa_id: null, rotulo: 'Ao vivo' }]],
  'sessoes.estender': [['ss-1', fim]],
  'sessoes.fecharAoVivo': [['ss-1', fim, 'saiu', {}]],
  'sessoes.atualizar': [['ss-1', { fim }]],
  'sessoes.criar': [[{ origem: 'confirmacao', ...parte, setor_id: 'gestao_atendimento' }, {}]],
  'sessoes.confirmar': [['ss-1', { periodo: lida }]],
  'sessoes.corrigir': [['ss-1', [{ ...parte, setor_id: 'fiscal', tarefa_id: null }], { periodo: lida }]],
  'sessoes.descartar': [['ss-1', { motivo: 'lançamento manual descartado', periodo: lida }]],
  'sessoes.contestar': [['ss-1', { motivo: 'tempo', correcao: '09:00–09:30', correcao_dados: { inicio, fim }, nota: '' }, { periodo: lida }]],
  'sessoes.decidirContestacao': [['ss-1', false, 'o horário bate com os eventos'], ['ss-1', true, '']],
  'sessoes.revisarAnomalia': [['ss-1', 'descartada', { periodo: lida }], ['ss-1', 'corrigida'], ['ss-1', 'mantida']],
  'sessoes.lancarManual': [[lancamento, { sobreposicao: 'substituir', cfg: {} }], [{ ...lancamento, inicio, fim: inicio }, { cronometro: true }]],
  'sessoes.editarManual': [['ss-1', { ...lancamento, rotulo: 'Depois' }]],
  'sessoes.duplicarManual': [['ss-1', '2026-12-11', { cfg: {} }]],
  'sessoes.pararCronometro': [['ss-1', fim, {}]],
  'sessoes.reconstruir': [['2026-12-01', '2026-12-10', {}, '2026-12-10']],
  'itensConfirmacao.confirmar': [['ic-1', 'sugestao', { periodo: lido }], ['ic-1', 'alternativa', { periodo: lido }], ['ic-1', [parte], { periodo: lido }]],
  'itensConfirmacao.confirmarLote': [[Array.from({ length: 51 }, (_, i) => `ic-${i}`), { periodos: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`ic-${i}`, lido])) }]],
  'itensConfirmacao.marcar': [['ic-1', true]],
  'itensConfirmacao.descartar': [['ic-1', { periodo: lido }]],
  'itensConfirmacao.atribuir': [['ic-1', 'u7', 'Rafael']],
  'itensConfirmacao.criar': [[{ tipo: 'nao_era_esta', sessao_ref_id: 'ss-1', inicio, fim, sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010', tarefa_id: null, minutos: 5 }, extras: { s04: 't1|x' } }]],
  'ausencias.criar': [[{ usuario_id: 'u7', tipo: 'ferias', inicio: '2027-01-04', fim: '2027-01-08', registrada_por: 'u1', substituto_id: null, extras: {} }, {}]],
  'ausencias.arquivar': [['au-1', { motivo: 'cancelada' }]],
  'ausencias.desarquivar': [['au-1']],
  'custosHora.criar': [[{ competencia: '2026-12', modo: 'direto', gastos: [{ nome: 'Folha', valor: 0 }], horas_produtivas: 160, valor: 320, por_cargo: false, por_pacote: false, valor_bpo: 85, definido_por: 'u1' }, {}]],
  'duracoesPadrao.atualizar': [['dp-1', { adotada_min: 12, origem: 'calibracao' }, {}]],
  'equivalencias.atualizar': [['eq-1', { atividade_id: 'FIS-010', situacao: 'equivalente' }], ['eq-1', { situacao: 'nao_medido' }]],
  'conectoresCore.criar': [[{ core: 'Domínio', modo: 'relatório importado', status: 'importacao', mapa_departamento: [], mapa_responsavel: [] }]],
  'conectoresCore.atualizar': [['co-1', { mapa_departamento: [{ core: 'Fiscal', setor_id: 'fiscal' }], mapa_responsavel: [{ core: 'maria', usuario_id: null }] }]],
  'portaisExtensao.criar': [[{ portal: 'Junta', dominio: 'www.jucesponline.sp.gov.br', situacao: 'pedido', motivo: '' }]],
  'portaisExtensao.atualizar': [['pt-1', { situacao: 'desligado', versao: 2 }, {}]],
  'vinculosExtensao.criar': [[{ id: 've-u7', usuario_id: 'u7', pausas: [], termo_versao: '2026-11-07', termo_aceito_em: inicio }, {}]],
  'vinculosExtensao.atualizar': [
    ['ve-u7', { pausada_ate: fim, pausa_rotulo: 'por 30 min', pausas: [] }, {}],
    ['ve-u7', { pausada_ate: null, pausa_rotulo: null }, {}],
  ],
  'pulsos.criar': [[{ portal: 'e-CAC' }]],
  'pulsos.atualizar': [['pp-1', { minutos: 3 }]],
}

/** Só a simulação da extensão chama: sem ferramenta, porque quem grava isso de verdade é o servidor. */
const SO_DO_LABORATORIO = ['sessoes.atualizar', 'pulsos.criar', 'pulsos.atualizar']

describe('a lista de chamadas da tela', () => {
  it('toda chamada de escrita das telas tem exemplo aqui', () => {
    const daTela = chamadasDaTela()
    expect(daTela.length).toBeGreaterThan(25)
    expect(daTela.filter((c) => !DA_TELA[c])).toEqual([])
  })

  it('cada uma vira ferramenta com entrada que o esquema aceita', () => {
    const recusadas: string[] = []
    for (const [operacao, exemplos] of Object.entries(DA_TELA))
      for (const args of exemplos) {
        if (SO_DO_LABORATORIO.includes(operacao)) continue
        const traducoes = traduzirOperacao(operacao, JSON.parse(JSON.stringify(args)), obter)
        if (!traducoes) {
          recusadas.push(`${operacao}: sem tradução`)
          continue
        }
        for (const t of traducoes) {
          const f = ferramentaTipada(t.ferramenta) ?? ferramentaDireta(t.ferramenta)
          const r = f?.entrada.safeParse(t.entrada)
          if (!r?.success) recusadas.push(`${operacao} → ${t.ferramenta}: ${r ? r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') : 'ferramenta não existe'}`)
        }
      }
    expect(recusadas).toEqual([])
  })

  it('o laboratório segue pela porta da demonstração; o que a captura faz sozinha não vai; o lote vai de 50 em 50', () => {
    for (const operacao of SO_DO_LABORATORIO) expect(traduzirOperacao(operacao, DA_TELA[operacao][0], obter), operacao).toBeNull()
    for (const tipo of ['portal', 'conflito']) expect(traduzirOperacao('itensConfirmacao.criar', [{ tipo }]), tipo).toBeNull()
    expect(traduzirOperacao('sessoes.fecharAoVivo', DA_TELA['sessoes.fecharAoVivo'][0])).toEqual([])
    expect(traduzirOperacao('itensConfirmacao.criar', [{ tipo: 'espera' }])).toEqual([])
    expect(traduzirOperacao('itensConfirmacao.confirmarLote', DA_TELA['itensConfirmacao.confirmarLote'][0])).toHaveLength(2)
  })

  it('o que a pessoa faz e não tem como ir ao servidor é recusado com o porquê, nunca dado por feito', () => {
    expect(() => traduzirOperacao('vinculosExtensao.atualizar', ['ve-u7', { navegador: 'chrome', vinculada_em: inicio }], obter)).toThrow(/pela própria extensão/)
    expect(() => traduzirOperacao('conectoresCore.atualizar', ['co-1', { ultima_leitura: inicio }], obter)).toThrow(/Nada foi gravado/)
  })

  it('editar manda só o que mudou; o "não era esta" da sessão que só existe na tela não vai', () => {
    // A mesma hora escrita em UTC (como o servidor devolve) não é mudança.
    const [edicao] = traduzirOperacao('sessoes.editarManual', ['ss-1', { rotulo: 'Depois', inicio: new Date(inicio).toISOString(), fim, cliente_id: 'c3' }], obter)!
    expect(edicao.entrada).toEqual({ sessao_id: 'ss-1', rotulo: 'Depois', sobreposicao: 'manter' })
    expect(() => traduzirOperacao('itensConfirmacao.criar', [{ tipo: 'nao_era_esta', sessao_ref_id: 'ss-so-da-tela', inicio, fim }], obter)).toThrow(/ainda está sendo medida/)
    const [pedido] = traduzirOperacao('itensConfirmacao.criar', [{ tipo: 'nao_era_esta', sessao_ref_id: 'ss-1', inicio, fim }], obter)!
    expect(pedido.entrada).toEqual({ sessao_id: 'ss-1' })
  })
})

/* ---------- contra o servidor: o que a tela pede e o servidor não fazia ---------- */

const app = api()
let adm: string
let rafael: string
let ana: string
let gestor: string // u8, gere o BPO (o setor do u9)

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
  gestor = await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' })
})
afterAll(() => app.close())

const h = (dia: string, hora: string) => `2026-12-${dia}T${hora}:00-03:00`
const ok = (r: { status: number; corpo: unknown }) => expect(r.status, JSON.stringify(r.corpo)).toBe(200)
const sessao = (id: string, dia: string, mais: Record<string, unknown> = {}) =>
  banco()`insert into sessao_trabalho ${banco()({ escritorio_id: ESC, id, ator_tipo: 'pessoa', ator_id: 'u7', usuario_dono_id: 'u7', cliente_id: 'c3', setor_id: 'fiscal', atividade_id: 'FIS-010', rotulo: 'DCTFWeb', origem: 'plataforma', inicio: h(dia, '09:00'), fim: h(dia, '10:00'), confianca: 'automatica', pacote: 'contabil', ...mais } as never)}`
const itens = (ref: string) => banco()`select * from item_confirmacao where escritorio_id = ${ESC} and sessao_ref_id = ${ref}`

describe('o que a tela pede ao servidor', () => {
  it('o id que a tela gerou para o lançamento vale, e a atividade interna entra', async () => {
    const [t] = traduzirOperacao('sessoes.lancarManual', [{ ...parte, setor_id: 'fiscal', inicio: h('14', '09:00'), fim: h('14', '09:30'), faturavel: false }, {}])!
    const r = await ferramenta(app, rafael, t.ferramenta, { ...t.entrada, heild_tela: { ids: [{ p: 'sm', id: 'smdatela1' }] } })
    ok(r)
    expect(r.corpo.linhas.sessao_trabalho[0]).toMatchObject({ id: 'smdatela1', atividade_id: 'INT-REUNIAO' })
  })

  it('"não era esta" vira um item da própria pessoa, um só, e só dela', async () => {
    await sessao('ss-naoera', '15')
    const entrada = { sessao_id: 'ss-naoera' }
    const alheio = await ferramenta(app, ana, 'timesheet.nao_era_esta', entrada)
    expect(alheio.status).toBeGreaterThanOrEqual(400)
    ok(await ferramenta(app, rafael, 'timesheet.nao_era_esta', entrada))
    ok(await ferramenta(app, rafael, 'timesheet.nao_era_esta', entrada))
    const lista = await itens('ss-naoera')
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ usuario_id: 'u7', tipo: 'nao_era_esta', situacao: 'pendente' })

    // Sem sessão no servidor ainda: o intervalo basta; o pedido repetido da outra tela não duplica.
    const solto = { inicio: h('15', '14:00'), fim: h('15', '14:05'), sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010' }, origem_tela: 't1|quando' }
    ok(await ferramenta(app, rafael, 'timesheet.nao_era_esta', solto))
    ok(await ferramenta(app, rafael, 'timesheet.nao_era_esta', solto))
    const soltos = await banco()`select * from item_confirmacao where escritorio_id = ${ESC} and extras ->> 's04' = 't1|quando'`
    expect(soltos).toHaveLength(1)
    expect(soltos[0]).toMatchObject({ usuario_id: 'u7', situacao: 'marcado', sessao_ref_id: null })
  })

  it('pedir correção de sessão anômala manda o item à pessoa, um só', async () => {
    await sessao('ss-longa', '16', { fim: h('16', '17:00'), anomalia: { tipo: 'sessao_longa', texto: '8h seguidas' } })
    ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { sessao_id: 'ss-longa', revisao: 'corrigida' }))
    ok(await ferramenta(app, adm, 'timesheet.revisar_anomalia', { sessao_id: 'ss-longa', revisao: 'corrigida' }))
    const lista = await itens('ss-longa')
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ usuario_id: 'u7', tipo: 'sessao_longa', situacao: 'pendente', texto: 'Confirma 8 h em FIS-010 DCTFWeb?', pista: '8h seguidas' })
  })

  it('o item cuja sessão já foi resolvida se encerra no lote, em vez de ficar marcado', async () => {
    await sessao('ss-resolvida', '17', { substituida_por: 'descartada' })
    await banco()`insert into item_confirmacao ${banco()({ escritorio_id: ESC, id: 'ic-velho', usuario_id: 'u7', setor_id: 'fiscal', dia: '2026-12-17', inicio: h('17', '09:00'), fim: h('17', '10:00'), tipo: 'sessao_longa', texto: 'x', pista: 'x', sugestao: { cliente_id: 'c3', atividade_id: 'FIS-010', minutos: 60 }, sessao_ref_id: 'ss-resolvida', situacao: 'marcado', expira_em: h('30', '09:00') } as never)}`
    const r = await ferramenta(app, rafael, 'timesheet.confirmar_lote', await doLote(['ic-velho']))
    ok(r)
    expect(r.corpo.dados).toMatchObject({ confirmados: [], recusados: [{ item_id: 'ic-velho', encerrado: true }] })
    expect((await banco()`select situacao, resultado from item_confirmacao where id = 'ic-velho'`)[0]).toMatchObject({ situacao: 'descartado', resultado: 'já resolvido na sessão' })
  })

  it('os tempos nos portais se leem por página: o próprio; o Gestor vê a equipe que gere; o Administrador, todos', async () => {
    const pulso = (id: string, usuario: string) =>
      banco()`insert into pulso_portal ${banco()({ escritorio_id: ESC, id, usuario_id: usuario, dia: '2026-12-18', portal: 'e-CAC', metodo: 'url', minutos: 4, primeiro: h('18', '09:00'), ultimo: h('18', '09:04') } as never)}`
    await pulso('pp-tela-raf', 'u7')
    await pulso('pp-tela-adm', 'u1')
    await pulso('pp-tela-bpo', 'u9')
    const ids = async (token: string, mais: Record<string, unknown> = {}) => {
      const r = await ferramenta(app, token, 'timesheet.listar_pulsos', { dia: '2026-12-18', visao: 'tela', limite: 100, ...mais })
      ok(r)
      return (r.corpo.dados.linhas as { id: string }[]).map((l) => l.id).sort()
    }
    expect(await ids(rafael)).toEqual(['pp-tela-raf'])
    // Colaborador não lê o de colega, nem pedindo.
    expect(await ids(ana, { usuario_id: 'u7' })).toEqual([])
    expect(await ids(gestor, { usuario_id: 'u9' })).toEqual(['pp-tela-bpo'])
    expect(await ids(gestor, { usuario_id: 'u7' })).toEqual([])
    expect(await ids(adm)).toEqual(['pp-tela-adm', 'pp-tela-bpo', 'pp-tela-raf'])
    // O aquecimento do adaptador pede só os de quem está na tela.
    expect(await ids(adm, { usuario_id: 'u1' })).toEqual(['pp-tela-adm'])
  })

  it('vínculo arquivado não conta: quem saiu do setor não aparece, o Gestor de lá não lê e o tempo novo não vai para lá', async () => {
    // O u7 já foi do BPO; o vínculo está arquivado, sem data de fim.
    await banco()`insert into vinculo_setor ${banco()({ escritorio_id: ESC, id: 'vs-arquivado-u7', usuario_id: 'u7', setor_id: 'bpo_financeiro', modo: 'execucao', vigente_de: '2020-01-01', arquivado_em: h('01', '09:00') } as never)}`
    const pulsos = await ferramenta(app, gestor, 'timesheet.listar_pulsos', { usuario_id: 'u7', visao: 'tela' })
    ok(pulsos)
    expect(pulsos.corpo.dados.linhas).toEqual([])
    const equipe = await ferramenta(app, gestor, 'timesheet.relatorio.cobertura', { de: '2026-12-01', ate: '2026-12-31', limite: 50 })
    ok(equipe)
    const nomes = (equipe.corpo.dados.linhas as { usuario_id: string }[]).map((l) => l.usuario_id)
    expect(nomes).toContain('u9')
    expect(nomes).not.toContain('u7')
    const ausencia = await ferramenta(app, gestor, 'ausencia.registrar', { usuario_id: 'u7', tipo: 'folga', inicio: '2027-02-01', fim: '2027-02-01' })
    expect(ausencia.status, JSON.stringify(ausencia.corpo)).toBeGreaterThanOrEqual(400)
    expect(await setorDaPessoa(banco() as never, 'u7')).not.toBe('bpo_financeiro')
  })

  it('custo-hora com vigência em mês fechado: nada do mês fechado muda, o aberto passa a usar, e o evento diz quem e desde quando', async () => {
    const helena = await entrar(app, { escritorio_id: 'esc-horizonte', usuario_id: 'h-u1' })
    const definir = async (competencia: string, valor: number) => ok(await ferramenta(app, helena, 'custo_hora.definir', { competencia, modo: 'direto', valor }))
    const rent = async (competencia: string) => {
      const r = await ferramenta(app, helena, 'timesheet.relatorio.rentabilidade', { competencia, limite: 100 })
      ok(r)
      return r.corpo.dados
    }
    const fotografia = () => banco()`select * from fechamento_timesheet where escritorio_id = 'esc-horizonte' and competencia = '2026-11' order by id`
    await definir('2026-11', 150)
    ok(await ferramenta(app, helena, 'timesheet.fechar_mes', { competencia: '2026-11', sem_estimadas: true }))
    const antes = { rent: await rent('2026-11'), foto: await fotografia() }

    await definir('2026-11', 999)
    await definir('2026-09', 888)
    expect(await rent('2026-11')).toEqual(antes.rent)
    expect(await fotografia()).toEqual(antes.foto)
    expect(antes.rent.custo_hora).toBe(150)
    expect((await rent('2026-12')).custo_hora).toBe(999)

    const eventos = await banco()`select texto, ator_id, argumentos_resumo from evento where escritorio_id = 'esc-horizonte' and ferramenta = 'custo_hora.definir' and resultado = 'ok' order by seq desc limit 2`
    expect(eventos.map((e) => e.texto)).toEqual([expect.stringMatching(/ definiu o custo-hora do escritório, com vigência desde 2026-09$/), expect.stringMatching(/, com vigência desde 2026-11$/)])
    expect(eventos.map((e) => e.ator_id)).toEqual(['h-u1', 'h-u1'])
    expect(JSON.stringify(eventos)).not.toMatch(/999|888/)

    // O que já foi definido para o mês fechado não se altera nem se apaga pela API.
    const [linha] = await banco()`select id from custo_hora where escritorio_id = 'esc-horizonte' and competencia = '2026-11' limit 1`
    const sessaoApi = { sub: 'h-u1', escritorio_id: 'esc-horizonte' }
    await expect(noEscritorio(sqlApi(), sessaoApi, (tx: Tx) => tx`update custo_hora set valor = 1 where id = ${linha.id}`)).rejects.toThrow(/já foi usado num mês fechado/)
    await expect(noEscritorio(sqlApi(), sessaoApi, (tx: Tx) => tx`delete from custo_hora where id = ${linha.id}`)).rejects.toThrow(/já foi usado num mês fechado|permission denied/)
  })

  it('a tarefa do core pode ficar como não medida', async () => {
    const [{ id }] = await banco()`select id from equivalencia_core where escritorio_id = ${ESC} order by id limit 1`
    const [t] = traduzirOperacao('equivalencias.atualizar', [String(id), { situacao: 'nao_medido' }])!
    ok(await ferramenta(app, adm, t.ferramenta, t.entrada))
    expect((await banco()`select situacao, atividade_id from equivalencia_core where id = ${id} and escritorio_id = ${ESC}`)[0]).toMatchObject({ situacao: 'nao_medido', atividade_id: null })
  })
})
