import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { mudarSituacao, lerCanal } from '../src/canal.ts'
import { drenarCanal } from '../src/saida.ts'
import { baixarMidia } from '../src/tempos.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O que a leitura seguinte do delta apontou: cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(q = m) {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(q, sql, s.esc, { triagem: 'manual' })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, clientes = ['c-1'], q = m) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, clientes)
  await escreve(q, c.sessao, { de, texto: 'oi' })
  return { de, cv: (await conversasDe(sql, c.esc)).at(-1), ...k }
}
const ver = async (c: C, id: string) => (await conversasDe(sql, c.esc)).find((x) => x.id === id)
const ligar = (c: C, cv: { id: string }, cliente_id: string) => ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id })
const enviadas = (chat: string, q = m) => q.sim.waha.filter((x) => x.chat === chat)
const textos = (chat: string, q = m) => enviadas(chat, q).map((x) => x.texto.split('\n').at(-1))
const configurar = (c: C, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const modelo = async (c: C, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Sua guia está pronta.'], ...o })).modelo_id)
/** Quem foi avisado da espera; os avisos de uma mesma recusa nascem juntos, sem ordem entre si. */
const avisados = async (c: C) => (await sql`select destinatario_ids from notificacao where escritorio_id = ${c.esc} and titulo = 'Mensagem ainda não saiu'`).flatMap((x) => x.destinatario_ids as string[]).sort()
const doDocumento = async (id: string) => (await sql`select cliente_id from documento where id = ${id}`)[0]!.cliente_id
const contar = async (c: C, id: string) => (await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: id })).documentos_a_confirmar

let serie = 0
/** Um arquivo que chega pelo número (ou sai pelo celular do escritório), já baixado. */
async function manda(c: C, de: string, o: { de_mim?: boolean; texto?: string; responde_a?: string; baixar?: boolean } = {}) {
  const ref = `http://wa-gateway:3000/api/files/quinta${++serie}.pdf`
  m.sim.arquivos.set(ref.split('/').at(-1)!, Buffer.from(`%PDF-1.4 quinta ${serie}`))
  const id = `3AQUINTA${String(serie).padStart(10, '0')}`
  await escreve(m, c.sessao, { de, id, ...o, midia: { url: ref, mimetype: 'application/pdf', filename: `arquivo-${serie}.pdf` } })
  const [msg] = await sql`select id, conversa_id, extras from mensagem where escritorio_id = ${c.esc} and id_externo = ${id}`
  const baixar = () => baixarMidia(m.d, { escritorio_id: c.esc, mensagem_id: msg!.id, indice: 0, ref }, false)
  if (o.baixar !== false) await baixar()
  const doc = async () => (await sql`select id, cliente_id from documento where mensagem_id = ${msg!.id} order by criado_em`)[0] as unknown as { id: string; cliente_id: string | null }
  return { id: String(msg!.id), conversa_id: String(msg!.conversa_id), extras: msg!.extras, externo: id, doc, baixar }
}
/** Marina fala pela Padaria (c-1) e pelo Mercado (c-2), com uma conversa certa de cada, a do Mercado por último. */
async function duas(c: C) {
  const { de, cv: padaria, pessoa_id } = await conversa(c, ['c-1', 'c-2'])
  await ligar(c, padaria, 'c-1')
  const { conversa_id } = await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id: padaria.identidade_id, canal_id: c.id })
  const mercado = { id: String(conversa_id) }
  await ligar(c, mercado, 'c-2')
  await sql`update conversa set ultima_mensagem_em = now() + interval '1 minute' where id = ${mercado.id}`
  return { de, padaria, mercado, pessoa_id }
}

