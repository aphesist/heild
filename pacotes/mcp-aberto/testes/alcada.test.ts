import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O MCP não é atalho para alçada. Hoje `autorizar` nunca pede a aprovação de outra pessoa quando
 * quem age é uma pessoa; aqui a regra é ligada por fora, no próprio `autorizar`, para provar que a
 * decisão de quem ligou o assistente vale como pedir pela tela, e não como a aprovação que falta.
 */
const regra = vi.hoisted(() => ({ exigem: new Set<string>() }))
vi.mock('@/nucleo/permissoes/autorizar', async (original) => {
  const m = await original<typeof import('@/nucleo/permissoes/autorizar')>()
  return {
    ...m,
    autorizar: (...a: Parameters<typeof m.autorizar>) => {
      const d = m.autorizar(...a)
      return d.permitido && a[0].ator.tipo === 'pessoa' && regra.exigem.has(a[1]) ? { permitido: true, nivel: d.nivel, aprovacao: true, motivo: 'Outra pessoa precisa aprovar.' } : d
    },
  }
})

/** As contas ativas da semente. */
const contas = ['u1', 'u2', 'u3', 'u4', 'u7', 'u8', 'u9']
const { autorizar } = await import('@heild/dominio')
const { procedimentosDosIntegrantes } = await import('@heild/integrantes')
const { api, banco, chamar, chamarApi, conectar, ligar, nomes, sessao } = await import('./ajuda.ts')
const { catalogoAberto } = await import('../src/ferramentas.ts')
const { carregarPerfil } = await import('../../../servidor/src/auth/sessao.ts')
const { noEscritorio, sqlApi } = await import('../../../servidor/src/banco/pg.ts')

const app = api()
beforeAll(() => ligar(app))
beforeEach(() => regra.exigem.clear())
afterAll(() => app.close())

const tarefa = async () => (await banco()`select * from tarefa where escritorio_id = 'esc-andrade' and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`)[0]
const cartao = async (id: string) => (await banco()`select * from cartao_aprovacao where id = ${id} and escritorio_id = 'esc-andrade'`)[0]
const decidir = async (u: string, cartao_id: string, mais = {}) => chamarApi(app, await sessao(app, u), 'POST', '/v1/ferramentas/aprovacao.decidir', { cartao_id, decisao: 'aprovado', ...mais })

