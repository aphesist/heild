import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { config } from '../src/config.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * O cartão só muda pela decisão de quem pode, e o aviso só é lido ou apagado pela própria pessoa,
 * em qualquer porta (BE-SYNC). Os casos são os que as revisões do #58 e a BE-MCP executaram.
 * Toda recusa confere o código da regra: pedido em formato errado também dá 400 e não provaria nada.
 */
const ESC = 'esc-andrade'
const app = api()
const fechada = config.portaGenericaFechada
let lucas: string, dono: string
const op = (t: string, nome: string, ...argumentos: unknown[]) => operacao(app, t, { tipo: 'operacao', operacao: nome, argumentos })
const linhas = (t: string, gravar: object[], remover: object[] = []) => operacao(app, t, { tipo: 'linhas', gravar, remover } as never)
const linhaDe = async (tabela: string, id: string) => (await banco()`select * from ${banco()(tabela)} where escritorio_id = ${ESC} and id = ${id}`)[0]

const SIMPLES = 'ca-teste-simples'
const COM_ACAO = 'ca-teste-com-acao'
const DELA = 'av-teste-u3'
const SEGURANCA = 'av-teste-seguranca'

beforeAll(async () => {
  lucas = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' }) // Colaborador
  dono = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
  for (const [id, hash] of [[SIMPLES, null], [COM_ACAO, 'hash-do-servidor']] as const)
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, usuario_dono_id, pode_aprovar, status, argumentos_hash)
      values (${ESC}, ${id}, 'tarefa.criar', '{"valor":1}', 'Cartão da Paula', 'integrante', 'i-fiscal', 'u3', '{u3}', 'pendente', ${hash})`
  for (const [id, categoria] of [[DELA, 'tarefa'], [SEGURANCA, 'sistema']] as const)
    await banco()`insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, categoria, prioridade, titulo, publicada_por_tipo, quando) values (${ESC}, ${id}, 'usuario', '{u3}', ${categoria}, 'normal', 'Aviso', 'sistema', 'agora')`
})
afterEach(() => {
  config.portaGenericaFechada = fechada
})
afterAll(async () => {
  await app.close()
})

const MUDANCAS: [string, unknown][] = [
  ['pode_aprovar', ['u7']], ['argumentos_hash', 'outro'], ['status', 'aprovado'], ['decidido_por', 'u3'], ['decidido_em', '2026-12-01T00:00:00Z'], ['tipo', 'orcamento'],
  ['execucao_id', 'ex-de-outro'], ['ferramenta', 'cliente.encerrar'], ['pedido_por_id', 'u7'], ['pedido_por_tipo', 'usuario'], ['usuario_dono_id', 'u7'],
]

describe('cartão de aprovação', () => {
  it.each([false, true])('por `linhas`, nenhum campo do pedido nem da decisão muda (porta fechada: %s)', async (fechar) => {
    config.portaGenericaFechada = fechar
    for (const id of [SIMPLES, COM_ACAO])
      for (const t of [lucas, dono]) {
        const antes = await linhaDe('cartao_aprovacao', id)
        const mudancas: [string, unknown][] = id === COM_ACAO ? [...MUDANCAS, ['argumentos', { valor: 9 }], ['resumo_humano', 'Outra coisa']] : MUDANCAS
        for (const [campo, valor] of mudancas) {
          const r = await linhas(t, [{ tabela: 'cartao_aprovacao', linha: { id, [campo]: valor } }])
          const codigos = fechar ? ['USE_FERRAMENTA_TIPADA'] : ['IMUTAVEL', 'NEGADO', 'REGRA_DE_NEGOCIO']
          expect(codigos, `${id}.${campo}: ${JSON.stringify(r.corpo)}`).toContain(r.corpo.codigo)
        }
        expect(await linhaDe('cartao_aprovacao', id)).toEqual(antes)
      }
  })

  it('por `/v1/operacoes` e pela ferramenta tipada, também não', async () => {
    const antes = await linhaDe('cartao_aprovacao', SIMPLES)
    expect((await op(lucas, 'cartoes.decidir', SIMPLES, 'aprovado')).corpo.codigo).toBe('NEGADO')
    expect((await op(lucas, 'cartoes.decidir', COM_ACAO, 'aprovado')).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await op(lucas, 'cartoes.atualizar', SIMPLES, { status: 'aprovado' })).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await op(lucas, 'cartoes.reverter', { ...antes, status: 'aprovado' })).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await op(lucas, 'cartoes.desfazerCriacao', SIMPLES)).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    for (const [campo, valor] of MUDANCAS) {
      const r = await ferramenta(app, dono, 'cartao.atualizar', { cartao_id: SIMPLES, campos: { [campo]: valor } })
      // O contrato só aceita argumentos, comentário e extras: a recusa tem de ser do campo, não do formato.
      expect([r.corpo.codigo, JSON.stringify(r.corpo).includes(campo)], `${campo}: ${JSON.stringify(r.corpo)}`).toEqual(['ENTRADA_INVALIDA', true])
    }
    for (const campos of [{ argumentos: { valor: 9 } }, { extras: { argumentos_tela: [] } }])
      expect(['IMUTAVEL', 'REGRA_DE_NEGOCIO'], JSON.stringify(campos)).toContain((await ferramenta(app, dono, 'cartao.atualizar', { cartao_id: COM_ACAO, campos })).corpo.codigo)
    expect((await linhaDe('cartao_aprovacao', COM_ACAO)).extras).toBeNull()
    expect(await linhaDe('cartao_aprovacao', SIMPLES)).toEqual(antes)
  })

  it('reescrever o comando e o hash de um cartão pendente, para o Administrador aprovar outra coisa: recusado para todo ator', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    const antes = await linhaDe('cartao_aprovacao', COM_ACAO)
    const troca = { argumentos: { valor: 999 }, argumentos_hash: 'hash-novo-certo' }
    const falso = { id: 'ca-teste-ator', ferramenta: 'tarefa.criar', argumentos: {}, resumo_humano: 'Falso', pedido_por_tipo: 'usuario', pode_aprovar: ['u1'], status: 'aprovado', decidido_por: 'u1', decidido_em: '2026-12-01T00:00:00Z', argumentos_hash: 'x' }
    const atores: [string, string, string?][] = [['colaborador', lucas], ['cliente', cliente], ['integrante', dono, 'i-fiscal']]
    for (const [quem, token, integrante] of atores)
      for (const linha of [{ id: COM_ACAO, ...troca }, falso]) {
        const r = await operacao(app, token, { tipo: 'linhas', gravar: [{ tabela: 'cartao_aprovacao', linha }], remover: [] }, integrante ? { integrante } : {})
        expect(['IMUTAVEL', 'NEGADO', 'REGRA_DE_NEGOCIO'], `${quem}: ${JSON.stringify(r.corpo)}`).toContain(r.corpo.codigo)
      }
    expect(await linhaDe('cartao_aprovacao', COM_ACAO)).toEqual(antes)
    expect(await linhaDe('cartao_aprovacao', 'ca-teste-ator')).toBeUndefined()
  })

  it('o cartão simulado da tela segue editável antes de decidir (tarefas/cartoes.ts); o que guarda ação, só pela decisão', async () => {
    const id = 'ca-teste-rascunho'
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras) values (${ESC}, ${id}, 'aprovacao.decidir', '{"valor":"10"}', 'Simulado', 'integrante', 'i-fiscal', '{u3}', 'pendente', '{"setor":"dp"}')`
    const editou = await ferramenta(app, dono, 'cartao.atualizar', { cartao_id: id, campos: { extras: { setor: 'dp', argumentos_editados: { valor: '12' } } } })
    expect(editou.status, JSON.stringify(editou.corpo)).toBe(200)
    expect((await op(dono, 'cartoes.decidir', id, 'editado_e_aprovado')).status).toBe(200)
    expect(await linhaDe('cartao_aprovacao', id)).toMatchObject({ status: 'editado_e_aprovado', decidido_por: 'u3', extras: { argumentos_editados: { valor: '12' } } })
  })

  it('não nasce decidido nem com ação guardada, e não se apaga', async () => {
    const novo = { ferramenta: 'tarefa.criar', argumentos: {}, resumo_humano: 'Falso', pedido_por_tipo: 'usuario', pode_aprovar: ['u7'], status: 'pendente' }
    for (const extra of [{ status: 'aprovado' }, { argumentos_hash: 'x' }, { execucao_id: 'ex-1' }, { tipo: 'memoria' }, { tipo: 'orcamento' }, { extras: { mcp_aberto: true } }])
      expect((await linhas(lucas, [{ tabela: 'cartao_aprovacao', linha: { id: 'ca-teste-falso', ...novo, ...extra } }])).corpo.codigo, JSON.stringify(extra)).toBe('IMUTAVEL')
    expect((await linhas(dono, [], [{ tabela: 'cartao_aprovacao', id: SIMPLES }])).corpo.codigo).toBe('EXCLUSAO_PROIBIDA')
    // Pela ferramenta tipada também: ela aceita `tipo` e `extras`.
    for (const extra of [{ tipo: 'orcamento' }, { extras: { mcp_aberto: true } }])
      expect((await ferramenta(app, lucas, 'cartao.criar', { id: 'ca-teste-falso', ...novo, ...extra })).corpo.codigo, JSON.stringify(extra)).toBe('IMUTAVEL')
    config.portaGenericaFechada = true
    expect((await ferramenta(app, lucas, 'cartao.criar', { id: 'ca-teste-falso', ...novo })).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect(await linhaDe('cartao_aprovacao', 'ca-teste-falso')).toBeUndefined()
  })

  it('o banco recusa por conta própria, fora do executor', async () => {
    const mudar = (id: string, campo: string, valor: unknown) => banco().begin(async (tx) => {
      await tx`select set_config('heild.cartao', 'fechado', true)`
      await tx`update cartao_aprovacao set ${tx({ [campo]: valor } as never)} where escritorio_id = ${ESC} and id = ${id}`
    })
    for (const [campo, valor] of MUDANCAS.filter(([c]) => c !== 'pode_aprovar')) await expect(mudar(SIMPLES, campo, valor), campo).rejects.toThrow(/cartão/)
    await expect(mudar(COM_ACAO, 'pode_aprovar', ['u7'])).rejects.toThrow(/guarda uma ação/)
    const trocar = (fechado: string) => banco().begin(async (tx) => {
      await tx`select set_config('heild.cartao', ${fechado}, true)`
      await tx`update cartao_aprovacao set argumentos = '{"valor":999}', argumentos_hash = 'hash-novo-certo' where escritorio_id = ${ESC} and id = ${COM_ACAO}`
    })
    await expect(trocar('fechado')).rejects.toThrow(/guarda uma ação/)
    const nascer = (status: string, hash: string | null) => banco().begin(async (tx) => {
      await tx`select set_config('heild.cartao', 'fechado', true)`
      await tx`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, status, argumentos_hash) values (${ESC}, 'ca-teste-nascer', 'x', 'x', 'usuario', ${status}, ${hash})`
    })
    await expect(nascer('aprovado', null)).rejects.toThrow(/nasce pendente/)
    await expect(nascer('pendente', 'x')).rejects.toThrow(/nasce pendente/)
  })

  it('quem pode decide, com o próprio nome', async () => {
    const r = await op(dono, 'cartoes.decidir', SIMPLES, 'aprovado', { comentario: 'ok' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await linhaDe('cartao_aprovacao', SIMPLES)).toMatchObject({ status: 'aprovado', decidido_por: 'u3' })
  })
})

