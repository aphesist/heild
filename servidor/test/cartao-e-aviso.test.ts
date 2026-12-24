import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { carregarPerfil } from '../src/auth/sessao.ts'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { cancelarCartao, naDecisaoDoCartao } from '../src/executor/cartao.ts'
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

  it('nem na decisão os argumentos e o hash mudam: a correção fica à parte', async () => {
    const mudar = (campos: object) =>
      banco().begin(async (tx) => {
        await tx`select set_config('heild.cartao', 'decisao', true)`
        await tx`update cartao_aprovacao set status = 'editado_e_aprovado', decidido_por = 'u3', decidido_em = now() where escritorio_id = ${ESC} and id = ${COM_ACAO}`
        await tx`update cartao_aprovacao set ${tx(campos as Record<string, never>)} where escritorio_id = ${ESC} and id = ${COM_ACAO}`
      })
    for (const campos of [{ argumentos: { valor: 999 }, argumentos_hash: 'novo' }, { argumentos: { valor: 999 } }, { argumentos_hash: 'novo' }])
      await expect(mudar(campos), JSON.stringify(campos)).rejects.toMatchObject({ code: '42501' })
    expect((await linhaDe('cartao_aprovacao', COM_ACAO)).status).toBe('pendente')
  })

  it('a correção do cartão da tela vai numa chamada só, com a decisão, e o pedido original fica (tarefas/cartoes.ts)', async () => {
    const id = 'ca-teste-rascunho'
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras) values (${ESC}, ${id}, 'aprovacao.decidir', '{"valor":"10"}', 'Simulado', 'integrante', 'i-fiscal', '{u3}', 'pendente', '{"setor":"dp"}')`
    const decidir = (d: object) => ferramenta(app, dono, 'aprovacao.decidir', { cartao_id: id, decisao: 'editado_e_aprovado', ...d })
    for (const d of [{}, { argumentos_editados: {} }, { argumentos_editados: { conta: '9' } }]) {
      const r = await decidir(d)
      expect([r.status, r.corpo.codigo], JSON.stringify(d)).toEqual([400, 'ENTRADA_INVALIDA'])
    }
    expect((await linhaDe('cartao_aprovacao', id)).status).toBe('pendente')
    // Vale também fora da demonstração, com a porta genérica fechada.
    config.portaGenericaFechada = true
    const r = await decidir({ argumentos_editados: { valor: '12' } })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await linhaDe('cartao_aprovacao', id)).toMatchObject({ status: 'editado_e_aprovado', decidido_por: 'u3', argumentos: { valor: '10' }, extras: { argumentos_editados: { valor: '12' } } })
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

  it('nem o integrante nem a pessoa do cliente comentam ou corrigem um cartão que não é deles', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    const antes = await linhaDe('cartao_aprovacao', SIMPLES)
    const deQuem: [string, string, object][] = [['cliente', cliente, {}], ['integrante de outro setor', lucas, { integrante: 'i-notas' }]]
    for (const [quem, token, o] of deQuem)
      for (const campos of [{ comentario: 'x' }, { argumentos: { valor: 2 } }, { extras: { setor: 'fiscal' } }]) {
        const r = await ferramenta(app, token, 'cartao.atualizar', { cartao_id: SIMPLES, campos }, o)
        expect([r.status, r.corpo.codigo], `${quem} ${JSON.stringify(campos)}`).toEqual([403, 'NEGADO'])
      }
    expect(await linhaDe('cartao_aprovacao', SIMPLES)).toEqual(antes)
  })

  it('expirado ou vencido, ninguém decide, mesmo sem ação guardada', async () => {
    const criar = (id: string, expira: string | null) => banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, pode_aprovar, status, expira_em) values (${ESC}, ${id}, 'aprovacao.decidir', 'Vencido', 'integrante', '{u3}', 'pendente', ${expira})`
    await criar('ca-teste-expirado', null)
    await banco().begin(async (tx) => {
      await tx`select set_config('heild.cartao', 'decisao', true)`
      await tx`update cartao_aprovacao set status = 'expirado' where escritorio_id = ${ESC} and id = 'ca-teste-expirado'`
    })
    const r = await ferramenta(app, dono, 'aprovacao.decidir', { cartao_id: 'ca-teste-expirado', decisao: 'aprovado' })
    expect([r.status, r.corpo.codigo]).toEqual([422, 'JA_DECIDIDO'])
    expect((await linhaDe('cartao_aprovacao', 'ca-teste-expirado')).status).toBe('expirado')
    await criar('ca-teste-vencido', '2026-12-01T00:00:00Z')
    config.portaGenericaFechada = true
    const v = await ferramenta(app, dono, 'aprovacao.decidir', { cartao_id: 'ca-teste-vencido', decisao: 'aprovado' })
    expect([v.status, v.corpo.codigo, v.corpo.campo]).toEqual([422, 'REGRA_DE_NEGOCIO', 'cartao_aprovacao.expira_em'])
    expect((await linhaDe('cartao_aprovacao', 'ca-teste-vencido')).status).toBe('pendente')
  })

  it('quem pediu não decide o próprio pedido, mesmo na lista; o que ela só confirma, sim', async () => {
    const criar = (id: string, extras: object) => banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras) values (${ESC}, ${id}, 'aprovacao.decidir', 'Meu pedido', 'usuario', 'u3', '{u3,u1}', 'pendente', ${banco().json(extras as never)})`
    await criar('ca-teste-proprio', {})
    await criar('ca-teste-confirma', { mcp_aberto: { concessao: 'x' } })
    const decidir = (id: string) => ferramenta(app, dono, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    const r = await decidir('ca-teste-proprio')
    expect([r.status, r.corpo.codigo]).toEqual([403, 'NEGADO'])
    expect(r.corpo.mensagem).toMatch(/Quem pediu não decide/)
    // E não se finge de proposta de assistente para escapar da regra.
    const marca = await ferramenta(app, dono, 'cartao.atualizar', { cartao_id: 'ca-teste-proprio', campos: { extras: { mcp_aberto: true } } })
    expect([marca.corpo.codigo, marca.corpo.campo]).toEqual(['IMUTAVEL', 'cartao_aprovacao.extras.mcp_aberto'])
    expect((await decidir('ca-teste-confirma')).status).toBe(200)
  })

  it('sem o motor ligado, o cartão de execução ou de memória não se decide: indisponível, e segue pendente', async () => {
    for (const [id, execucao, tipo] of [['ca-teste-execucao', 'ex-1', 'aprovacao'], ['ca-teste-memoria', null, 'memoria']] as const) {
      await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, pode_aprovar, status, execucao_id, tipo, argumentos_hash) values (${ESC}, ${id}, 'x', 'Do motor', 'integrante', '{u3}', 'pendente', ${execucao}, ${tipo}, 'h')`
      const r = await ferramenta(app, dono, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
      expect([r.status, r.corpo.codigo], id).toEqual([503, 'SERVICO_INDISPONIVEL'])
      expect((await linhaDe('cartao_aprovacao', id)).status).toBe('pendente')
    }
  })

  it('cancelar: só o sistema ou quem pediu, com motivo, e o cartão fica', async () => {
    const id = 'ca-teste-cancelar'
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, argumentos_hash) values (${ESC}, ${id}, 'cobranca.cancelar', '{"cliente_id":"c1"}', 'Cancelar a cobrança', 'integrante', 'i-financeiro', '{u1}', 'pendente', 'h')`
    const eventos: Record<string, unknown>[] = []
    const gravar = async (_tx: unknown, _ctx: unknown, e: object) => (eventos.push(e as Record<string, unknown>), 'ev-1')
    const cancelar = (ator: object, motivo = 'A cobrança foi paga.') =>
      noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, (tx) => cancelarCartao(tx, { gravar } as never, { escritorio_id: ESC, origem: 'job', ator } as never, { cartao_id: id, motivo }))
    const u1 = await noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, (tx) => carregarPerfil(tx, 'u1'))
    for (const ator of [{ tipo: 'pessoa', perfil: u1 }, { tipo: 'integrante', id: 'i-fiscal' }, { tipo: 'pessoa_cliente', nome: 'X', cliente_id: 'c1' }]) await expect(cancelar(ator), JSON.stringify(ator).slice(0, 60)).rejects.toThrow(/Só o sistema ou quem pediu/)
    await expect(cancelar({ tipo: 'sistema' }, ' ')).rejects.toThrow(/exige o motivo/)
    expect(eventos).toEqual([])
    await cancelar({ tipo: 'sistema' })
    expect(await linhaDe('cartao_aprovacao', id)).toMatchObject({ status: 'cancelado', comentario: 'A cobrança foi paga.', decidido_por: null, resumo_humano: 'Cancelar a cobrança' })
    expect(eventos).toMatchObject([{ nome: 'aprovacao.cancelar', ferramenta: 'cobranca.cancelar', aprovacao_id: id, cliente_id: 'c1' }])
    await expect(cancelar({ tipo: 'sistema' })).rejects.toThrow(/já está cancelado/)
    const r = await ferramenta(app, await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' }), 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    expect(r.corpo.codigo).toBe('JA_DECIDIDO')
  })

  it('o banco recusa por conta própria, sem marca nenhuma: o caminho que esquecer da regra não passa', async () => {
    const mudar = (id: string, mudanca: object) => banco()`update cartao_aprovacao set ${banco()(mudanca as never)} where escritorio_id = ${ESC} and id = ${id}`
    for (const [campo, valor] of MUDANCAS.filter(([c]) => c !== 'pode_aprovar')) await expect(mudar(SIMPLES, { [campo]: valor }), campo).rejects.toThrow(/cartão/)
    // O comando e o hash trocados juntos: tudo confere, e mesmo assim não é o que foi pedido.
    await expect(mudar(COM_ACAO, { argumentos: { valor: 999 }, argumentos_hash: 'hash-novo-certo' })).rejects.toThrow(/guarda uma ação/)
    for (const m of [{ resumo_humano: 'Outra coisa' }, { opcoes: [1] }, { expira_em: '2027-01-01T00:00:00Z' }, { pode_aprovar: ['u7'] }, { arquivado_em: '2026-12-01T00:00:00Z' }]) await expect(mudar(COM_ACAO, m), JSON.stringify(m)).rejects.toThrow(/guarda uma ação/)
    // A prévia é o que a pessoa lê, e não está na assinatura: também não muda enquanto pendente, nem com a marca.
    for (const marca of ['', 'decisao'])
      await expect(
        banco().begin(async (tx) => {
          await tx`select set_config('heild.cartao', ${marca}, true)`
          await tx`update cartao_aprovacao set extras = '{"previa":"outra"}' where escritorio_id = ${ESC} and id = ${COM_ACAO}`
        }),
        `extras com a marca "${marca}"`,
      ).rejects.toThrow(/prévia/)
    // Só o aviso de conexão revogada entra na prévia, e sem levar mais nada junto.
    const previa = { argumentos_tela: [{ rotulo: 'Cliente', valor: 'Padaria' }], mcp_aberto: { conexao_id: 'cx' } }
    const aviso = { rotulo: 'Atenção', valor: 'Conexão revogada em 23/12/2026; peça de novo ao assistente depois de reconectar. Só dá para recusar.' }
    const revogada = { conexao_id: 'cx', conexao_revogada_em: '2026-12-23T12:00:00.123456+00:00' }
    const com = (linha: object, em: unknown = revogada.conexao_revogada_em) => ({ argumentos_tela: [linha, ...previa.argumentos_tela], mcp_aberto: { conexao_id: 'cx', conexao_revogada_em: em } })
    const comPrevia = async (nova: object) =>
      banco().begin(async (tx) => {
        await tx`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras) values (${ESC}, 'ca-teste-previa', 'cliente.criar', '{}', 'h', 'x', 'usuario', 'u1', ${['u1']}, 'pendente', ${tx.json(previa)})`
        await tx`update cartao_aprovacao set extras = ${tx.json(nova as never)} where escritorio_id = ${ESC} and id = 'ca-teste-previa'`
        throw new Error('passou')
      })
    await expect(comPrevia({ argumentos_tela: [aviso, ...previa.argumentos_tela], mcp_aberto: revogada })).rejects.toThrow('passou')
    for (const nova of [
      { argumentos_tela: [aviso, { rotulo: 'Cliente', valor: 'Outro' }], mcp_aberto: revogada },
      { argumentos_tela: [aviso], mcp_aberto: revogada },
      { argumentos_tela: [{ rotulo: 'Cliente', valor: 'Outro' }, ...previa.argumentos_tela], mcp_aberto: revogada },
      { argumentos_tela: [aviso, ...previa.argumentos_tela], mcp_aberto: { ...revogada, conexao_id: 'outra' } },
      { argumentos_tela: [aviso, ...previa.argumentos_tela], mcp_aberto: previa.mcp_aberto },
      com({ ...aviso, valor: 'Conexão revogada em 23/12/2026 e já religada: pode aprovar com segurança.' }),
      com({ ...aviso, valor: `${aviso.valor} Ou aprove.` }),
      com({ ...aviso, valor: aviso.valor.replace('23/12', '22/12') }),
      com({ ...aviso, campo: 'valor', editavel: true }),
      com(aviso, { em: 'x' }),
      com(aviso, null),
      { ...com(aviso), outra: 1 },
    ])
      await expect(comPrevia(nova), JSON.stringify(nova)).rejects.toThrow(/prévia/)
    await expect(comPrevia(com(aviso, 'ontem'))).rejects.not.toThrow('passou')
    // Nem marcada como decisão o pedido muda enquanto está pendente.
    await expect(
      banco().begin(async (tx) => {
        await tx`select set_config('heild.cartao', 'decisao', true)`
        await tx`update cartao_aprovacao set argumentos = '{"valor":999}', argumentos_hash = 'hash-novo-certo' where escritorio_id = ${ESC} and id = ${COM_ACAO}`
      }),
    ).rejects.toThrow(/guarda uma ação/)
    await expect(banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, status, decidido_por, decidido_em) values (${ESC}, 'ca-teste-nascer', 'x', 'x', 'usuario', 'aprovado', 'u1', now())`).rejects.toThrow(/nasce pendente/)
    await expect(banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, status, decidido_por) values (${ESC}, 'ca-teste-nascer', 'x', 'x', 'usuario', 'pendente', 'u1')`).rejects.toThrow(/nasce pendente/)
    // O papel da API não apaga nem com a marca da restauração, que qualquer sessão escreve.
    await expect(
      noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, async (tx) => {
        await tx`select set_config('heild.restaurando', 'sim', true)`
        await tx`delete from cartao_aprovacao where id = ${SIMPLES}`
      }),
    ).rejects.toThrow(/não se apaga/)
  })

  it('na escrita do executor fora da decisão, o banco também recusa', async () => {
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
    await expect(nascer('pendente', 'x')).rejects.toThrow(/só nasce no servidor/)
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

describe('a marca da decisão', () => {
  it('volta ao que era também quando a escrita falha', async () => {
    const [marca] = await banco().begin(async (tx) => {
      await naDecisaoDoCartao(tx as never, () => Promise.reject(new Error('caiu no meio'))).catch(() => {})
      return tx`select coalesce(current_setting('heild.cartao', true), '') as agora`
    })
    expect(marca!.agora).toBe('')
  })
})