describe('a decisão de quem autorizou equivale a ela mesma pedir', () => {
  it('a regra pede outra pessoa: nada executa, e nasce o mesmo cartão que o pedido pela tela criaria', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const t = await tarefa()
    regra.exigem.add('tarefa.atualizar')
    const entrada = { tarefa_id: t.id, campos: { titulo: 'Pede alçada' } }

    // Pela tela, o pedido vira cartão.
    const tela = await chamarApi(app, await sessao(app, 'u3'), 'POST', '/v1/ferramentas/tarefa.atualizar', entrada)
    expect(tela.status, JSON.stringify(tela.corpo)).toBe(202)

    // Pelo MCP: a pessoa pode pedir, então pode propor. A decisão dela não executa.
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', entrada)
    expect(p.corpo.resultado, p.texto).toBe('aguardando_aprovacao')
    const r = await decidir('u3', p.corpo.cartao_id)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados).toMatchObject({ status: 'aprovado', executado: null, aguardando_aprovacao: expect.any(String) })
    expect(r.corpo.cartoes).toEqual([expect.objectContaining({ cartao_id: r.corpo.dados.aguardando_aprovacao, ferramenta: 'tarefa.atualizar' })])
    expect((await tarefa()).titulo).toBe(t.titulo)

    const [daTela, doMcp] = [await cartao(tela.corpo.cartao_id), await cartao(r.corpo.dados.aguardando_aprovacao)]
    for (const k of ['ferramenta', 'pedido_por_tipo', 'pedido_por_id', 'usuario_dono_id', 'pode_aprovar', 'status', 'resumo_humano']) expect(doMcp[k], k).toEqual(daTela[k])
    expect(doMcp.argumentos.comando).toEqual(daTela.argumentos.comando)
    // O cartão novo não é mais proposta de fora: quem autorizou o assistente não o decide.
    expect(doMcp.extras?.mcp_aberto).toBeUndefined()
    expect((await decidir('u3', String(doMcp.id))).status).toBe(403)

    // Clicar de novo devolve a mesma resposta, sem outro cartão e sem executar.
    expect((await decidir('u3', p.corpo.cartao_id)).corpo.dados.aguardando_aprovacao).toBe(doMcp.id)
    expect((await tarefa()).titulo).toBe(t.titulo)
  })

  it('de ponta a ponta: proposta, a dona aprova, nasce o segundo cartão com aprovador, ele decide e executa', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const t = await tarefa()
    regra.exigem.add('tarefa.atualizar')
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo: 'Com duas aprovações' } })
    const r = await decidir('u3', p.corpo.cartao_id)
    const segundo = await cartao(r.corpo.dados.aguardando_aprovacao)
    // Quem pode: o Administrador (ninguém mais gere o DP). Nunca quem pediu, nunca vazio.
    expect(segundo).toMatchObject({ pedido_por_tipo: 'usuario', pedido_por_id: 'u3', usuario_dono_id: null, pode_aprovar: ['u1'], status: 'pendente' })
    for (const u of ['u2', 'u3', 'u4']) expect((await decidir(u, String(segundo.id))).corpo.codigo, u).toBe('NEGADO')
    expect((await tarefa()).titulo).toBe(t.titulo)
    const fim = await decidir('u1', String(segundo.id))
    expect(fim.status, JSON.stringify(fim.corpo)).toBe(200)
    expect((await tarefa()).titulo).toBe('Com duas aprovações')
    // Roda como quem pediu; quem aprovou fica na decisão.
    const ev = await banco()`select ator_id, nome from evento where escritorio_id = 'esc-andrade' and aprovacao_id = ${segundo.id} order by seq`
    expect(ev.map((x) => [x.ator_id, x.nome])).toEqual([['u3', 'tarefa.atualizar'], ['u1', 'aprovacao.decidir']])
    await banco()`update tarefa set titulo = ${t.titulo} where id = ${t.id} and escritorio_id = 'esc-andrade'`
  })

  it('ninguém pode dar a outra aprovação: a decisão é recusada com o motivo, e a proposta segue pendente', async () => {
    // No DP só a Administradora aprova, e é dela o assistente.
    const c = await conectar(app, { usuario: 'u1' })
    const t = await tarefa()
    regra.exigem.add('tarefa.atualizar')
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo: 'Sem aprovador' } })
    const r = await decidir('u1', p.corpo.cartao_id)
    expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'SEM_APROVADOR'])
    expect((await cartao(p.corpo.cartao_id)).status).toBe('pendente')
    expect((await tarefa()).titulo).toBe(t.titulo)
  })

  it('editar antes de aprovar também não passa por cima da regra', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const t = await tarefa()
    regra.exigem.add('tarefa.atualizar')
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo: 'Como o assistente escreveu' } })
    const r = await decidir('u3', p.corpo.cartao_id, { decisao: 'editado_e_aprovado', argumentos_editados: { campos: { titulo: 'Como a pessoa corrigiu' } } })
    expect(r.corpo.dados).toMatchObject({ status: 'editado_e_aprovado', executado: null })
    const novo = await cartao(r.corpo.dados.aguardando_aprovacao)
    expect(JSON.stringify(novo.argumentos.comando)).toContain('Como a pessoa corrigiu')
    expect((await tarefa()).titulo).toBe(t.titulo)
  })

  it('a regra passou a valer depois da proposta: vale a do momento da decisão', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const t = await tarefa()
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo: 'Regra nova' } })
    regra.exigem.add('tarefa.atualizar')
    expect((await decidir('u3', p.corpo.cartao_id)).corpo.dados.executado).toBeNull()
    expect((await tarefa()).titulo).toBe(t.titulo)
  })

  it('o registro mudou e a regra pede outra pessoa: a proposta volta primeiro para quem autorizou', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const t = await tarefa()
    regra.exigem.add('tarefa.atualizar')
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo: 'Mudou no meio' } })
    await banco()`update tarefa set descricao = 'mudou no meio' where id = ${t.id} and escritorio_id = 'esc-andrade'`
    const r = await decidir('u3', p.corpo.cartao_id)
    expect(r.status).toBe(409)
    expect((await cartao(r.corpo.detalhes.cartao_novo)).extras.mcp_aberto.conexao_id).toBe(c.id)
    expect((await tarefa()).titulo).toBe(t.titulo)
  })

  it('a pessoa perdeu a permissão depois de propor: a decisão dela não executa', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const t = await tarefa()
    const p = await chamar(app, c.acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo: 'Sem setor' } })
    const vinculos = await banco()`delete from vinculo_setor where escritorio_id = 'esc-andrade' and usuario_id = 'u3' and setor_id = 'dp' returning *`
    try {
      expect(vinculos).toHaveLength(1)
      expect((await decidir('u3', p.corpo.cartao_id)).status).toBe(403)
      expect((await tarefa()).titulo).toBe(t.titulo)
    } finally {
      await banco()`insert into vinculo_setor ${banco()(vinculos)}`
    }
  })
})

describe('só o que a pessoa poderia pedir', () => {
  it('para cada pessoa da equipe, toda proposta oferecida é permitida a ela em algum setor da conexão', async () => {
    for (const u of contas) {
      const c = await conectar(app, { usuario: u })
      const perfil = await noEscritorio(sqlApi(), { sub: u, escritorio_id: 'esc-andrade' }, (tx) => carregarPerfil(tx, u))
      const ctx = { ator: { tipo: 'pessoa' as const, perfil: perfil! }, origem: 'tela' as const }
      const setores = [null, ...perfil!.vinculos.map((v) => v.setor), ...(perfil!.papel === 'administrador' ? ['dp', 'fiscal', 'contabil', 'societario', 'gestao_atendimento'] : [])]
      const oferecidas = (await nomes(app, c.acesso)).filter((n) => n.startsWith('propor_'))
      expect(oferecidas.length, u).toBeGreaterThan(0)
      for (const n of oferecidas) {
        const nome = catalogoAberto().get(n)!.escrita!.nome
        const processo = procedimentosDosIntegrantes.find((x) => x.operacao === nome)
        if (processo) expect(setores, `${u} ${n}`).toContain(processo.setor)
        else expect(setores.some((s) => autorizar(ctx, nome, s ? { setor_id: s } : {}).permitido), `${u} ${n}`).toBe(true)
      }
    }
  })

  it('perdeu o setor: o processo dele some da lista e a chamada não existe', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    expect(await nomes(app, c.acesso)).toContain('propor_dp_evento_classificar_e_lancar')
    const vinculos = await banco()`delete from vinculo_setor where escritorio_id = 'esc-andrade' and usuario_id = 'u3' and setor_id = 'dp' returning *`
    try {
      expect(await nomes(app, c.acesso)).not.toContain('propor_dp_evento_classificar_e_lancar')
      expect((await chamar(app, c.acesso, 'propor_dp_evento_classificar_e_lancar', {})).corpo.codigo).toBe('FERRAMENTA_DESCONHECIDA')
    } finally {
      await banco()`insert into vinculo_setor ${banco()(vinculos)}`
    }
  })
})