describe('N1. o cartão pendente e a conversa que mudou de cliente', () => {
  const pedidos: [string, (c: C, cv: { id: string }) => Promise<unknown>][] = [
    ['conversa.responder', async (_c, cv) => ({ conversa_id: cv.id, texto: 'O imposto deste mês é R$ 4.820' })],
    ['mensagem.enviar_modelo', async (c, cv) => ({ conversa_id: cv.id, modelo_id: await modelo(c, { textos: ['O imposto deste mês é {texto}'] }), variaveis: { texto: 'R$ 4.820' } })],
  ]
  it.each(pedidos)('%s: religada a outro cliente, ou com o contato tirado, o cartão não vale mais', async (nome, entrada) => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-1', 'c-2'])
    await ligar(c, cv, 'c-2')
    const pedir = async () => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, await entrada(c, cv))) as any
    const antes = await pedir()
    expect(antes).toMatchObject({ resultado: 'aguardando_aprovacao', resumo_humano: expect.stringContaining('Mercado') })
    await ligar(c, cv, 'c-1')
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: antes.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CLIENTE_MUDOU' })
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: antes.cartao_id, decisao: 'recusar' })).toMatchObject({ resultado: 'ok' })
    // O pedido de agora vale, até o cliente voltar a ser dúvida.
    const depois = await pedir()
    await ok(m, c.esc, 'u-gestora', 'conversa.tirar_contato', { conversa_id: cv.id })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: depois.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CLIENTE_MUDOU' })
    await ligar(c, cv, 'c-1')
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: depois.cartao_id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
  })
  it('o cliente do cartão está dentro do hash', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const r = (await m.registro.chamar(await comoIntegrante(m, c.esc), 'conversa.responder', { conversa_id: cv.id, texto: 'Olá' })) as any
    await sql`update cartao_aprovacao set argumentos = jsonb_set(argumentos, '{para,cliente_id}', '"c-2"') where id = ${r.cartao_id}`
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: r.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
  })
})

describe('N2. tirar o contato vale também para a conversa resolvida', () => {
  it('a mensagem na fila não sai, a conversa reaberta não é mais do cliente, e o que entrou por ele é listado', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const antes = await (await manda(c, de)).doc()
    const doc = await arquivo(m, sql, c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue o balancete', documento_ids: [doc] })
    await ok(m, c.esc, 'u-ana', 'conversa.resolver', { conversa_id: cv.id })
    // Por outra conversa do mesmo cliente: a da pessoa já está resolvida.
    const outra = await conversa(c)
    const r = await ok(m, c.esc, 'u-gestora', 'conversa.tirar_contato', { conversa_id: outra.cv.id, pessoa_id: cv.pessoa_id })
    expect(r).toMatchObject({ conversas_a_confirmar: [cv.id], documentos_a_conferir: [antes.id] })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'CLIENTE_MUDOU' })
    // Dentro do prazo de reabertura: volta a mesma conversa, com o cliente por confirmar.
    const x = await manda(c, de, { texto: 'mais um' })
    expect(x.conversa_id).toBe(cv.id)
    expect(await ver(c, cv.id)).toMatchObject({ cliente_id: 'c-1', cliente_inferido: true })
    expect(await x.doc()).toMatchObject({ cliente_id: null })
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'De novo', documento_ids: [doc] })).toMatchObject({ codigo: 'CLIENTE_A_CONFIRMAR' })
  })
  it('também a conversa de onde esta veio por transferência', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal' })
    const nova = (await conversasDe(sql, c.esc)).find((x) => x.conversa_anterior_id === cv.id)
    const r = await ok(m, c.esc, 'u-admin', 'conversa.tirar_contato', { conversa_id: nova.id })
    expect([...r.conversas_a_confirmar].sort()).toEqual([cv.id, nova.id].sort())
  })
})

