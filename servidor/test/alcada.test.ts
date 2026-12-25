import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Alçada entre pessoas no caminho comum (executor). Quem pode aprovar sai do `autorizar` (papel,
 * setor, exceção) mais a alçada; quem pediu fica de fora; sem ninguém, a ação é recusada; e tudo
 * é conferido de novo na decisão. A regra que manda pedir outra pessoa é ligada aqui por fora:
 * hoje o `autorizar` só a devolve para integrante.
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
const { ErroAlcada, ferramentaDoCatalogo, motivoParaNaoDecidir, podeAprovar } = await import('@heild/dominio')
const { api, banco, chave, entrar, ferramenta, operacao } = await import('./ajuda.ts')

const { operacoes } = await import('../src/executor/operacoes.ts')

const app = api()
const E = 'esc-andrade'
const token: Record<string, string> = {}
const um = async (q: Promise<unknown>) => ((await q) as Record<string, any>[])[0]!
const cartao = (id: string) => um(banco()`select * from cartao_aprovacao where escritorio_id = ${E} and id = ${id}`)
const tarefa = (id: string) => um(banco()`select * from tarefa where escritorio_id = ${E} and id = ${id}`)
const decidir = (u: string, cartao_id: string, mais = {}) => ferramenta(app, token[u]!, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado', ...mais })
let contabil: string, dp: string

/** Muda a linha, roda e devolve como estava. */
async function com(antes: () => Promise<unknown>, depois: () => Promise<unknown>, f: () => Promise<void>) {
  await antes()
  try {
    await f()
  } finally {
    await depois()
  }
}
/** Uma pessoa pede; volta o cartão (202). */
async function pedir(u: string, tarefa_id: string, campos: Record<string, unknown>) {
  const r = await ferramenta(app, token[u]!, 'tarefa.atualizar', { tarefa_id, campos })
  expect(r.status, JSON.stringify(r.corpo)).toBe(202)
  return cartao(r.corpo.cartao_id)
}

beforeAll(async () => {
  await banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${E}, 'vs-alcada-u3', 'u3', 'contabil', 'execucao', '2026-01-01')`
  for (const u of ['u1', 'u2', 'u3', 'u7']) token[u] = await entrar(app, { escritorio_id: E, usuario_id: u })
  const uma = async (s: string) => (await um(banco()`select id from tarefa where escritorio_id = ${E} and setor_id = ${s} and status = 'a_fazer' order by id limit 1`)).id as string
  ;[contabil, dp] = [await uma('contabil'), await uma('dp')]
})
beforeEach(() => {
  regra.exigem.clear()
  regra.exigem.add('tarefa.atualizar')
})
afterAll(async () => {
  await banco()`delete from vinculo_setor where escritorio_id = ${E} and id = 'vs-alcada-u3'`
  await app.close()
})

describe('quem pode aprovar', () => {
  it('Gestor do setor e Administrador; nunca quem pediu, nem o Gestor de outro setor', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Do contábil' })
    expect(c.pode_aprovar).toEqual(expect.arrayContaining(['u1', 'u2']))
    for (const fora of ['u3', 'u7', 'u8']) expect(c.pode_aprovar).not.toContain(fora)
    expect(c).toMatchObject({ pedido_por_tipo: 'usuario', pedido_por_id: 'u3', status: 'pendente', usuario_dono_id: null })
    const d = await pedir('u3', dp, { titulo: 'Do DP' })
    expect(d.pode_aprovar).toContain('u1')
    expect(d.pode_aprovar).not.toContain('u2')
  })

  it('quem tem alçada também não decide o próprio pedido', async () => {
    const c = await pedir('u2', contabil, { titulo: 'Pedido do Gestor' })
    expect(c.pode_aprovar).toContain('u1')
    expect(c.pode_aprovar).not.toContain('u2')
    expect((await decidir('u2', String(c.id))).status).toBe(403)
  })

  it('ninguém pode aprovar: recusa com o que fazer, sem cartão, e a mesma chave serve depois', async () => {
    const k = chave('sem-aprovador')
    const [antes] = await banco()`select count(*)::int as n from cartao_aprovacao where escritorio_id = ${E}`
    // A única pessoa que pode aprovar no DP é a Administradora, e é ela quem pede.
    const r = await ferramenta(app, token.u1!, 'tarefa.atualizar', { tarefa_id: dp, campos: { titulo: 'Sozinha' } }, { chave: k })
    expect(r.status).toBe(422)
    expect(r.corpo).toMatchObject({ codigo: 'SEM_APROVADOR', detalhes: { papel_minimo: 'gestor', nao_podem: ['u1'] } })
    expect(r.corpo.mensagem).toContain('Dê o papel ou o setor a outra pessoa')
    expect((await banco()`select count(*)::int as n from cartao_aprovacao where escritorio_id = ${E}`)[0]!.n).toBe(antes!.n)
    await com(
      () => banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${E}, 'vs-alcada-u2', 'u2', 'dp', 'gestao', '2026-01-01')`,
      () => banco()`delete from vinculo_setor where escritorio_id = ${E} and id = 'vs-alcada-u2'`,
      async () => {
        const r2 = await ferramenta(app, token.u1!, 'tarefa.atualizar', { tarefa_id: dp, campos: { titulo: 'Sozinha' } }, { chave: k })
        expect(r2.status, JSON.stringify(r2.corpo)).toBe(202)
        expect((await cartao(r2.corpo.cartao_id)).pode_aprovar).toEqual(['u2'])
      },
    )
  })

  it('a regra pura: valor acima da alçada, segregação, exceção e carteira', () => {
    const f = ferramentaDoCatalogo('tarefa.atualizar')
    const p = (papel: 'gestor' | 'administrador' | 'colaborador', mais = {}) => ({ usuario_id: 'x', nome: 'X', papel, vinculos: [{ setor: 'dp', modo: 'gestao' }], excecoes: [], carteira: [], carteira_ligada: false, modulos: ['painel'], ...mais }) as never
    const pode = (perfil: never, papel_minimo: 'gestor' | 'administrador' = 'gestor', fora: string[] = []) => podeAprovar(perfil, f, { setor_id: 'dp', cliente_id: 'c1' }, { papel_minimo, fora })
    expect(pode(p('gestor'))).toBe(true)
    expect(pode(p('gestor'), 'administrador')).toBe(false)
    expect(pode(p('administrador', { vinculos: [] }), 'administrador')).toBe(true)
    expect(pode(p('administrador'), 'gestor', ['x'])).toBe(false)
    expect(pode(p('colaborador'))).toBe(false)
    expect(pode(p('gestor', { vinculos: [{ setor: 'dp', modo: 'execucao' }] }))).toBe(false)
    // Exceção que libera a tela não dá alçada; a que bloqueia, tira.
    expect(pode(p('gestor', { vinculos: [], excecoes: [{ tela: 'aba.dp', efeito: 'liberar' }] }))).toBe(false)
    expect(pode(p('gestor', { excecoes: [{ tela: 'aba.dp', efeito: 'bloquear' }] }))).toBe(false)
    expect(pode(p('gestor', { carteira_ligada: true }))).toBe(false)
    expect(pode(p('gestor', { carteira_ligada: true, carteira: ['c1'] }))).toBe(true)
    expect(pode(p('administrador', { modulos: ['bpo'] }))).toBe(false)
  })
})

