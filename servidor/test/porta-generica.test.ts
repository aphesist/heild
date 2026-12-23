import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CLASSE_DESENHO, classeDaTabela, JANELA_DIAS, JANELA_FORA_DA_DEMO, nomesTabelas, OBJETOS_DE_OPERACAO, recusaDaOperacao, REGRAS_DE_ESCRITA, REGRAS_DE_LEITURA, Repositorio, TABELAS_DO_SERVIDOR, type NomeTabela } from '@heild/dominio'
import { carregarPerfil } from '../src/auth/sessao.ts'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { portaFechada } from '../src/executor/porta-generica.ts'
import { operacoes } from '../src/executor/operacoes.ts'
import { sincronizar } from '../src/executor/sincronizar.ts'
import { api, banco, contarEventos, entrar, operacao } from './ajuda.ts'

/**
 * Tabela nova não nasce aberta, nem na leitura nem na escrita (BE-SYNC). Faltou uma? A leitura vai em
 * `app/src/nucleo/permissoes/regras-leitura.ts`, a escrita em `regras-escrita.ts` e a classe em
 * `CLASSE_DESENHO` (`leitura.ts`); a que só o servidor usa, em `TABELAS_DO_SERVIDOR`.
 */

const ESC = 'esc-andrade'
const app = api()
const antes = { demonstracao: config.demonstracao, fechada: config.portaGenericaFechada }
let adm: string, rafael: string, bpo: string
const op = (token: string, nome: string, ...argumentos: unknown[]) => operacao(app, token, { tipo: 'operacao', operacao: nome, argumentos })
const linhas = (token: string, gravar: { tabela: string; linha: object }[], remover: { tabela: string; id: string }[] = []) => operacao(app, token, { tipo: 'linhas', gravar, remover })

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' }) // Colaborador: Fiscal e Notas
  bpo = await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' }) // Gestor do BPO
})
afterEach(() => {
  config.demonstracao = antes.demonstracao
  config.portaGenericaFechada = antes.fechada
})
afterAll(async () => {
  await app.close()
})

describe('toda tabela tem leitura, escrita e classe declaradas', () => {
  it('as do banco: nas duas declarações da tela, ou só do servidor', async () => {
    const tabelas = (await banco()`select relname from pg_class where relkind in ('r', 'p') and not relispartition and relnamespace = 'public'::regnamespace order by 1`).map((t) => String(t.relname))
    expect(tabelas.length).toBeGreaterThan(80)
    const falta = tabelas.filter((t) => !(t in TABELAS_DO_SERVIDOR) && !(t in REGRAS_DE_LEITURA && t in REGRAS_DE_ESCRITA && t in CLASSE_DESENHO))
    expect(falta, 'tabela sem leitura, escrita ou classe declarada').toEqual([])
    expect(tabelas.filter((t) => t in TABELAS_DO_SERVIDOR && (t in REGRAS_DE_ESCRITA || t in CLASSE_DESENHO))).toEqual([])
  })

  it('as do modelo: as três, sem sobra', () => {
    const modelo = [...nomesTabelas].sort()
    for (const d of [REGRAS_DE_LEITURA, REGRAS_DE_ESCRITA, CLASSE_DESENHO]) expect(Object.keys(d).sort()).toEqual(modelo)
  })

  it('as grandes nunca vão inteiras fora da demonstração', () => {
    for (const t of ['mensagem', 'pulso_portal', 'evento', 'documento', 'lancamento'] as NomeTabela[]) expect(classeDaTabela(t, false), t).toBe(3)
    for (const t of ['sessao_trabalho', 'conversa', 'tarefa', 'notificacao'] as NomeTabela[]) {
      expect(classeDaTabela(t, false), t).toBe(2)
      expect(t in JANELA_DIAS || t in JANELA_FORA_DA_DEMO, t).toBe(true)
    }
  })

  it('a lista permitida não deixa escolher autor, estado, dono nem `extras`, e só cita o que existe', async () => {
    const colunas = new Set((await banco()`select table_name || '.' || column_name as c from information_schema.columns where table_schema = 'public'`).map((x) => String(x.c)))
    for (const [t, r] of Object.entries(REGRAS_DE_ESCRITA))
      for (const c of [...(r.criar ?? []), ...(r.atualizar ?? [])]) {
        expect(colunas.has(`${t}.${c}`), `${t}.${c}`).toBe(true)
        expect(/^(extras|situacao|status|etapa|origem|valor|total|argumentos|usuario_id|usuario_dono_id)$|_por(_id|_nome|_tipo)?$|_em$/.test(c), `${t}.${c}`).toBe(false)
      }
    const metodos = [...operacoes.values()].map((o) => `${o.repositorio instanceof Repositorio ? o.repositorio.tabela : o.nome.split('.')[0]}.${o.metodo}`)
    for (const [onde, r] of [...Object.entries(REGRAS_DE_ESCRITA), ...Object.entries(OBJETOS_DE_OPERACAO)]) for (const m of r.metodos ?? []) expect(metodos, `${onde}.${m}`).toContain(`${onde}.${m}`)
  })

  /** A lista inteira do que passa. Entrou uma operação aqui? Confira que ela não deixa quem chama escolher autor, origem ou estado. */
  it('o que a porta aceita fora da demonstração é exatamente isto', () => {
    const passa = [...operacoes.values()]
      .filter((o) => recusaDaOperacao(o.repositorio instanceof Repositorio ? REGRAS_DE_ESCRITA[o.repositorio.tabela] : OBJETOS_DE_OPERACAO[o.nome.split('.')[0]], o.metodo, []) === null)
      .map((o) => o.nome)
      .sort()
    expect(passa).toEqual([
      'bpo.configuracao.atualizar',
      ...['cancelar', 'clienteConfere', 'conferir', 'marcarPaga', 'porNoProximoLote'].map((m) => `bpo.contas.${m}`),
      ...['completar', 'passarBola', 'reabrir', 'reatribuir', 'resolver'].map((m) => `bpo.fila.${m}`),
      ...['atualizar', 'criar', 'excluir', 'reordenar'].map((m) => `bpo.rotinas.${m}`),
      'bpo.subinquilinos.atualizar',
      ...['conciliar', 'desfazer', 'marcarBaixaLancada', 'marcarContaLancada'].map((m) => `conciliacaoOperacao.${m}`),
      ...['anexar', 'descartar', 'lancar', 'registrarLeitura', 'vincularComprovante'].map((m) => `documentosBpo.${m}`),
      ...['aprovarRascunho', 'executar', 'reabrir'].map((m) => `fechamentoOperacao.${m}`),
      ...['cobrar', 'comentar', 'reabrir', 'resolver'].map((m) => `filaOperacao.${m}`),
      ...['confirmar', 'confirmarLote', 'descartar', 'marcar'].map((m) => `itensConfirmacao.${m}`),
      ...['confirmar', 'contestar', 'corrigir', 'decidirContestacao', 'duplicarManual', 'lancarManual', 'pararCronometro'].map((m) => `sessoes.${m}`),
    ])
  })
})