describe('N3. o arquivo de quem fala por mais de um cliente', () => {
  it('uma conversa só, aberta e certa: nasce sem cliente, marcado, até uma pessoa confirmar', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-1', 'c-2'])
    await ligar(c, cv, 'c-2')
    const x = await manda(c, de, { texto: 'segue o extrato' })
    expect(x.extras).toMatchObject({ conversa_em_duvida: true })
    const doc = await x.doc()
    expect(doc.cliente_id).toBeNull()
    expect(await contar(c, cv.id)).toBe(1)
    const lista = await ok(m, c.esc, 'u-gestora', 'conversa.listar', { visao: 'tela' })
    expect(lista.linhas.find((l: any) => l.id === cv.id).documentos_a_confirmar).toBe(1)
    // Na conversa em que caiu também não sai, ainda que o cliente dela seja certo.
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc.id] })).toMatchObject({ codigo: 'ANEXO_SEM_CLIENTE' })
    expect(await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: x.id, conversa_destino_id: cv.id })).toMatchObject({ documentos: [{ documento_id: doc.id, cliente_id: 'c-2' }] })
    expect(await contar(c, cv.id)).toBe(0)
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc.id] })).toMatchObject({ resultado: 'ok' })
  })
  it('duas conversas, e o texto cita o setor de uma: o palpite não dá dono ao arquivo', async () => {
    const c = await cenario()
    const { de, mercado } = await duas(c)
    const x = await manda(c, de, { texto: 'segue para o imposto' })
    expect(x.conversa_id).toBe(mercado.id)
    expect(x.extras).toMatchObject({ conversa_em_duvida: true })
    expect((await x.doc()).cliente_id).toBeNull()
  })
  it('citando uma mensagem, o arquivo é da conversa citada; citando uma em dúvida, não', async () => {
    const c = await cenario()
    const { de, padaria } = await duas(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: padaria.id, texto: 'Mande o extrato por aqui' })
    await drenar(m, c.esc, c.id)
    const nossa = (await mensagensDe(sql, c.esc, padaria.id)).find((x) => x.direcao === 'saida')
    const certo = await manda(c, de, { responde_a: nossa.id_externo })
    expect(certo.extras).not.toHaveProperty('conversa_em_duvida')
    expect(await certo.doc()).toMatchObject({ cliente_id: 'c-1' })
    const solto = await manda(c, de)
    expect((await (await manda(c, de, { responde_a: solto.externo })).doc()).cliente_id).toBeNull()
  })
  it('quem fala por um cliente só não ganha a marca', async () => {
    const c = await cenario()
    const { de } = await conversa(c)
    const x = await manda(c, de)
    expect(x.extras).not.toHaveProperty('conversa_em_duvida')
    expect(await x.doc()).toMatchObject({ cliente_id: 'c-1' })
  })
  it('mandado pelo celular do escritório: nasce em dúvida, e uma pessoa confirma ou leva', async () => {
    const c = await cenario()
    const { de, padaria, mercado } = await duas(c)
    const um = await manda(c, de, { de_mim: true, texto: 'segue o balancete' })
    const outro = await manda(c, de, { de_mim: true })
    for (const x of [um, outro]) {
      expect(x.conversa_id).toBe(mercado.id)
      expect(x.extras).toMatchObject({ conversa_em_duvida: true, tipo: 'pelo_aparelho' })
      expect((await x.doc()).cliente_id).toBeNull()
    }
    await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: um.id, conversa_destino_id: padaria.id })
    await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: outro.id, conversa_destino_id: mercado.id })
    expect([(await um.doc()).cliente_id, (await outro.doc()).cliente_id]).toEqual(['c-1', 'c-2'])
    // A que saiu por aqui continua onde foi enviada.
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: mercado.id, texto: 'Olá' })
    const nossa = (await mensagensDe(sql, c.esc, mercado.id)).find((x) => x.direcao === 'saida' && !x.origem_externa)
    expect(await chamar(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: nossa.id, conversa_destino_id: padaria.id })).toMatchObject({ codigo: 'SO_ENTRADA' })
  })
})