describe('aviso', () => {
  it('ninguém lê, marca nem apaga o de outra pessoa', async () => {
    const antes = await linhaDe('notificacao', DELA)
    for (const usuario_id of ['u3', 'u7']) {
      expect((await ferramenta(app, lucas, 'notificacao.ler', { notificacao_id: DELA, usuario_id })).corpo.codigo, usuario_id).toBe('NEGADO')
      expect((await ferramenta(app, lucas, 'notificacao.ler_todas', { usuario_id, notificacao_ids: [DELA] })).corpo.codigo, usuario_id).toBe('NEGADO')
    }
    expect((await linhas(lucas, [], [{ tabela: 'notificacao', id: DELA }])).corpo.codigo).toBe('NEGADO')
    for (const linha of [{ lida_por: ['u3'] }, { titulo: 'Trocado' }, { destinatario_ids: ['u7'] }])
      expect(['USE_FERRAMENTA_TIPADA', 'NEGADO'], JSON.stringify(linha)).toContain((await linhas(lucas, [{ tabela: 'notificacao', linha: { id: DELA, ...linha } }])).corpo.codigo)
    expect(await linhaDe('notificacao', DELA)).toEqual(antes)
  })

  it('a própria pessoa lê e apaga o dela, menos o de sistema', async () => {
    expect((await ferramenta(app, dono, 'notificacao.ler', { notificacao_id: DELA, usuario_id: 'u3' })).status).toBe(200)
    expect((await linhaDe('notificacao', DELA)).lida_por).toEqual(['u3'])
    expect((await linhas(dono, [], [{ tabela: 'notificacao', id: SEGURANCA }])).corpo.codigo).toBe('NEGADO')
    expect((await linhas(dono, [], [{ tabela: 'notificacao', id: DELA }])).status).toBe(200)
    expect(await linhaDe('notificacao', DELA)).toBeUndefined()
  })
})
