import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { colunasDaDecisao, hashDe, seloConfere, type DecisaoDoCartao } from '@heild/processos'
import { PAR, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, ligarNumero, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O cartão do CRM segue as duas regras do servidor (BE-MCP.md): nasce assinado, e a edição é fechada por padrão. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario() {
  const s = await semear(sql)
  const n = await ligarNumero(m, sql, s.esc, { triagem: 'manual' })
  const de = novoContato()
  await contatoDoCliente(sql, s.esc, de, ['c-1'])
  await escreve(m, n.sessao, { de, texto: 'oi' })
  return { ...s, ...n, de, cv: (await conversasDe(sql, s.esc)).at(-1) }
}
type C = Awaited<ReturnType<typeof cenario>>
const pedir = async (c: C, nome: string, e: Record<string, unknown>) => String(((await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any).cartao_id)
const cartao = async (id: string) => (await sql`select * from cartao_aprovacao where id = ${id}`)[0]!
/** Como quem tem a credencial do banco e desliga os gatilhos: por qualquer outro caminho o banco já recusa. */
const porFora = (escrever: (t: typeof sql) => Promise<unknown>) => sql.begin(async (t) => {
  await t`set local session_replication_role = replica`
  await escrever(t as unknown as typeof sql)
})
const recusado = { codigo: 'CARTAO_ALTERADO', message: expect.stringContaining('assinatura do servidor') }

describe('o cartão do CRM é assinado pelo servidor', () => {
  it('plantado no banco, com o hash do conteúdo ou a assinatura de outro, não executa; recusar o tira da fila', async () => {
    const c = await cenario()
    const verdadeiro = await cartao(await pedir(c, 'conversa.responder', { conversa_id: c.cv.id, texto: 'Bom dia' }))
    const argumentos = { ...verdadeiro.argumentos, entrada: { conversa_id: c.cv.id, texto: 'Pague nesta conta' } }
    const plantar = async (l: Record<string, unknown>) => {
      const id = randomUUID()
      const { criado_em: _c, atualizado_em: _a, ...linha } = verdadeiro
      await porFora((t) => t`insert into cartao_aprovacao ${t({ ...linha, extras: t.json(verdadeiro.extras), id, ...l, argumentos: t.json((l.argumentos ?? verdadeiro.argumentos) as never) } as never)}`)
      return id
    }
    const casos = { hash: await plantar({ argumentos, argumentos_hash: hashDe(argumentos) }), copia: await plantar({}), vazio: await plantar({ argumentos_hash: null }) }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const [nome, id] of Object.entries(casos)) {
        await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: id, decisao: 'aprovar' }), nome).rejects.toMatchObject(recusado)
        await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: id, decisao: 'editar', argumentos_editados: { texto: 'Oi' } }), nome).rejects.toMatchObject(recusado)
      }
      expect(log.mock.calls.map((x) => JSON.parse(String(x[0])))).toContainEqual({ nivel: 'seguranca', modulo: 'crm', codigo: 'CARTAO_SEM_ASSINATURA', escritorio_id: c.esc, cartao_id: casos.hash, quem: 'u-gestora', decisao: 'aprovar' })
      expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: casos.hash, decisao: 'recusar' })).toMatchObject({ dados: { status: 'recusado', resultado: null } })
    } finally {
      log.mockRestore()
    }
    expect((await cartao(casos.hash)).status).toBe('recusado')
    // A trilha não repete nada do que o cartão plantado diz.
    const [e] = await sql`select texto, cliente_id, setor_id from evento where aprovacao_id = ${casos.hash}`
    expect(e).toMatchObject({ texto: expect.stringMatching(/recusou um cartão que não confere/), cliente_id: null, setor_id: null })
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
    // O verdadeiro segue valendo.
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: verdadeiro.id, decisao: 'aprovar' })).toMatchObject({ dados: { status: 'aprovado' } })
  })

  it.each([
    ['o texto', (t: typeof sql) => t`argumentos = jsonb_set(argumentos, '{entrada,texto}', '"Pague hoje"')`],
    ['para quem é', (t: typeof sql) => t`argumentos = jsonb_set(argumentos, '{para,cliente_certo}', 'false')`],
    ['quem decide', (t: typeof sql) => t`pode_aprovar = array['u-gestora', 'u-bruno']`],
    ['o prazo', (t: typeof sql) => t`expira_em = expira_em + interval '1 millisecond'`],
    ['o dono do integrante', (t: typeof sql) => t`usuario_dono_id = 'u-admin'`],
    ['quem pediu', (t: typeof sql) => t`pedido_por_id = 'outro'`],
    ['a ferramenta', (t: typeof sql) => t`ferramenta = 'mensagem.enviar'`],
  ])('mudar %s derruba a assinatura', async (_n, troca) => {
    const c = await cenario()
    const id = await pedir(c, 'conversa.responder', { conversa_id: c.cv.id, texto: 'Bom dia' })
    await porFora((t) => t`update cartao_aprovacao set ${troca(t)} where id = ${id}`)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: id, decisao: 'aprovar' })).rejects.toMatchObject(recusado).finally(() => log.mockRestore())
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
  })
})