describe('a porta genérica fora da demonstração', () => {
  it('fecha sozinha quando a demonstração está desligada', () => {
    config.demonstracao = false
    expect(portaFechada()).toBe(true)
    config.demonstracao = true
    config.portaGenericaFechada = false
    expect(portaFechada()).toBe(false)
  })

  it('recusa os casos das revisões: nada muda e nada entra na trilha', async () => {
    config.portaGenericaFechada = true
    const [cv] = await banco()`select id, cliente_id from conversa where escritorio_id = ${ESC} and setor_id = 'dp' limit 1`
    const [m] = await banco()`select id, corpo from mensagem where escritorio_id = ${ESC} limit 1`
    const [ss] = await banco()`select * from sessao_trabalho where escritorio_id = ${ESC} and usuario_dono_id = 'u7' limit 1`
    const [emp] = await banco()`select cliente_id from bpo_perfil where escritorio_id = ${ESC} limit 1`
    const mensagem = { id: 'm-forjada', conversa_id: cv.id, direcao: 'saida', canal: 'whatsapp', autor_tipo: 'usuario', autor_id: 'u1', corpo: 'Forjada' }
    const eventos = await contarEventos(ESC)
    const casos: [string, Promise<{ status: number; corpo: Record<string, unknown> }>][] = [
      ['mensagem forjada', op(rafael, 'mensagens.criar', mensagem)],
      ['mensagem forjada por linha', linhas(rafael, [{ tabela: 'mensagem', linha: mensagem }])],
      ['corpo trocado', linhas(adm, [{ tabela: 'mensagem', linha: { id: m.id, corpo: 'outro' } }])],
      ['cliente da conversa', op(adm, 'conversas.atualizar', cv.id, { cliente_id: 'c2' })],
      ['horas como capturadas', op(rafael, 'sessoes.criar', { ...ss, id: 'ss-forjada', origem: 'extensao', confianca: 'automatica' })],
      ['edição do lançamento com origem', op(rafael, 'sessoes.editarManual', ss.id, { origem: 'extensao' })],
      ['contestação reescrita', op(rafael, 'sessoes.atualizar', ss.id, { contestacao: null })],
      ['custo do integrante', op(adm, 'custosHora.criar', { usuario_id: 'i-fiscal', valor_hora: 1 })],
      ['alçada que já nasce vigente', op(bpo, 'bpo.alcadas.propor', emp.cliente_id, { situacao: 'vigente', faixa1: 1, faixa2: 2, janela: '', pessoas: {} })],
      ['conta que já nasce paga', op(bpo, 'bpo.contas.capturar', { cliente_id: emp.cliente_id, etapa: 'paga', contraparte: 'x', valor: 1 })],
      ['evento escrito pela tela', linhas(adm, [{ tabela: 'evento', linha: { id: 'ev-forjado', texto: 'João aprovou o lote' } }])],
      ['tabela da F1 por linha', linhas(adm, [{ tabela: 'cartao_aprovacao', linha: { id: 'ca-forjado', status: 'aprovado' } }])],
      ['remoção', linhas(adm, [], [{ tabela: 'regra_categorizacao', id: 'x' }])],
    ]
    for (const [caso, p] of casos) {
      const r = await p
      expect([r.status, r.corpo.codigo], `${caso}: ${JSON.stringify(r.corpo)}`).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
    }
    expect((await banco()`select corpo from mensagem where escritorio_id = ${ESC} and id = ${m.id}`)[0].corpo).toBe(m.corpo)
    expect((await banco()`select (select count(*)::int from mensagem where id = 'm-forjada') + (select count(*)::int from sessao_trabalho where id = 'ss-forjada') + (select count(*)::int from evento where id = 'ev-forjado') + (select count(*)::int from cartao_aprovacao where id = 'ca-forjado') as n`)[0].n).toBe(0)
    expect(await contarEventos(ESC)).toBe(eventos)
  })

  it('aceita o cadastro declarado, campo a campo, pela operação e pela linha', async () => {
    config.portaGenericaFechada = true
    const [{ cliente_id }] = await banco()`select cliente_id from bpo_perfil where escritorio_id = ${ESC} limit 1`
    const nova = { cliente_id, cadencia: 'mensal', nome: 'Rotina da porta', quando: 'dia 5', codigo: 'BPO-001', ativa: true }
    const criada = await op(bpo, 'bpo.rotinas.criar', nova)
    expect(criada.status, JSON.stringify(criada.corpo)).toBe(200)
    const id = criada.corpo.linhas.bpo_rotina[0].id
    try {
      expect((await op(bpo, 'bpo.rotinas.atualizar', id, { nome: 'Outro nome' })).status).toBe(200)
      const linha = await linhas(bpo, [{ tabela: 'bpo_rotina', linha: { id, nome: 'Pela linha' } }])
      expect(linha.status, JSON.stringify(linha.corpo)).toBe(200)
      for (const [caso, r] of [
        ['autoria', await op(bpo, 'bpo.rotinas.atualizar', id, { feita_por: 'Outra pessoa' })],
        ['esvaziar também é mudar', await op(bpo, 'bpo.rotinas.atualizar', id, { feita_por: null })],
        ['extras na criação', await op(bpo, 'bpo.rotinas.criar', { ...nova, extras: { x: 1 } })],
        ['autoria pela linha', await linhas(bpo, [{ tabela: 'bpo_rotina', linha: { id, feita_por: 'Outra pessoa' } }])],
      ] as const)
        expect([r.status, r.corpo.codigo], caso).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
      const [r] = await banco()`select nome, feita_por from bpo_rotina where id = ${id}`
      expect(r).toEqual({ nome: 'Pela linha', feita_por: null })
    } finally {
      expect((await op(bpo, 'bpo.rotinas.excluir', id)).status).toBe(200)
    }
  })

  it('na demonstração, a porta continua aberta', async () => {
    const [cv] = await banco()`select id, resumo from conversa where escritorio_id = ${ESC} and setor_id = 'fiscal' limit 1`
    expect((await op(rafael, 'conversas.atualizar', cv.id, { resumo: 'da demonstração' })).status).toBe(200)
    await op(rafael, 'conversas.atualizar', cv.id, { resumo: cv.resumo })
  })
})

