import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
  it('trocas ao mesmo tempo: no máximo dois pares; o primeiro sucessor usado confirma e descarta o irmão', async () => {
    const c = await conectar(app)
    const r = await Promise.all([1, 2, 3, 4, 5].map(() => renovarToken(app, c.renovacao)))
    expect(r.map((x) => x.statusCode).sort()).toEqual([200, 200, 400, 400, 400])
    expect(await motivo(c.id)).toBeNull()
    const [a, b] = r.filter((x) => x.statusCode === 200).map((x) => ({ acesso: x.json().access_token as string, renovacao: x.json().refresh_token as string }))
    for (const x of [a, b]) expect(await vale(x.acesso)).toBe(true)
    const depois = await par(a.renovacao)
    expect(await vale(a.acesso)).toBe(true)
    expect(await vale(b.acesso)).toBe(false)
    expect(await vale(depois.acesso)).toBe(true)
  })

  it('o irmão descartado que volta: não vale, deixa evento e avisa a pessoa e o Administrador, uma vez só', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    // Quem copiou a renovação a usa junto com o assistente: cada um sai com um par.
    const [assistente, copia] = [await par(c.renovacao), await par(c.renovacao)]
    const depois = await par(assistente.renovacao)
    const avisos = () => banco()`select titulo, destinatario_ids, acao from notificacao where acao ->> 'conexao_mcp' = ${c.id} and titulo like 'Uso duplicado%'`
    expect(await avisos()).toHaveLength(0)
    for (let i = 0; i < 3; i++) expect((await renovarToken(app, copia.renovacao)).json().error).toBe('invalid_grant')
    expect(await avisos()).toMatchObject([{ destinatario_ids: ['u1', 'u3'] }])
    const ev = await banco()`select ator_tipo, visivel_na_linha_do_tempo as visivel, hash is not null as na_cadeia from evento where nome = 'mcp.conexao.uso_duplicado' and resultado_ref = ${c.id}`
    expect(ev).toEqual([{ ator_tipo: 'sistema', visivel: true, na_cadeia: true }])
    // Quem estava usando segue: não dá para saber qual dos dois é o de verdade.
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
  const situacao = async (id: string) => (await banco()`select status, extras from cartao_aprovacao where id = ${id}`)[0]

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

  it('conexão já revogada: o sinal de vazamento que chega depois ainda recusa as que ficaram', async () => {
    const { codigo, verificador } = await ateCodigo(app, { usuario: 'u3' })
    const t = (await trocar(app, { code: codigo, code_verifier: verificador })).json()
    const [x] = await banco()`select conexao_id from mcp_token where token_hash = ${hash(t.access_token)}`
    const id = await propor(t.access_token, 'Ficou depois de revogar')
    expect((await chamarApi(app, await sessao(app, 'u3'), 'POST', '/v1/mcp-aberto/conexoes/revogar', { conexao_id: x.conexao_id, recusar_pendentes: false })).status).toBe(200)
    expect((await situacao(id)).status).toBe('pendente')
    for (let i = 0; i < 2; i++) await trocar(app, { code: codigo, code_verifier: verificador })
    expect((await situacao(id)).status).toBe('recusado')
    const ev = await banco()`select texto from evento where nome = 'mcp.conexao.vazamento' and resultado_ref = ${x.conexao_id}`
    expect(ev).toHaveLength(1)
    expect(ev[0].texto).toMatch(/já revogada.*código de autorização usado duas vezes.*a proposta pendente foi recusada/)
  })

  it('uma proposta que não dá para recusar não segura a revogação nem as outras', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const [ruim, boa] = [await propor(c.acesso, 'Trava ao recusar'), await propor(c.acesso, 'Recusa normal')]
    await par((await par(c.renovacao)).renovacao)
    await banco().unsafe(`create function public.teste_trava() returns trigger language plpgsql as $$ begin if new.id = '${ruim}' and new.status = 'recusado' then raise exception 'falha de teste'; end if; return new; end $$; create trigger teste_trava before update on public.cartao_aprovacao for each row execute function public.teste_trava()`)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
      await banco().unsafe('drop trigger teste_trava on public.cartao_aprovacao; drop function public.teste_trava()')
    }
    expect(await motivo(c.id)).toBe('renovacao_reusada')
    expect(await vale(c.acesso)).toBe(false)
    expect((await situacao(boa)).status).toBe('recusado')
    expect(await situacao(ruim)).toMatchObject({ status: 'pendente', extras: { argumentos_tela: expect.arrayContaining([{ rotulo: 'Atenção', valor: expect.stringContaining('Conexão revogada em') }]) } })
    const [e] = await banco()`select texto from evento where nome = 'mcp.conexao.revogar' and resultado_ref = ${c.id}`
    expect(e.texto).toContain('a proposta pendente foi recusada. Não deu para recusar 1')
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