describe('N5 e o cliente posto à mão', () => {
  it('levada pelo integrante sem estar em dúvida, a mensagem passa a estar, e ligar a conversa não entrega o documento', async () => {
    const c = await cenario()
    const { de, padaria, mercado } = await duas(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: padaria.id, texto: 'Pode mandar' })
    await drenar(m, c.esc, c.id)
    const nossa = (await mensagensDe(sql, c.esc, padaria.id)).find((x) => x.direcao === 'saida')
    const x = await manda(c, de, { responde_a: nossa.id_externo })
    const i = await comoIntegrante(m, c.esc)
    await sql`update conversa set setor_id = 'gestao_atendimento' where id = ${mercado.id}`
    expect(await m.registro.chamar(i, 'mensagem.mover', { mensagem_id: x.id, conversa_destino_id: mercado.id })).toMatchObject({ resultado: 'ok' })
    expect(await m.registro.chamar(i, 'conversa.ligar_cliente', { conversa_id: mercado.id, cliente_id: 'c-2' })).toMatchObject({ resultado: 'ok' })
    expect((await x.doc()).cliente_id).toBeNull()
    expect((await sql`select extras from mensagem where id = ${x.id}`)[0]!.extras).toMatchObject({ conversa_em_duvida: true })
  })
  it('dois documentos na mensagem: mover leva o que não tem dono e deixa o que alguém já disse de quem é', async () => {
    const c = await cenario()
    const { de, padaria } = await duas(c)
    const x = await manda(c, de)
    const segundo = await arquivo(m, sql, c)
    await sql`update documento set mensagem_id = ${x.id}, cliente_id = 'c-2' where id = ${segundo}`
    const r = await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: x.id, conversa_destino_id: padaria.id })
    expect(r.documentos).toHaveLength(2)
    expect((await x.doc()).cliente_id).toBe('c-1')
    expect(await doDocumento(segundo)).toBe('c-2')
  })
})

describe('a conversa religada a outro cliente', () => {
  it('os documentos dela, também de antes da transferência, saem dos dois até uma pessoa dizer, um a um', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const a = await manda(c, de)
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal' })
    const nova = (await conversasDe(sql, c.esc)).find((x) => x.conversa_anterior_id === cv.id)
    const b = await manda(c, de)
    const descendo = await manda(c, de, { baixar: false })
    const [da, dbb] = [await a.doc(), await b.doc()]
    expect([a.conversa_id, b.conversa_id, da.cliente_id, dbb.cliente_id]).toEqual([cv.id, nova.id, 'c-1', 'c-1'])

    const r = await ligar(c, nova, 'c-2')
    expect([...r.documentos_a_confirmar].sort()).toEqual([da.id, dbb.id].sort())
    expect(r.documentos_de_outro_cliente).toEqual([])
    expect([(await a.doc()).cliente_id, (await b.doc()).cliente_id]).toEqual([null, null])
    // O que ainda descia nasce em dúvida também, e ligar de novo não o entrega.
    await descendo.baixar()
    await ligar(c, nova, 'c-2')
    const dc = await descendo.doc()
    expect(dc.cliente_id).toBeNull()
    expect(await contar(c, nova.id)).toBe(3)
    for (const id of [da.id, dbb.id]) expect(await chamar(m, c.esc, 'u-admin', 'conversa.responder', { conversa_id: nova.id, texto: 'Segue', documento_ids: [id] })).toMatchObject({ codigo: 'ANEXO_SEM_CLIENTE' })
    const tela = await ok(m, c.esc, 'u-admin', 'conversa.obter', { conversa_id: nova.id, visao: 'tela' })
    expect(tela.mensagens.find((x: any) => x.id === b.id)).toMatchObject({ conversa_em_duvida: true, cliente_anterior_id: 'c-1' })

    const dizer = (documento_id: string, cliente_id: string) => chamar(m, c.esc, 'u-admin', 'conversa.confirmar_documento', { conversa_id: nova.id, documento_id, cliente_id })
    expect(await m.registro.chamar(await comoIntegrante(m, c.esc, 'fiscal'), 'conversa.confirmar_documento', { conversa_id: nova.id, documento_id: da.id, cliente_id: 'c-1' })).toMatchObject({ resultado: 'negado' })
    // O anterior vale mesmo que a pessoa já não fale por ele: o documento é de quando falava.
    await sql`update contato_cliente set arquivado_em = now() where pessoa_id = ${cv.pessoa_id} and cliente_id = 'c-1'`
    expect(await dizer(da.id, 'c-1')).toMatchObject({ resultado: 'ok', dados: { documentos_a_confirmar: 2 } })
    expect(await dizer(da.id, 'c-2')).toMatchObject({ codigo: 'DOCUMENTO_INVALIDO' })
    expect(await dizer(dbb.id, 'c-2')).toMatchObject({ resultado: 'ok', dados: { documentos_a_confirmar: 1 } })
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${c.esc}, 'c-3', 'pj', '003', '45723174000110', 'Oficina Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
    expect(await dizer(dc.id, 'c-3')).toMatchObject({ codigo: 'CLIENTE_INVALIDO' })
    expect([await doDocumento(da.id), await doDocumento(dbb.id), await doDocumento(dc.id)]).toEqual(['c-1', 'c-2', null])
    expect((await sql`select extras from mensagem where id = ${b.id}`)[0]!.extras).not.toHaveProperty('conversa_em_duvida')
  })
  it('sem ter mudado de cliente, nada se esconde; o que estava num terceiro é devolvido na lista, também o da origem da transferência', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const a = await manda(c, de)
    const doc = await a.doc()
    expect(await ligar(c, cv, 'c-1')).toMatchObject({ documentos_a_confirmar: [], documentos_de_outro_cliente: [] })
    expect(await doDocumento(doc.id)).toBe('c-1')
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal' })
    const nova = (await conversasDe(sql, c.esc)).find((x) => x.conversa_anterior_id === cv.id)
    await sql`update documento set cliente_id = 'c-2' where id = ${doc.id}`
    expect(await ligar(c, nova, 'c-1')).toMatchObject({ documentos_a_confirmar: [], documentos_de_outro_cliente: [doc.id] })
  })
  it('a mensagem com dois documentos só deixa a dúvida com o último', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const x = await manda(c, de)
    const segundo = await arquivo(m, sql, c)
    await sql`update documento set mensagem_id = ${x.id} where id = ${segundo}`
    await ligar(c, cv, 'c-2')
    const marcada = async () => Boolean((await sql`select extras ? 'conversa_em_duvida' as sim from mensagem where id = ${x.id}`)[0]!.sim)
    await ok(m, c.esc, 'u-admin', 'conversa.confirmar_documento', { conversa_id: cv.id, documento_id: segundo, cliente_id: 'c-1' })
    expect(await marcada()).toBe(true)
    // O que já tem dono não muda por aqui, ainda que a mensagem siga em dúvida pelo outro.
    expect(await chamar(m, c.esc, 'u-admin', 'conversa.confirmar_documento', { conversa_id: cv.id, documento_id: segundo, cliente_id: 'c-2' })).toMatchObject({ codigo: 'DOCUMENTO_INVALIDO' })
    await ok(m, c.esc, 'u-admin', 'conversa.confirmar_documento', { conversa_id: cv.id, documento_id: (await sql`select id from documento where mensagem_id = ${x.id} and cliente_id is null`)[0]!.id, cliente_id: 'c-2' })
    expect(await marcada()).toBe(false)
  })
})

