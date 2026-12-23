import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, ateCodigo, banco, chamar, chamarApi, conectar, ligar, renovarToken, rpc, sessao, trocar } from './ajuda.ts'

/** Renovação concorrente, resposta perdida e reuso de verdade; e o que a revogação por segurança leva junto. */
const app = api()
beforeAll(() => ligar(app))
afterAll(() => app.close())

const hash = (t: string) => createHash('sha256').update(t).digest('hex')
const vale = async (acesso: string) => (await rpc(app, acesso, 'tools/list')).statusCode === 200
const motivo = async (id: string) => (await banco()`select revogado_motivo from mcp_conexao where id = ${id}`)[0].revogado_motivo
const envelhecer = (t: string, segundos: number) => banco()`update mcp_token set usado_em = usado_em - make_interval(secs => ${segundos}) where token_hash = ${hash(t)}`
const par = async (t: string) => {
  const r = await renovarToken(app, t)
  expect(r.statusCode, r.body).toBe(200)
  return { acesso: r.json().access_token as string, renovacao: r.json().refresh_token as string }
}

describe('a janela da troca', () => {
  it('trocas ao mesmo tempo: todas recebem par válido; o primeiro sucessor usado confirma e apaga os irmãos', async () => {
    const c = await conectar(app)
    const pares = await Promise.all([1, 2, 3].map(() => par(c.renovacao)))
    expect(new Set(pares.map((x) => x.renovacao)).size).toBe(3)
    for (const x of pares) expect(await vale(x.acesso)).toBe(true)
    const [a, b, d] = pares
    const depois = await par(a.renovacao)
    expect(await vale(a.acesso)).toBe(true)
    for (const irmao of [b, d]) {
      expect(await vale(irmao.acesso)).toBe(false)
      // Nunca foi usado: não é sinal de vazamento, só não vale mais.
      expect((await renovarToken(app, irmao.renovacao)).json().error).toBe('invalid_grant')
    }
    expect(await motivo(c.id)).toBeNull()
    expect(await vale(depois.acesso)).toBe(true)
  })

  it('a resposta se perdeu: a mesma renovação, dentro de um minuto, serve de novo', async () => {
    const c = await conectar(app)
    await par(c.renovacao)
    await envelhecer(c.renovacao, 50)
    const segunda = await par(c.renovacao)
    // A repetição não reabre a janela: conta da primeira troca.
    await envelhecer(c.renovacao, 15)
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
    expect(await motivo(c.id)).toBe('renovacao_reusada')
    expect(await vale(segunda.acesso)).toBe(false)
  })

  it('dentro do minuto, mas com sucessor já usado: é reuso, e derruba tudo', async () => {
    const c = await conectar(app)
    const b = await par(c.renovacao)
    const d = await par(b.renovacao)
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
    expect(await motivo(c.id)).toBe('renovacao_reusada')
    for (const t of [c.acesso, b.acesso, d.acesso]) expect(await vale(t)).toBe(false)
    expect((await renovarToken(app, d.renovacao)).json().error).toBe('invalid_grant')
    expect(await banco()`select 1 from mcp_token where conexao_id = ${c.id}`).toHaveLength(0)
  })

  it('usar o acesso novo não fecha a janela: só a renovação confirma', async () => {
    const c = await conectar(app)
    const b = await par(c.renovacao)
    expect(await vale(b.acesso)).toBe(true)
    await par(c.renovacao)
    expect(await motivo(c.id)).toBeNull()
  })

  it('dois sucessores usados ao mesmo tempo: um passa, o outro só não vale', async () => {
    for (let i = 0; i < 4; i++) {
      const c = await conectar(app)
      const [a, b] = [await par(c.renovacao), await par(c.renovacao)]
      const r = await Promise.all([renovarToken(app, a.renovacao), renovarToken(app, b.renovacao)])
      expect(r.map((x) => x.statusCode).sort()).toEqual([200, 400])
      expect(await motivo(c.id)).toBeNull()
    }
  })
})

describe('limpeza', () => {
  it('renovação já trocada sai em 30 dias, e a de agora fica', async () => {
    const c = await conectar(app)
    const b = await par(c.renovacao)
    const d = await par(b.renovacao)
    await envelhecer(c.renovacao, 31 * 86_400)
    await envelhecer(b.renovacao, 29 * 86_400)
    await par(d.renovacao)
    const ficaram = (await banco()`select token_hash from mcp_token where conexao_id = ${c.id} and tipo = 'renovacao'`).map((x) => x.token_hash)
    expect(ficaram).not.toContain(hash(c.renovacao))
    expect(ficaram).toContain(hash(b.renovacao))
    expect(ficaram).toHaveLength(3)
    // Reuso dentro dos 30 dias ainda é reconhecido.
    await renovarToken(app, b.renovacao)
    expect(await motivo(c.id)).toBe('renovacao_reusada')
  })

  it('token vencido de conexão parada sai quando alguém do escritório se conecta', async () => {
    const c = await conectar(app)
    await banco()`update mcp_token set expira_em = now() - interval '2 days' where conexao_id = ${c.id}`
    await conectar(app)
    expect(await banco()`select 1 from mcp_token where conexao_id = ${c.id}`).toHaveLength(0)
  })
})