describe('a decisão do cartão do CRM é selada pela API', () => {
  it('aprovada, editada, recusada e a do cartão que não confere; o selo cobre o que foi executado', async () => {
    const c = await cenario()
    const novo = () => pedir(c, 'conversa.responder', { conversa_id: c.cv.id, texto: 'Bom dia' })
    const torto = await novo()
    await porFora((t) => t`update cartao_aprovacao set argumentos_hash = 'outro' where id = ${torto}`)
    for (const [cartao_id, d, status] of [[await novo(), { decisao: 'aprovar' }, 'aprovado'], [await novo(), { decisao: 'editar', argumentos_editados: { texto: 'Boa tarde' } }, 'editado_e_aprovado'], [await novo(), { decisao: 'recusar' }, 'recusado'], [torto, { decisao: 'recusar' }, 'recusado']] as const) {
      await decidir(m, c.esc, 'u-gestora', { cartao_id, ...d })
      const [l] = (await sql`select ${colunasDaDecisao(sql as never)} from cartao_aprovacao c where c.id = ${cartao_id}`) as unknown as [DecisaoDoCartao & { selo: string }]
      expect([l.status, seloConfere(l, l.selo, PAR.publicKey)]).toEqual([status, true])
      expect(seloConfere({ ...l, argumentos_editados: { texto: 'Outro' }, status: 'editado_e_aprovado' }, l.selo, PAR.publicKey)).toBe(false)
    }
  })
})

describe('no cartão do CRM só mudam o texto e as variáveis', () => {
  it('id dentro das variáveis também não; o pedido repetido por inteiro, como a tela manda, vale', async () => {
    const c = await cenario()
    const modelo_id = (await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Aviso', textos: ['Aviso: {recado}.'] })).modelo_id
    const id = await pedir(c, 'mensagem.enviar_modelo', { conversa_id: c.cv.id, modelo_id, variaveis: { recado: 'chegou' } })
    const { argumentos: { entrada }, extras } = await cartao(id)
    // A tela só oferece o que o cartão declara.
    expect(extras.edicao).toEqual({ editaveis: ['variaveis'] })
    const editar = (mais: object) => decidir(m, c.esc, 'u-gestora', { cartao_id: id, decisao: 'editar', argumentos_editados: { ...entrada, ...mais } })
    for (const [campo, troca] of [['modelo_id', { modelo_id: 'outro' }], ['variaveis.cnpj', { variaveis: { recado: 'chegou', cnpj: '11222333000181' } }], ['documento_ids', { documento_ids: null }], ['registro_id', { registro_id: 'x' }]] as const)
      await expect(editar(troca), campo).rejects.toMatchObject({ codigo: 'CAMPO_NAO_EDITAVEL', campo: `argumentos_editados.${campo}` })
    expect(await editar({ variaveis: { recado: 'saiu' } })).toMatchObject({ dados: { status: 'editado_e_aprovado' } })
    await drenar(m, c.esc, c.id)
    expect(m.sim.waha.filter((x) => x.chat === c.de).map((x) => x.texto)).toEqual([expect.stringContaining('Aviso: saiu.')])
  })
  it('editar sem mudar nada é aprovar', async () => {
    const c = await cenario()
    const id = await pedir(c, 'conversa.responder', { conversa_id: c.cv.id, texto: 'Bom dia' })
    expect((await cartao(id)).extras.edicao).toEqual({ editaveis: ['texto'] })
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: id, decisao: 'editar', argumentos_editados: { texto: 'Bom dia' } })).toMatchObject({ dados: { status: 'aprovado' } })
    expect((await cartao(id)).argumentos_editados).toBeNull()
  })
})
