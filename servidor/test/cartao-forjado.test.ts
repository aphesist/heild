import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { canonizar, sha256Hex } from '@heild/dominio'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * O cartão que guarda uma ação roda com o poder de quem ele diz que pediu. Se qualquer conta pudesse
 * criar um, escreveria o próprio nome em "pode aprovar", poria a Administradora como dona e aprovaria.
 * Reprodução da BE-MCP: no `backend` 229ca67, a tarefa muda no caso `integrante`.
 */
const app = api()
const E = 'esc-andrade'
let atendimento: string // u4: Colaborador de outro setor, não mexe na tarefa do DP.
let tarefa: string
let titulo: string
beforeAll(async () => {
  atendimento = await entrar(app, { escritorio_id: E, usuario_id: 'u4' })
  ;[{ id: tarefa, titulo }] = (await banco()`select id, titulo from tarefa where escritorio_id = ${E} and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`) as unknown as [{ id: string; titulo: string }]
})
afterAll(() => app.close())

const comando = () => ({ tipo: 'operacao', operacao: 'tarefas.atualizar', argumentos: [tarefa, { titulo: 'Forjado' }, {}], ids: [] })
/** O cartão como quem ataca o monta: tudo certo, com o hash que qualquer um calcula. */
const forjado = (id: string, mais: Record<string, unknown>) => ({
  id, ferramenta: 'tarefa.atualizar', resumo_humano: 'Forjado', pode_aprovar: ['u4'], status: 'pendente',
  argumentos: { rotulo: 'tarefa.atualizar', comando: comando(), confiavel: true, alcada: { papel_minimo: 'gestor', fora: [] } },
  argumentos_hash: sha256Hex(canonizar({ rotulo: 'tarefa.atualizar', comando: comando() })),
  ...mais,
})

describe('cartão forjado', () => {
  it('a conta não muda a tarefa pelo caminho normal', async () => {
    const r = await ferramenta(app, atendimento, 'tarefa.atualizar', { tarefa_id: tarefa, campos: { titulo: 'Direto' } })
    expect([r.status, r.corpo.codigo]).toEqual([403, 'SEM_SETOR'])
  })

  it.each([
    ['integrante', { pedido_por_tipo: 'integrante', pedido_por_id: 'i-atendimento', usuario_dono_id: 'u1' }],
    ['usuario', { pedido_por_tipo: 'usuario', pedido_por_id: 'u1' }],
  ])('como %s da Administradora: o cartão não nasce, e a tarefa não muda', async (nome, mais) => {
    const id = `forjado-${nome}`
    const criou = await operacao(app, atendimento, { tipo: 'linhas', gravar: [{ tabela: 'cartao_aprovacao', linha: forjado(id, mais) }], remover: [] })
    const existe = (await banco()`select 1 from cartao_aprovacao where escritorio_id = ${E} and id = ${id}`).length
    const decidiu = await ferramenta(app, atendimento, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    const [t] = await banco()`select titulo from tarefa where escritorio_id = ${E} and id = ${tarefa}`
    expect({ criou: criou.status, codigo: criou.corpo.codigo, existe, decidiu: decidiu.corpo.codigo, titulo: t!.titulo }).toEqual({ criou: 422, codigo: 'IMUTAVEL', existe: 0, decidiu: 'NAO_ENCONTRADO', titulo })
  })
})
