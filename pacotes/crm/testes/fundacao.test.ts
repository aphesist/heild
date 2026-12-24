import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { alvoDoCartao, type CartaoADecidir } from '@heild/dominio'
import { adulterar, arquivo, comoIntegrante, contatoDoCliente, conversasDe, decidir, escreve, ligarNumero, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O que a fundação (BE-SYNC) pede de quem cria cartão, decide cartão e avisa. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario() {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  const n = await ligarNumero(m, sql, s.esc, { triagem: 'manual' })
  const de = novoContato()
  const k = await contatoDoCliente(sql, s.esc, de, ['c-1'])
  await escreve(m, n.sessao, { de, texto: 'oi' })
  return { ...s, ...n, de, ...k, cv: (await conversasDe(sql, s.esc)).at(-1) }
}
type C = Awaited<ReturnType<typeof cenario>>
const SEGREDO = 'O saldo de março ficou em aberto'
const pedir = async (c: C, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
const cartao = async (id: string) => (await sql`select * from cartao_aprovacao where id = ${id}`)[0]!
const eventosDo = (id: string) => sql`select nome, ferramenta, setor_id, cliente_id, texto, resultado, argumentos_resumo from evento where aprovacao_id = ${id} order by seq`
const email = async (c: C) => {
  const id = `email-${c.esc}`
  await sql`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) values (${c.esc}, ${id}, ${c.pessoa_id}, 'email', 'contato@exemplo.com.br')`
  return id
}

describe('o cartão diz de que setor e cliente é', () => {
  it.each(['conversa.responder', 'mensagem.enviar_modelo', 'email.enviar'])('%s: no cartão, dentro da assinatura, e na trilha, que não leva o texto da mensagem', async (nome) => {
    const c = await cenario()
    const modelo_id = (await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Aviso', textos: [`${SEGREDO}.`] })).modelo_id
    const entrada = {
      'conversa.responder': { conversa_id: c.cv.id, texto: SEGREDO },
      'mensagem.enviar_modelo': { conversa_id: c.cv.id, modelo_id },
      'email.enviar': { setor: 'fiscal', identidade_id: await email(c), assunto: SEGREDO, texto: SEGREDO },
    }[nome]!
    const setor_id = nome === 'email.enviar' ? 'fiscal' : c.cv.setor_id
    const [um, dois] = [await pedir(c, nome, entrada), await pedir(c, nome, entrada)]
    expect(um, JSON.stringify(um)).toMatchObject({ resultado: 'aguardando_aprovacao', resumo_humano: expect.stringContaining(SEGREDO) })
    const k = await cartao(um.cartao_id)
    expect(alvoDoCartao(k as CartaoADecidir)).toEqual({ setor_id, cliente_id: 'c-1' })
    expect(k.extras).toMatchObject({ setor: setor_id, cliente_id: 'c-1' })
    await decidir(m, c.esc, 'u-admin', { cartao_id: um.cartao_id, decisao: 'recusar' })
    const eventos = await eventosDo(um.cartao_id)
    expect(eventos.map((e) => [e.nome, e.resultado])).toEqual([[nome, 'aguardando_aprovacao'], ['aprovacao.decidir', 'recusado']])
    for (const e of eventos) {
      expect(e).toMatchObject({ ferramenta: nome, setor_id, cliente_id: 'c-1' })
      expect(JSON.stringify(e)).not.toContain(SEGREDO)
    }
    // Quem trocasse o setor abriria o cartão a outra equipe.
    await adulterar(sql, dois.cartao_id, ['alvo', 'setor_id'], 'dp')
    await expect(decidir(m, c.esc, 'u-admin', { cartao_id: dois.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
  })
  it('o cartão diz o nome do arquivo, também a quem ainda não tem conversa; arquivo de outro cliente nem vira cartão', async () => {
    const c = await cenario()
    const doc = await arquivo(m, sql, c)
    const [d] = await sql`select nome_arquivo from documento where id = ${doc}`
    const modelo_id = (await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'fiscal', nome: 'Aviso', textos: ['Segue o arquivo.'] })).modelo_id
    const pedidos = [['email.enviar', { setor: 'fiscal', identidade_id: await email(c), assunto: 'Guia', texto: 'Segue a guia.' }], ['mensagem.enviar_modelo', { identidade_id: c.cv.identidade_id, modelo_id }]] as const
    for (const [nome, e] of pedidos) expect((await pedir(c, nome, { ...e, documento_ids: [doc] })).resumo_humano, nome).toMatch(new RegExp(`^Enviar a Marina Souza \\((?:e-mail|WhatsApp) [^)]+\\), de Padaria.*com o anexo “${String(d!.nome_arquivo).replaceAll('.', '\\.')}” \\(guia, [^)]*bytes\\)$`))
    await sql`update documento set cliente_id = 'c-2' where id = ${doc}`
    for (const [nome, e] of pedidos) expect(await pedir(c, nome, { ...e, documento_ids: [doc] }), nome).toMatchObject({ codigo: 'DOCUMENTO_DE_OUTRO_CLIENTE' })
  })
})

describe('a decisão', () => {
  it('editar pede o que mudou, e a correção não se perde em silêncio', async () => {
    const c = await cenario()
    const { cartao_id } = await pedir(c, 'conversa.responder', { conversa_id: c.cv.id, texto: 'Olá' })
    const recusada = (e: Record<string, unknown>) => expect(decidir(m, c.esc, 'u-gestora', { cartao_id, ...e }), JSON.stringify(e)).rejects.toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    await recusada({ decisao: 'editar' })
    await recusada({ decisao: 'editar', argumentos_editados: {} })
    await recusada({ decisao: 'aprovar', argumentos_editados: { texto: 'Outro' } })
    await recusada({ decisao: 'recusar', argumentos_editados: { texto: 'Outro' } })
    expect(await cartao(cartao_id)).toMatchObject({ status: 'pendente' })
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id, decisao: 'editar', argumentos_editados: { texto: 'Outro' } })).toMatchObject({ dados: { status: 'editado_e_aprovado' } })
  })
  it('decidem quem atende e quem gere o setor; quem está fora da lista, não', async () => {
    const c = await cenario()
    await sql`update conversa set responsavel_id = 'u-ana' where id = ${c.cv.id}`
    const { cartao_id } = await pedir(c, 'conversa.responder', { conversa_id: c.cv.id, texto: 'Olá' })
    expect((await cartao(cartao_id)).pode_aprovar.toSorted()).toEqual(['u-admin', 'u-ana', 'u-gestora'])
    await expect(decidir(m, c.esc, 'u-fiscal', { cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ message: expect.stringContaining('não é para você decidir') })
    expect(await decidir(m, c.esc, 'u-ana', { cartao_id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
  })
})

it('todo aviso do CRM é a pessoas da equipe, pelo nome: nenhum à equipe inteira nem ao cliente', async () => {
  const c = await cenario()
  await ok(m, c.esc, 'u-gestora', 'conversa.repassar', { conversa_ids: [c.cv.id], usuario_id: 'u-ana' })
  await escreve(m, c.sessao, { de: c.de, texto: 'SAIR' })
  const avisos = await sql`select n.destinatario_tipo, (select count(*)::int from usuario u where u.escritorio_id = n.escritorio_id and u.id = any(n.destinatario_ids)) as pessoas, cardinality(n.destinatario_ids) as ids from notificacao n where n.escritorio_id = ${c.esc}`
  expect(avisos.length).toBeGreaterThan(1)
  for (const a of avisos) expect(a).toMatchObject({ destinatario_tipo: 'usuario', pessoas: a.ids })
})