describe('quem pediu e a alçada do cartão', () => {
  const ctx = { ator: { tipo: 'pessoa', perfil: { usuario_id: 'x', nome: 'X', papel: 'administrador', vinculos: [], excecoes: [], carteira: [], carteira_ligada: false, modulos: ['painel'] } }, origem: 'ui' } as never
  const c = (mais = {}) => ({ ferramenta: 'cobranca.criar', pode_aprovar: ['x'], pedido_por_tipo: 'usuario', pedido_por_id: 'x', argumentos_hash: 'h', argumentos: { alcada: { papel_minimo: 'gestor', fora: [], quem_pede_decide: true } }, ...mais })
  it('só decide o próprio pedido quando a alçada do servidor diz quem_pede_decide, e ainda assim só na lista e fora de "fora"', () => {
    expect(motivoParaNaoDecidir(ctx, c())).toBeNull()
    for (const x of [{ argumentos: { alcada: { papel_minimo: 'gestor', fora: [] } } }, { argumentos: { alcada: { papel_minimo: 'gestor', fora: [], quem_pede_decide: 'sim' } } }, { argumentos: { alcada: { papel_minimo: 'gestor', fora: ['x'], quem_pede_decide: true } } }, { argumentos: {} }, { argumentos: { alcada: {} } }, { pode_aprovar: ['administrador'] }, { pode_aprovar: [] }, { argumentos_hash: null }]) expect(motivoParaNaoDecidir(ctx, c(x)), JSON.stringify(x)).toMatch(/Quem pediu não decide/)
  })
})