describe('o lead que vira cliente', () => {
  it('leva os documentos das conversas dele, menos o que está em dúvida', async () => {
    const c = await cenario()
    const de = novoContato()
    const certo = await manda(c, de)
    // Com duas conversas abertas e sem pista, o arquivo cai na última, em dúvida.
    const { identidade_id } = await ver(c, certo.conversa_id)
    await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id, canal_id: c.id })
    await sql`update conversa set ultima_mensagem_em = now() + interval '1 minute' where id = ${certo.conversa_id}`
    const emDuvida = await manda(c, de)
    expect(emDuvida).toMatchObject({ conversa_id: certo.conversa_id, extras: { conversa_em_duvida: true } })
    const l = await ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'Sócio', telefone: de.split('@')[0] })
    await ok(m, c.esc, 'u-ana', 'lead.fundir_com_cliente', { lead_id: l.id, cliente_id: 'c-1', papel: 'socio' })
    expect([(await certo.doc()).cliente_id, (await emDuvida.doc()).cliente_id]).toEqual(['c-1', null])
  })
})

describe('N4. no automático, o dado vem do registro', () => {
  const tarefa = async (c: C, o: Record<string, unknown> = {}) => String((await sql`insert into tarefa ${sql({ escritorio_id: c.esc, cliente_id: 'c-1', setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Apuração do Simples', origem: 'obrigacao', quem_conclui: 'pessoa', status: 'em_andamento', status_desde: new Date(), prioridade: 'normal', competencia: '2026-11', prazo_legal: '2026-12-21', ...o } as never)} returning id`)[0]!.id)
  const enviar = async (c: C, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', e)) as any
  const PRAZO = { categoria: 'resposta_prazo', textos: ['{servico} de {competencia} vence em {vencimento}.'] }
  /** O modelo escrito antes de a categoria ir para o automático: a mesma mensagem tenta sair sozinha. */
  async function pronto(o: Record<string, unknown> = PRAZO) {
    const c = await cenario()
    const v = await conversa(c)
    const mod = await modelo(c, o)
    await configurar(c, { [String(o.categoria)]: 'automatico' })
    return { c, ...v, mod }
  }

  it('todas as variáveis do registro deste cliente: sai sozinha, com o valor do sistema', async () => {
    const { c, cv, de, mod } = await pronto()
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c) })).toMatchObject({ resultado: 'ok', dados: { texto: 'Apuração do Simples de 11/2026 vence em 21/12/2026.' } })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual(['Apuração do Simples de 11/2026 vence em 21/12/2026.'])
  })
  it('o valor escrito pelo integrante, ou o de outro cliente, não', async () => {
    const { c, cv, de, mod } = await pronto()
    const variaveis = { servico: 'Imposto', competencia: '11/2026', vencimento: '05/01/2027' }
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: mod, variaveis })).resultado).toBe('aguardando_aprovacao')
    const id = await tarefa(c)
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: id, variaveis: { vencimento: '05/01/2027' } })).toMatchObject({ codigo: 'VARIAVEL_DO_SISTEMA' })
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c, { cliente_id: 'c-2' }) })).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c, { competencia: null }) })).toMatchObject({ codigo: 'DADO_FALTANDO' })
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c, { status: 'concluida' }) })).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    // A frase posta no título da tarefa pelo integrante não vira dado.
    const dele = await tarefa(c, { titulo: 'Seu imposto é R$ 4.820' })
    await sql`insert into evento (escritorio_id, nome, ator_tipo, ferramenta, nivel, resultado, resultado_ref, origem, texto) values (${c.esc}, 'tarefa.criar', 'integrante', 'tarefa.criar', 'executar', 'ok', ${dele}, 'tela', 'x')`
    for (const registro_id of [dele, await tarefa(c, { origem: 'conversa' })]) expect((await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id })).resultado).toBe('aguardando_aprovacao')
    // Nem a quem não é contato do cliente, ainda que a conversa esteja ligada a ele.
    await sql`update contato_cliente set arquivado_em = now() where pessoa_id = ${cv.pessoa_id}`
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: id })).resultado).toBe('aguardando_aprovacao')
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
  })
  it('na saída, tudo é lido de novo: mudou o registro ou deixou de ser contato, não sai', async () => {
    const { c, cv, de, mod } = await pronto()
    const [a, b] = [await tarefa(c), await tarefa(c, { titulo: 'Folha' })]
    await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: a })
    await sql`update tarefa set prazo_legal = '2027-01-05' where id = ${a}`
    await expect(sql`update mensagem set extras = jsonb_set(extras, '{registro,valores,vencimento}', '"05/01/2027"') where escritorio_id = ${c.esc} and extras ? 'registro'`).rejects.toThrow('depois de gravada')
    await drenar(m, c.esc, c.id)
    await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: b })
    await sql`update contato_cliente set arquivado_em = now() where pessoa_id = ${cv.pessoa_id}`
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).map((x) => x.erro_codigo)).toEqual(['DADO_MUDOU', 'NAO_E_CONTATO'])
    // Resposta com dado que não diz de que registro veio também não.
    await sql`update contato_cliente set arquivado_em = null where pessoa_id = ${cv.pessoa_id}`
    await comEscritorio(m.sql, c.esc, (tx) => saidaDosIntegrantes(m.d)(tx, { escritorio_id: c.esc, conversa_id: cv.id, quem: { tipo: 'integrante', nome: 'Fiscal' }, autor: { tipo: 'integrante', id: null }, corpo: 'Vence amanhã.', extras: { tipo: 'mensagem_padronizada', categoria: 'resposta_prazo', modo: 'automatico' } }))
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).at(-1)).toMatchObject({ estado: 'falhou', erro_codigo: 'DADO_MUDOU' })
    expect(enviadas(de)).toHaveLength(0)
  })
  it('variável livre pede cartão em toda categoria, e a categoria com modelo assim não vai para o automático', async () => {
    const { c, cv, mod } = await pronto({ categoria: 'guia_emitida', textos: ['Aviso: {texto}'] })
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: mod, variaveis: { texto: 'pague R$ 4.820 hoje' } })).resultado).toBe('aguardando_aprovacao')
    // Nem misturada com as do registro.
    const misto = await pronto({ categoria: 'resposta_prazo', textos: ['{servico}: {texto}'] })
    expect((await enviar(misto.c, { conversa_id: misto.cv.id, modelo_id: misto.mod, registro_id: await tarefa(misto.c), variaveis: { texto: 'pague hoje' } })).resultado).toBe('aguardando_aprovacao')
    const ligarModo = (categoria: string) => chamar(m, c.esc, 'u-admin', 'envio_cliente.configurar', { categoria, modo: 'automatico' })
    expect(await ligarModo('guia_emitida')).toMatchObject({ codigo: 'MODELO_COM_VARIAVEL_LIVRE', mensagem: expect.stringContaining('{texto}') })
    expect(await ligarModo('resposta_guia')).toMatchObject({ resultado: 'ok' })
    const salvar = (categoria: string, textos: string[]) => chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Outro', textos, categoria })
    expect(await salvar('resposta_guia', ['Guia: {texto}'])).toMatchObject({ codigo: 'MODELO_COM_VARIAVEL_LIVRE' })
    expect(await salvar('resposta_guia', ['Guia: {documento}'])).toMatchObject({ resultado: 'ok' })
  })
  it('a guia que o cliente ainda não pode ver, ou que veio dele, não é "guia emitida"', async () => {
    const { c, cv, de, mod } = await pronto({ categoria: 'resposta_guia', textos: ['A guia {documento} está no app.'] })
    const guia = await arquivo(m, sql, c)
    const pedir = (registro_id?: string) => enviar(c, { conversa_id: cv.id, modelo_id: mod, ...(registro_id ? { registro_id } : { variaveis: { documento: 'DAS' } }) })
    await sql`update documento set visivel_ao_cliente = false where id = ${guia}`
    expect(await pedir(guia)).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    const dele = await (await manda(c, de)).doc()
    await sql`update documento set visivel_ao_cliente = true where id = ${dele.id}`
    expect(await pedir(dele.id)).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    await sql`update documento set visivel_ao_cliente = true where id = ${guia}`
    expect(await pedir(guia)).toMatchObject({ resultado: 'ok' })
    // Sem variável, a frase também afirma algo dele: pede o registro.
    const seca = await modelo(c, { categoria: 'resposta_guia', textos: ['A sua guia já saiu.'] })
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: seca })).resultado).toBe('aguardando_aprovacao')
  })
  it('o cartão guarda o dado que mostrou: se ele mudar antes de aprovar, não sai o outro', async () => {
    const { c, cv, mod } = await pronto()
    await configurar(c, { resposta_prazo: 'cartao' })
    const id = await tarefa(c)
    const k = await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: id })
    expect(k.resumo_humano).toContain('21/12/2026')
    await sql`update tarefa set prazo_legal = '2027-01-05' where id = ${id}`
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: k.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'DADO_MUDOU' })
  })
  it('resposta automática não se agenda', async () => {
    const { c, cv, mod } = await pronto()
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c), quando: new Date(Date.now() + 3 * 3_600_000).toISOString() })).toMatchObject({ codigo: 'DATA_INVALIDA' })
  })
})