describe('revogação por segurança', () => {
  const propor = async (acesso: string, titulo: string) => {
    const [t] = await banco()`select id from tarefa where escritorio_id = 'esc-andrade' and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`
    const r = await chamar(app, acesso, 'propor_tarefa_atualizar', { tarefa_id: t.id, campos: { titulo } })
    expect(r.erro, r.texto).toBe(false)
    return r.corpo.cartao_id as string
  }
  const conferir = async (conexao_id: string, ids: string[], razao: RegExp) => {
    for (const id of ids) {
      const [k] = await banco()`select status, decidido_por, comentario, resumo_humano from cartao_aprovacao where id = ${id}`
      expect(k).toMatchObject({ status: 'recusado', decidido_por: 'sistema' })
      expect(k.comentario).toMatch(razao)
      const ev = await banco()`select ator_tipo, resultado, texto, hash is not null as na_cadeia from evento where aprovacao_id = ${id} and nome = 'aprovacao.decidir'`
      expect(ev).toHaveLength(1)
      expect(ev[0]).toMatchObject({ ator_tipo: 'sistema', resultado: 'recusado', na_cadeia: true })
      expect((await chamarApi(app, await sessao(app, 'u3'), 'POST', '/v1/ferramentas/aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })).corpo.codigo).toBe('JA_DECIDIDO')
    }
    const [e] = await banco()`select ator_tipo, texto from evento where nome = 'mcp.conexao.revogar' and resultado_ref = ${conexao_id}`
    expect(e.ator_tipo).toBe('sistema')
    expect(e.texto).toMatch(razao)
    expect(e.texto).toContain(ids.length === 1 ? 'a proposta pendente foi recusada' : `as ${ids.length} propostas pendentes foram recusadas`)
  }

  it('renovação reusada recusa as pendentes da conexão, com motivo e evento, e não toca nas de outra', async () => {
    const [c, outra] = [await conectar(app, { usuario: 'u3' }), await conectar(app, { usuario: 'u3' })]
    const ids = [await propor(c.acesso, 'Suspeita A'), await propor(c.acesso, 'Suspeita B')]
    const limpa = await propor(outra.acesso, 'Limpa')
    await par((await par(c.renovacao)).renovacao)
    await renovarToken(app, c.renovacao)
    await conferir(c.id, ids, /token de renovação usado de novo/)
    expect((await banco()`select status from cartao_aprovacao where id = ${limpa}`)[0].status).toBe('pendente')
  })

  it('código reusado também, mesmo com a conta já desligada', async () => {
    const { codigo, verificador } = await ateCodigo(app, { usuario: 'u3' })
    const t = (await trocar(app, { code: codigo, code_verifier: verificador })).json()
    const [x] = await banco()`select conexao_id from mcp_token where token_hash = ${hash(t.access_token)}`
    const id = await propor(t.access_token, 'Do código')
    await banco()`update usuario set situacao = 'desativado' where escritorio_id = 'esc-andrade' and id = 'u3'`
    try {
      await trocar(app, { code: codigo, code_verifier: verificador })
    } finally {
      await banco()`update usuario set situacao = 'ativo' where escritorio_id = 'esc-andrade' and id = 'u3'`
    }
    await conferir(x.conexao_id, [id], /código de autorização usado duas vezes/)
  })

  it('reuso e decisão da pessoa ao mesmo tempo: uma decisão só, sem trava', async () => {
    for (let i = 0; i < 4; i++) {
      const c = await conectar(app, { usuario: 'u3' })
      const id = await propor(c.acesso, `Corrida ${i} ${Date.now()}`)
      await par((await par(c.renovacao)).renovacao)
      const ana = await sessao(app, 'u3')
      const [, d] = await Promise.all([renovarToken(app, c.renovacao), chamarApi(app, ana, 'POST', '/v1/ferramentas/aprovacao.decidir', { cartao_id: id, decisao: 'recusado' })])
      expect([200, 422]).toContain(d.status)
      expect(await banco()`select 1 from evento where aprovacao_id = ${id} and nome = 'aprovacao.decidir'`).toHaveLength(1)
      expect(await motivo(c.id)).toBe('renovacao_reusada')
    }
  })
})