describe('sincronizar fora da demonstração', () => {
  it('as classes do desenho valem: a mensagem não vai, e a sessão de trabalho só na janela', async () => {
    const foto = (demonstracao: boolean) => {
      config.demonstracao = demonstracao
      return noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, async (tx) => {
        const perfil = await carregarPerfil(tx, 'u1')
        return sincronizar(tx, { ctx: { ator: { tipo: 'pessoa', perfil: perfil! }, origem: 'tela' } } as never)
      })
    }
    const demo = await foto(true)
    const fora = await foto(false)
    expect(demo.tabelas.mensagem!.length).toBeGreaterThan(0)
    for (const t of nomesTabelas) expect(t in fora.tabelas, t).toBe(CLASSE_DESENHO[t] !== 3)
    const limite = Date.now() - JANELA_FORA_DA_DEMO.sessao_trabalho!.dias * 86_400_000
    const recentes = demo.tabelas.sessao_trabalho!.filter((s) => Date.parse(String(s.inicio)) >= limite)
    expect(fora.tabelas.sessao_trabalho!.map((s) => s.id).sort()).toEqual(recentes.map((s) => s.id).sort())
    const abertas = demo.tabelas.conversa!.filter((c) => c.status !== 'resolvida').map((c) => c.id)
    expect(fora.tabelas.conversa!.map((c) => c.id)).toEqual(expect.arrayContaining(abertas))
  })
})