describe('N7 e N8. o prazo do limite', () => {
  const recusa = (espera_s?: number) => ({ status: 429, corpo: { message: 'Too Many Requests' }, ...(espera_s ? { cabecalhos: { 'retry-after': String(espera_s) } } : {}) })
  const recusar = async (c: C, espera_s = 60) => { m.sim.falhar(/POST \/api\/sendText/, recusa(espera_s)); await drenar(m, c.esc, c.id) }
  const horas = async (c: C) => (await sql`select extract(epoch from now() - limite_desde) / 3600 as h from entrega_mensagem where escritorio_id = ${c.esc} order by criado_em, mensagem_id`).map((x) => (x.h === null ? null : Math.round(Number(x.h))))
  const recuar = (c: C, h: number) => sql`update entrega_mensagem set limite_desde = now() - make_interval(hours => ${h}), sair_em = now() where escritorio_id = ${c.esc} and limite_desde is not null`

  it('adiada por outro motivo, o prazo para: a primeira recusa da segunda-feira não é a última', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 60_000).toISOString() })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await recusar(c)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ natureza: 'iniciada', erro_codigo: 'LIMITE_EXTERNO', esperas_do_limite: 1 })
    // Restrito por três dias: ela espera por isso, não pelo limite.
    await sql`update canal set restrito_ate = now() + interval '62 hours' where id = ${c.id}`
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    const [e] = await entregasDe(sql, c.esc)
    expect(new Date(e.sair_em).getTime()).toBeGreaterThan(Date.now() + 60 * 3_600_000)
    // Passaram os três dias.
    await sql`update canal set restrito_ate = null where id = ${c.id}`
    await sql`update entrega_mensagem set sair_em = sair_em - interval '62 hours', limite_desde = limite_desde - interval '62 hours' where escritorio_id = ${c.esc}`
    await recusar(c)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', esperas_do_limite: 2 })
    await recuar(c, 25)
    await recusar(c)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'LIMITE_EXTERNO' })
    expect(enviadas(de)).toHaveLength(0)
  })
  it('com o número fora do ar, o prazo também para', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'um' })
    await recusar(c)
    const situacao = (s: 'caido' | 'conectado') => comEscritorio(m.sql, c.esc, async (tx) => mudarSituacao(m.d, tx, await lerCanal(tx, c.id, true), s, null))
    await situacao('caido')
    await sql`update canal set situacao_desde = now() - interval '30 hours' where id = ${c.id}`
    await recuar(c, 32)
    await situacao('conectado')
    expect(await horas(c)).toEqual([2])
    await recusar(c)
    expect((await entregasDe(sql, c.esc))[0].estado).toBe('na_fila')
  })
  it('as que esperam atrás contam o mesmo prazo, e quem as escreveu fica sabendo, uma vez cada', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const diz = (u: string, texto: string) => ok(m, c.esc, u, 'conversa.responder', { conversa_id: cv.id, texto })
    await diz('u-ana', 'um')
    await diz('u-bruno', 'dois')
    await diz('u-ana', 'três')
    await recusar(c, 5 * 3600)
    expect(await avisados(c)).toEqual(['u-ana', 'u-bruno'])
    await recuar(c, 20)
    await diz('u-gestora', 'quatro')
    await diz('u-bruno', 'cinco')
    await recusar(c, 5 * 3600)
    expect(await horas(c)).toEqual([20, 20, 20, 20, 20])
    expect(await avisados(c)).toEqual(['u-ana', 'u-bruno', 'u-gestora'])
    // No fim do prazo caem juntas, não uma por dia.
    await recuar(c, 25)
    for (let i = 0; i < 5; i++) m.sim.falhar(/POST \/api\/sendText/, recusa(60))
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).map((x) => x.estado)).toEqual(Array(5).fill('falhou'))
    expect(enviadas(de)).toHaveLength(0)
  })
  it('a da frente saiu: o prazo das outras recomeça', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    for (const texto of ['um', 'dois']) await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto })
    await recusar(c)
    await recuar(c, 23)
    await drenarCanal(m.d, c.esc, c.id, 1)
    expect(textos(de)).toEqual(['um'])
    expect(await sql`select limite_desde from entrega_mensagem where escritorio_id = ${c.esc} and estado = 'na_fila'`).toMatchObject([{ limite_desde: null }])
  })
})

describe('o modelo sem categoria', () => {
  it('é aviso: não vai a quem mandou "SAIR", nem se a pessoa escrever depois', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const mod = await modelo(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod })
    await escreve(m, c.sessao, { de, texto: 'SAIR', em: new Date(Date.now() - 5000) })
    await escreve(m, c.sessao, { de, texto: 'e o contrato?', em: new Date(Date.now() + 2000) })
    expect(await chamar(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod })).toMatchObject({ codigo: 'OPT_OUT' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ erro_codigo: 'OPT_OUT' })
  })
})
