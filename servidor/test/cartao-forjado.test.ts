import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashDoComando } from '../src/executor/executor.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * O cartão que guarda uma ação roda como quem ele diz que pediu. Se qualquer conta pudesse criar um,
 * escreveria o próprio nome em "pode aprovar", o do Administrador em "quem pediu", e aprovaria.
 */
const app = api()
const E = 'esc-andrade'
let atendimento: string // Colaborador de outro setor: não mexe na tarefa do DP.
let tarefa: string
let titulo: string
let integrante: string
beforeAll(async () => {
  atendimento = await entrar(app, { escritorio_id: E, usuario_id: 'u4' })
  ;[{ id: tarefa, titulo }] = (await banco()`select id, titulo from tarefa where escritorio_id = ${E} and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`) as unknown as [{ id: string; titulo: string }]
  integrante = String((await banco()`select id from integrante where escritorio_id = ${E} order by id limit 1`)[0]!.id)
})
afterAll(() => app.close())

const comando = () => ({ tipo: 'operacao', operacao: 'tarefas.atualizar', argumentos: [tarefa, { titulo: 'Forjado' }, {}], ids: [] })
const cartao = (id: string, mais: Record<string, unknown>) => ({ id, ferramenta: 'tarefa.atualizar', resumo_humano: 'Forjado', pode_aprovar: ['u4'], status: 'pendente', pedido_por_tipo: 'usuario', pedido_por_id: 'u1', ...mais })
const executavel = () => ({ argumentos: { rotulo: 'tarefa.atualizar', comando: comando(), confiavel: true, alcada: { papel_minimo: 'gestor', fora: [] } }, argumentos_hash: hashDoComando('tarefa.atualizar', comando()) })
const linhas = (linha: Record<string, unknown>) => operacao(app, atendimento, { tipo: 'linhas', gravar: [{ tabela: 'cartao_aprovacao', linha }], remover: [] })

/** Cartão não se apaga: sai da fila, para não pesar nos outros testes. */
const encerrar = (ids: string[]) => banco()`update cartao_aprovacao set status = 'cancelado' where id = any(${ids})`

describe('cartão forjado', () => {
  it('a conta não pode mudar a tarefa pelo caminho normal', async () => {
    expect((await ferramenta(app, atendimento, 'tarefa.atualizar', { tarefa_id: tarefa, campos: { titulo: 'Direto' } })).status).toBe(403)
  })

  it('não se cria cartão que guarda ação, em nome de ninguém e de nenhum tipo', async () => {
    const casos: [string, Record<string, unknown>][] = [
      ['como o Administrador', executavel()],
      ['como integrante do Administrador', { ...executavel(), pedido_por_tipo: 'integrante', pedido_por_id: integrante, usuario_dono_id: 'u1' }],
      ['de uma execução', { execucao_id: 'ex-de-outra', tipo: 'orcamento' }],
      ['de memória do setor', { tipo: 'memoria', argumentos: { texto: 'x' } }],
    ]
    for (const [i, [nome, mais]] of casos.entries()) {
      const r = await linhas(cartao(`forjado-${i}`, mais))
      expect([r.status, r.corpo.codigo], `${nome}: ${JSON.stringify(r.corpo)}`).toEqual([422, 'IMUTAVEL'])
    }
    expect(await banco()`select 1 from cartao_aprovacao where id like 'forjado-%'`).toHaveLength(0)
    expect((await banco()`select titulo from tarefa where escritorio_id = ${E} and id = ${tarefa}`)[0]!.titulo).toBe(titulo)
  })

  it('cartão em nome de uma pessoa, sem a alçada que o executor sempre grava, não executa', async () => {
    const { alcada: _, ...argumentos } = executavel().argumentos
    await banco()`insert into cartao_aprovacao ${banco()({ escritorio_id: E, ...cartao('sem-alcada', { ...executavel(), argumentos }) } as never)}`
    const r = await ferramenta(app, atendimento, 'aprovacao.decidir', { cartao_id: 'sem-alcada', decisao: 'aprovado' })
    expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'REGRA_DE_NEGOCIO'])
    expect(r.corpo.mensagem).toContain('Quem pediu')
    expect((await banco()`select titulo from tarefa where escritorio_id = ${E} and id = ${tarefa}`)[0]!.titulo).toBe(titulo)
    await encerrar(['sem-alcada'])
  })

  it('nem se transforma o cartão comum em um que guarda ação, nem se desvia o que já existe', async () => {
    const inserir = (id: string, mais: Record<string, unknown> = {}) => banco()`insert into cartao_aprovacao ${banco()({ escritorio_id: E, argumentos: {}, ...cartao(id, { pode_aprovar: ['u1'], ...mais }) } as never)}`
    await inserir('comum')
    await inserir('com-acao', executavel())
    const antes = await banco()`select * from cartao_aprovacao where id in ('comum', 'com-acao') order by id`
    for (const [id, mais] of [
      ['comum', executavel()],
      ['comum', { execucao_id: 'ex-de-outra' }],
      ['com-acao', { pode_aprovar: ['u4'] }],
      ['com-acao', { pedido_por_id: 'u2' }],
      ['com-acao', { argumentos_hash: null }],
      ['com-acao', { status: 'aprovado', decidido_por: 'u1', decidido_em: new Date().toISOString() }],
    ] as [string, Record<string, unknown>][]) {
      const r = await linhas({ id, ...mais })
      expect([r.status, r.corpo.codigo], `${id} ${JSON.stringify(mais)}: ${JSON.stringify(r.corpo)}`).toEqual([422, 'IMUTAVEL'])
    }
    expect(await banco()`select * from cartao_aprovacao where id in ('comum', 'com-acao') order by id`).toEqual(antes)
    // O cartão da tela, que não guarda ação, segue como antes.
    expect((await linhas({ id: 'comum', resumo_humano: 'Texto da tela' })).status).toBe(200)
    await encerrar(['comum', 'com-acao'])
  })
})