describe('decidir', () => {
  it('aprovar executa uma vez, como quem pediu, e o evento diz quem aprovou', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Aprovada pelo Gestor' })
    const r = await decidir('u2', String(c.id))
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await tarefa(contabil)).titulo).toBe('Aprovada pelo Gestor')
    const ev = await banco()`select ator_id, nome from evento where escritorio_id = ${E} and aprovacao_id = ${c.id} order by seq`
    expect(ev.map((x) => [x.ator_id, x.nome])).toEqual([['u3', 'tarefa.atualizar'], ['u2', 'aprovacao.decidir']])
    expect((await decidir('u2', String(c.id))).corpo.evento_id).toBe(r.corpo.evento_id)
  })

  it('quem aprovaria perdeu o papel ou o setor depois do cartão: não decide, e o cartão espera outra pessoa', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Mudou o papel' })
    await com(
      () => banco()`update usuario set papel = 'colaborador' where escritorio_id = ${E} and id = 'u2'`,
      () => banco()`update usuario set papel = 'gestor' where escritorio_id = ${E} and id = 'u2'`,
      async () => {
        for (const decisao of ['aprovado', 'recusado']) expect((await decidir('u2', String(c.id), { decisao })).status).toBe(403)
      },
    )
    await com(
      () => banco()`update vinculo_setor set modo = 'execucao' where escritorio_id = ${E} and usuario_id = 'u2' and setor_id = 'contabil'`,
      () => banco()`update vinculo_setor set modo = 'gestao' where escritorio_id = ${E} and usuario_id = 'u2' and setor_id = 'contabil'`,
      async () => expect((await decidir('u2', String(c.id))).status).toBe(403),
    )
    expect((await cartao(String(c.id))).status).toBe('pendente')
    expect((await tarefa(contabil)).titulo).not.toBe('Mudou o papel')
    expect((await decidir('u1', String(c.id))).status).toBe(200)
  })

  it('quem pediu perdeu a permissão: aprovar não executa', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Pedinte sem setor' })
    await com(
      () => banco()`update vinculo_setor set setor_id = 'notas' where escritorio_id = ${E} and id = 'vs-alcada-u3'`,
      () => banco()`update vinculo_setor set setor_id = 'contabil' where escritorio_id = ${E} and id = 'vs-alcada-u3'`,
      async () => expect((await decidir('u1', String(c.id))).status).toBe(403),
    )
    expect((await tarefa(contabil)).titulo).not.toBe('Pedinte sem setor')
  })

  it('editar antes de aprovar não leva o pedido para outra tarefa', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Vai para o DP' })
    // Nem quem poderia aprovar nas duas.
    for (const u of ['u1', 'u2']) {
      const r = await decidir(u, String(c.id), { decisao: 'editado_e_aprovado', argumentos_editados: { tarefa_id: dp } })
      expect([r.status, r.corpo.codigo, r.corpo.campo], JSON.stringify(r.corpo)).toEqual([422, 'CAMPO_NAO_EDITAVEL', 'argumentos_editados.tarefa_id'])
    }
    expect((await tarefa(dp)).titulo).not.toBe('Vai para o DP')
    const ok = await decidir('u2', String(c.id), { decisao: 'editado_e_aprovado', argumentos_editados: { campos: { titulo: 'Fica no contábil' } } })
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(200)
    expect((await tarefa(contabil)).titulo).toBe('Fica no contábil')
  })

  it('campo declarado que muda o setor do registro também não passa: vale o alvo do cartão', async () => {
    const f = ferramentaDoCatalogo('obrigacao.criar')
    f.editaveis = ['nome', 'gera_tarefa_para_setor']
    regra.exigem.add('obrigacao.criar')
    try {
      const p = await ferramenta(app, token.u1!, 'obrigacao.criar', { escopo: 'escritorio', atividade_id: 'a-1', nome: 'Do contábil', periodicidade: 'mensal', regra_prazo: {}, gera_tarefa_para_setor: 'contabil', vigente_de: '2026-01-01' })
      expect(p.status, JSON.stringify(p.corpo)).toBe(202)
      expect((await cartao(p.corpo.cartao_id)).argumentos.alvo).toEqual({ setor_id: 'contabil' })
      // Quem pediu poderia no outro setor; quem aprova, não.
      const editar = (argumentos_editados: object) => decidir('u2', p.corpo.cartao_id, { decisao: 'editado_e_aprovado', argumentos_editados })
      const r = await editar({ gera_tarefa_para_setor: 'dp' })
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'CAMPO_NAO_EDITAVEL'])
      expect((await cartao(p.corpo.cartao_id)).status).toBe('pendente')
      expect((await editar({ nome: 'Do contábil, corrigida' })).status).toBe(200)
      const [o] = await banco()`select gera_tarefa_para_setor from obrigacao where escritorio_id = ${E} and nome = 'Do contábil, corrigida'`
      expect(o!.gera_tarefa_para_setor).toBe('contabil')
    } finally {
      delete f.editaveis
    }
  })

  it('ninguém da lista tem mais a alçada: não aprova, mas recusa, e o cartão não fica parado', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Sem aprovador' })
    await com(
      () => banco()`update vinculo_setor set arquivado_em = now() where escritorio_id = ${E} and usuario_id = 'u2' and setor_id = 'contabil'`,
      () => banco()`update vinculo_setor set arquivado_em = null where escritorio_id = ${E} and usuario_id = 'u2' and setor_id = 'contabil'`,
      async () => {
        const r = await decidir('u2', String(c.id))
        expect([r.status, r.corpo.codigo]).toEqual([403, 'NEGADO'])
        // O Administrador ainda pode: a recusa também é dele.
        expect((await decidir('u2', String(c.id), { decisao: 'recusado' })).status).toBe(403)
        expect((await cartao(String(c.id))).status).toBe('pendente')
        // Sem ninguém da lista com a alçada, quem está nela tira o cartão da fila.
        await com(
          () => banco()`update usuario set papel = 'gestor' where escritorio_id = ${E} and id = 'u1'`,
          () => banco()`update usuario set papel = 'administrador' where escritorio_id = ${E} and id = 'u1'`,
          async () => {
            expect((await decidir('u2', String(c.id))).status).toBe(403)
            expect((await decidir('u2', String(c.id), { decisao: 'recusado' })).status).toBe(200)
          },
        )
      },
    )
    expect(await cartao(String(c.id))).toMatchObject({ status: 'recusado', decidido_por: 'u2' })
    expect((await tarefa(contabil)).titulo).not.toBe('Sem aprovador')
  })

  it('quem pediu foi arquivado, ou o vínculo dele: aprovar não executa, recusar sim', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Pedinte arquivado' })
    await com(
      () => banco()`update vinculo_setor set arquivado_em = now() where escritorio_id = ${E} and id = 'vs-alcada-u3'`,
      () => banco()`update vinculo_setor set arquivado_em = null where escritorio_id = ${E} and id = 'vs-alcada-u3'`,
      async () => {
        const r = (await decidir('u1', String(c.id))).corpo
        // A recusa é da conta de quem pediu, e diz isso: quem lê é o Administrador, que tem o setor.
        expect([r.codigo, r.mensagem]).toEqual(['SEM_SETOR', 'Quem pediu não tem mais acesso a isto: o cartão não executa. Recuse e peça de novo.'])
      },
    )
    await com(
      () => banco()`update usuario set arquivado_em = now() where escritorio_id = ${E} and id = 'u3'`,
      () => banco()`update usuario set arquivado_em = null where escritorio_id = ${E} and id = 'u3'`,
      async () => {
        expect((await decidir('u1', String(c.id))).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
        expect((await decidir('u1', String(c.id), { decisao: 'recusado' })).status).toBe(200)
      },
    )
    expect((await tarefa(contabil)).titulo).not.toBe('Pedinte arquivado')
  })

  it('a regra pede outra pessoa: o dono não decide o que pediu pelo próprio integrante', async () => {
    // A mensagem é do setor da conversa: a do Contábil, que o João gere. No Fiscal ninguém mais teria a alçada.
    const mandar = async (corpo: string, setor = 'contabil') => {
      const [cv] = await banco()`select id from conversa where escritorio_id = ${E} and setor_id = ${setor} order by id limit 1`
      const r = await operacao(app, token.u1!, { tipo: 'operacao', operacao: 'mensagens.criar', argumentos: [{ conversa_id: cv!.id, direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo, origem_externa: false }] }, { integrante: 'i-atendimento' })
      return r
    }
    // Sem a regra entre pessoas, é do dono, como sempre.
    const antes = await mandar('Sem a regra.')
    expect((await cartao(antes.corpo.cartao_id)).pode_aprovar).toEqual(['u1'])
    regra.exigem.add('conversa.responder')
    expect((await mandar('No Fiscal.', 'fiscal')).corpo.codigo).toBe('SEM_APROVADOR')
    const r = await mandar('Com a regra.')
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    const c = await cartao(r.corpo.cartao_id)
    expect(c).toMatchObject({ pedido_por_tipo: 'integrante', usuario_dono_id: 'u1', argumentos: { alcada: { papel_minimo: 'gestor', fora: ['u1'] } } })
    expect(c.pode_aprovar).not.toContain('u1')
    expect(c.pode_aprovar.length).toBeGreaterThan(0)
    expect((await decidir('u1', String(c.id))).status).toBe(403)
    const ok = await decidir('u2', String(c.id))
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(200)
    const [m] = await banco()`select count(*)::int as n from mensagem where escritorio_id = ${E} and corpo = 'Com a regra.'`
    expect(m!.n).toBe(1)
  })

  it('a própria operação pede alçada: o dono do integrante que pediu também fica fora', async () => {
    const pagar = () => {
      throw new ErroAlcada('conversa.responder', 'Precisa de alçada.', {}, { alcada: { papel_minimo: 'gestor', fora: [] }, resumo: 'Pagar' })
    }
    operacoes.set('teste.pagar', { nome: 'teste.pagar', repositorio: { pagar }, metodo: 'pagar' })
    try {
      const r = await operacao(app, token.u1!, { tipo: 'operacao', operacao: 'teste.pagar', argumentos: [{}] }, { integrante: 'i-atendimento' })
      expect(r.status, JSON.stringify(r.corpo)).toBe(202)
      const c = await cartao(r.corpo.cartao_id)
      expect(c.argumentos.alcada.fora).toEqual(['u1'])
      expect(c.pode_aprovar).toContain('u2')
      expect(c.pode_aprovar).not.toContain('u1')
    } finally {
      operacoes.delete('teste.pagar')
    }
  })

  it('com o custo restrito ao Administrador, a resposta da decisão não o mostra ao Gestor', async () => {
    const custo = { centavos: 4321, maquina_seg: 60, passos: 1, poupadas_min: 5 }
    const [inicio, fim] = [new Date(Date.now() - 7_200_000), new Date(Date.now() - 7_140_000)]
    for (const id of ['ss-alcada-1', 'ss-alcada-2'])
      await banco()`insert into sessao_trabalho (escritorio_id, id, ator_tipo, ator_id, usuario_dono_id, setor_id, rotulo, inicio, fim, origem, confianca, custo, anomalia)
        values (${E}, ${id}, 'integrante', 'ig-fiscal', 'u2', 'contabil', 'Teste', ${inicio}, ${fim}, 'plataforma', 'automatica', ${banco().json(custo)}, ${banco().json({ motivo: 'longa' })})`
    regra.exigem.add('timesheet.revisar_anomalia')
    const centavos = async (id: string) => {
      const p = await operacao(app, token.u1!, { tipo: 'operacao', operacao: 'sessoes.revisarAnomalia', argumentos: [id, 'mantida'] })
      expect(p.status, JSON.stringify(p.corpo)).toBe(202)
      const r = await decidir('u2', p.corpo.cartao_id)
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      return (r.corpo.linhas.sessao_trabalho as { id: string; custo?: { centavos?: number } }[]).find((x) => x.id === id)!.custo?.centavos
    }
    expect(await centavos('ss-alcada-1')).toBe(4321)
    expect((await ferramenta(app, token.u1!, 'timesheet.configurar', { custo_hora_so_administrador: true })).status).toBe(200)
    expect(await centavos('ss-alcada-2')).toBeUndefined()
  })

  it('o registro mudou: cancela, pede de novo como quem pediu e devolve o cartão novo', async () => {
    const c = await pedir('u3', contabil, { titulo: 'Mudou no meio' })
    await banco()`update tarefa set descricao = 'outra pessoa mexeu' where escritorio_id = ${E} and id = ${contabil}`
    const r = await decidir('u2', String(c.id))
    expect(r.status).toBe(409)
    const novo = await cartao(r.corpo.detalhes.cartao_novo)
    expect(novo).toMatchObject({ pedido_por_id: 'u3', status: 'pendente' })
    expect(novo.pode_aprovar).not.toContain('u3')
    expect((await cartao(String(c.id))).status).toBe('cancelado')
  })
})
