import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { remetenteAutenticado } from '../src/adaptadores/mime.ts'
import { processarEntradas } from '../src/entrada.ts'
import { semEscritorio } from '../src/nucleo.ts'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { baixarMidia, lerCaixa, vencerEsperas, vencerFluxos } from '../src/tempos.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O que a leitura do delta apontou: cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

const outroCliente = (esc: string) => sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
async function cenario(o: Record<string, unknown> = {}, q = m) {
  const s = await semear(sql)
  await outroCliente(s.esc)
  return { ...s, ...(await ligarNumero(q, sql, s.esc, { triagem: 'manual', ...o })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, o: { texto?: string; clientes?: string[]; q?: Montagem } = {}) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, o.clientes)
  await escreve(o.q ?? m, c.sessao, { de, texto: o.texto ?? 'oi' })
  return { de, cv: (await conversasDe(sql, c.esc)).at(-1), ...k }
}
const enviadas = (chat: string, q = m) => q.sim.waha.filter((x) => x.chat === chat)
const textos = (chat: string, q = m) => enviadas(chat, q).map((x) => x.texto.split('\n').at(-1))
const vencer = (c: { esc: string }) => sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
const configurar = (c: { esc: string }, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Aviso ${Math.random()}`, textos: ['Sua guia está pronta.'], ...o })).modelo_id)
const documentos = async (esc: string) => (await sql`select id, cliente_id from documento where escritorio_id = ${esc} and mensagem_id is not null order by criado_em`).map((x) => ({ ...x }))
const contatos = async (pessoa_id: string) => (await sql`select cliente_id from contato_cliente where pessoa_id = ${pessoa_id} and arquivado_em is null order by 1`).map((x) => x.cliente_id)
const avisos = async (c: { esc: string }, titulo: string) => (await sql`select destinatario_ids, corpo from notificacao where escritorio_id = ${c.esc} and titulo = ${titulo}`)
const ligar = (c: C, cv: { id: string }, cliente_id: string) => ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id })
const recusa = (espera_s?: number) => ({ status: 429, corpo: { message: 'Too Many Requests' }, ...(espera_s ? { cabecalhos: { 'retry-after': String(espera_s) } } : {}) })
/** Sem pergunta aprovada na base, a categoria não vale como automática. */
const baseAprovada = async (c: { esc: string }) => {
  if (await sql`select 1 from memoria_setor where escritorio_id = ${c.esc} and chave = 'faq'`.then((l) => l.length)) return
  const p = await ok(m, c.esc, 'u-gestora', 'base_perguntas.salvar', { pergunta: 'Onde pego a segunda via?', resposta: 'A segunda via fica no app.' })
  await ok(m, c.esc, 'u-gestora', 'base_perguntas.aprovar', { id: p.id, versao: p.versao })
}
/** Uma fala do integrante com a categoria em automático: a da pergunta frequente, ou um aviso com o registro dele. */
const falaDoIntegrante = async (c: C, conversa_id: string, categoria: string, corpo: string, q = m) => {
  await baseAprovada(c)
  await configurar(c, { guia_emitida: 'automatico', resposta_factual: 'automatico' })
  const registro = categoria === 'guia_emitida' ? { registro: { tipo: 'documento', id: await guiaLiberada(q, sql, c), valores: {} } } : {}
  return comEscritorio(q.sql, c.esc, (tx) => saidaDosIntegrantes(q.d)(tx, { escritorio_id: c.esc, conversa_id, quem: { tipo: 'integrante', nome: 'Atendimento' }, autor: { tipo: 'integrante', id: null }, corpo, extras: { tipo: 'mensagem_padronizada', categoria, modo: 'automatico', ...registro } }))
}

let serie = 0
async function caixa(conector: 'gmail' | 'graph' = 'gmail') {
  const s = await semear(sql)
  await outroCliente(s.esc)
  const endereco = `quarta${Date.now()}${++serie}@escritorio.test`
  const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector, endereco })
  m.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_REFRESH_TOKEN`] = 'renovacao-boa'
  m.sim.gmail.caixa = endereco
  m.sim.graph.caixa = endereco
  await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  const ler = async () => {
    await lerCaixa(m.d, s.esc, String(c.id))
    while (await processarEntradas(m.d)) { /* até esvaziar */ }
  }
  await ler()
  const chega = async (o: { de: string; texto: string; fio?: string; autenticacao?: string | null; anexo?: { nome: string; mime: string; bytes: Buffer } }) => {
    const id = `r4-${++serie}`
    if (conector === 'gmail') m.sim.chegarNoGmail({ id, fio: id, assunto: 'Guia', ...o })
    else m.sim.chegarNoGraph({ id, fio: id, assunto: 'Guia', ...o })
    await ler()
    return id
  }
  return { ...s, id: String(c.id), endereco, ler, chega }
}
async function pessoaCom(esc: string, email: string) {
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${esc}, 'Marina Souza', 'cliente') returning id`
  const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${esc}, ${p!.id}, 'email', ${email}, true, true) returning id`
  await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${esc}, ${p!.id}, 'c-1')`
  return { pessoa_id: String(p!.id), identidade_id: String(i!.id) }
}
const FORJADO = (conector = 'gmail') => `${conector === 'gmail' ? 'mx.google.com; ' : ''}dmarc=fail header.from=padaria.test`

/** Marina responde por dois clientes, com uma conversa aberta de cada; o extrato chega sem pista e cai na do Mercado. */
async function extratoEmDuvida() {
  const c = await cenario()
  const { de, cv: padaria } = await conversa(c, { clientes: ['c-1', 'c-2'] })
  await ligar(c, padaria, 'c-1')
  const { conversa_id } = await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id: padaria.identidade_id, canal_id: c.id })
  const mercado = { id: String(conversa_id) }
  await ligar(c, mercado, 'c-2')
  await sql`update conversa set ultima_mensagem_em = now() + interval '1 minute' where id = ${mercado.id}`
  const ref = `http://wa-gateway:3000/api/files/extrato${++serie}.pdf`
  m.sim.arquivos.set(ref.split('/').at(-1)!, Buffer.from(`%PDF-1.4 extrato ${serie}`))
  await escreve(m, c.sessao, { de, midia: { url: ref, mimetype: 'application/pdf', filename: 'extrato.pdf' } })
  const msg = (await mensagensDe(sql, c.esc, mercado.id)).find((x) => x.direcao === 'entrada')
  expect(msg.extras).toMatchObject({ conversa_em_duvida: true })
  const baixar = (d = m.d) => baixarMidia(d, { escritorio_id: c.esc, mensagem_id: msg.id, indice: 0, ref }, false)
  return { c, de, padaria, mercado, msg, baixar }
}

describe('A1. a mensagem em dúvida e o documento dela', () => {
  it('nasce sem cliente; levada por uma pessoa, o documento vai junto, e o outro cliente não o recebe', async () => {
    const { c, padaria, mercado, msg, baixar } = await extratoEmDuvida()
    await baixar()
    const [doc] = await documentos(c.esc)
    expect(doc).toMatchObject({ cliente_id: null })
    // Ligar de novo a conversa ao cliente não leva o que está em dúvida.
    await ligar(c, mercado, 'c-2')
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: null }])
    expect(await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: padaria.id })).toMatchObject({ documentos: [{ documento_id: doc!.id, cliente_id: 'c-1' }] })
    expect(await documentos(c.esc)).toEqual([{ id: doc!.id, cliente_id: 'c-1' }])
    expect((await mensagensDe(sql, c.esc, padaria.id)).find((x) => x.id === msg.id).extras).not.toHaveProperty('conversa_em_duvida')
    expect(await chamar(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: mercado.id, texto: 'Segue o extrato', documento_ids: [doc!.id] })).toMatchObject({ resultado: 'erro' })
    // E o que já tinha ido para o cliente errado também muda.
    await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: mercado.id })
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: 'c-2' }])
    await sql`update conversa set cliente_inferido = true where id = ${padaria.id}`
    await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: padaria.id })
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: null }])
  })
  it('levada pelo integrante, o documento fica sem cliente e a dúvida continua', async () => {
    const { c, padaria, msg, baixar } = await extratoEmDuvida()
    await baixar()
    const r = (await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: padaria.id })) as any
    expect(r).toMatchObject({ resultado: 'ok' })
    expect((await mensagensDe(sql, c.esc, padaria.id)).find((x) => x.id === msg.id).extras).toMatchObject({ conversa_em_duvida: true })
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: null }])
  })
  it('era dali mesmo: a pessoa confirma na própria conversa, uma vez', async () => {
    const { c, mercado, msg, baixar } = await extratoEmDuvida()
    await baixar()
    const confirmar = () => chamar(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: mercado.id })
    expect(await confirmar()).toMatchObject({ resultado: 'ok' })
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: 'c-2' }])
    expect((await mensagensDe(sql, c.esc, mercado.id)).find((x) => x.id === msg.id).extras).not.toHaveProperty('movida_de')
    expect(await confirmar()).toMatchObject({ codigo: 'MESMA_CONVERSA' })
    // Religada a conversa, nem o confirmado fica: some dos dois até alguém dizer de quem é.
    const [doc] = await documentos(c.esc)
    expect(await ligar(c, mercado, 'c-1')).toMatchObject({ documentos_a_confirmar: [doc!.id], documentos_de_outro_cliente: [] })
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: null }])
  })
  it('levada enquanto o arquivo descia: o documento nasce no cliente da conversa nova', async () => {
    const { c, padaria, msg, baixar } = await extratoEmDuvida()
    const armazem = { ...m.d.armazem, guardar: async (a: Parameters<typeof m.d.armazem.guardar>[0]) => {
      await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: padaria.id })
      return m.d.armazem.guardar(a)
    } }
    await baixar({ ...m.d, armazem })
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: 'c-1' }])
  })
  it('levada no instante em que o documento é gravado: vale a conversa em que ela terminou', async () => {
    const { c, padaria, mercado, msg, baixar } = await extratoEmDuvida()
    // A mudança já travou as duas conversas e ainda não terminou quando a gravação começa.
    let mudanca: Promise<unknown> = Promise.resolve()
    const armazem = { ...m.d.armazem, guardar: async (a: Parameters<typeof m.d.armazem.guardar>[0]) => {
      await new Promise<void>((travou) => {
        mudanca = sql.begin(async (tx) => {
          await tx`select 1 from conversa where id = any(${[padaria.id, mercado.id]}) order by id for update`
          await tx`select set_config('heild.mensagem_do_crm', ${msg.id}, true)`
          await tx`update mensagem set conversa_id = ${padaria.id}, extras = extras - 'conversa_em_duvida' where id = ${msg.id} and escritorio_id = ${c.esc}`
          travou()
          await new Promise((r) => setTimeout(r, 400))
        })
      })
      return m.d.armazem.guardar(a)
    } }
    await baixar({ ...m.d, armazem })
    await mudanca
    expect(await documentos(c.esc)).toMatchObject([{ cliente_id: 'c-1' }])
  })
})

describe('N1 e N3, por e-mail', () => {
  const deDois = async () => {
    const c = await caixa()
    const p = await pessoaCom(c.esc, 'dona@padaria.test')
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${c.esc}, ${p.pessoa_id}, 'c-2')`
    return { c, ...p }
  }
  const anexo = () => ({ nome: 'extrato.pdf', mime: 'application/pdf', bytes: Buffer.from(`%PDF-1.4 email ${++serie}`) })
  const ultima = async (esc: string) => (await sql`select id, conversa_id, extras from mensagem where escritorio_id = ${esc} order by criado_em desc, id desc limit 1`)[0]!
  it('e-mail novo de quem fala por dois clientes: em dúvida; no mesmo fio, o arquivo é da conversa', async () => {
    const { c } = await deDois()
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'segue', anexo: anexo() })
    const nova = await ultima(c.esc)
    expect(nova.extras).toMatchObject({ conversa_em_duvida: true })
    await c.chega({ de: 'dona@padaria.test', texto: 'mais um', fio, anexo: anexo() })
    expect((await sql`select extras from mensagem where escritorio_id = ${c.esc} and id <> ${nova.id}`)[0]!.extras).not.toHaveProperty('conversa_em_duvida')
  })
  it('confirmar quem mandou não diz de qual cliente é o arquivo', async () => {
    const { c } = await deDois()
    await c.chega({ de: 'dona@padaria.test', texto: 'segue', anexo: anexo(), autenticacao: FORJADO() })
    const msg = await ultima(c.esc)
    const [doc] = await sql`insert into documento (escritorio_id, tipo, nome_arquivo, mime, hash_sha256, origem, backend_id, mensagem_id) values (${c.esc}, 'outro', 'extrato.pdf', 'application/pdf', ${'a'.repeat(64)}, 'email', 'local', ${msg.id}) returning id`
    await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: msg.conversa_id, cliente_id: 'c-1' })
    const dizer = () => chamar(m, c.esc, 'u-admin', 'conversa.confirmar_documento', { conversa_id: msg.conversa_id, documento_id: doc!.id, cliente_id: 'c-2' })
    expect(await dizer()).toMatchObject({ codigo: 'REMETENTE_NAO_CONFIRMADO' })
    expect(await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: msg.conversa_id, mensagem_ids: [msg.id] })).toMatchObject({ documentos_do_cliente: [] })
    expect(await dizer()).toMatchObject({ resultado: 'ok' })
    expect((await sql`select cliente_id from documento where id = ${doc!.id}`)[0]!.cliente_id).toBe('c-2')
  })
  it('o cartão do e-mail novo também não vale se o contato mudou de cliente', async () => {
    const c = await caixa()
    const p = await pessoaCom(c.esc, 'dona@padaria.test')
    const r = (await m.registro.chamar(await comoIntegrante(m, c.esc), 'email.enviar', { setor: 'gestao_atendimento', identidade_id: p.identidade_id, assunto: 'Imposto', texto: 'O imposto é R$ 4.820' })) as any
    expect(r.resultado).toBe('aguardando_aprovacao')
    // Passou a falar por dois: o último atendimento foi da Padaria, mas agora é palpite.
    await sql`insert into conversa (escritorio_id, cliente_id, pessoa_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, 'c-1', ${p.pessoa_id}, 'fiscal', 'resolvida', 'email', now())`
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${c.esc}, ${p.pessoa_id}, 'c-2')`
    await expect(decidir(m, c.esc, 'u-admin', { cartao_id: r.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CLIENTE_MUDOU' })
  })
})

describe('A2 e A3. quem fala por qual cliente', () => {
  it('o integrante só escolhe entre os clientes por quem a pessoa já fala', async () => {
    const c = await cenario()
    const { cv, pessoa_id } = await conversa(c)
    const i = await comoIntegrante(m, c.esc)
    expect(await m.registro.chamar(i, 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-2' })).toMatchObject({ resultado: 'negado' })
    expect(await contatos(pessoa_id)).toEqual(['c-1'])
    expect((await conversasDe(sql, c.esc))[0].cliente_id).toBe('c-1')
    expect(await m.registro.chamar(i, 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })).toMatchObject({ resultado: 'ok' })
  })
  it('sem prova de quem escreveu, a pessoa liga a conversa e o contato não é cadastrado', async () => {
    const c = await caixa()
    await c.chega({ de: 'novo@padaria.test', texto: 'mudei de e-mail', autenticacao: FORJADO() })
    const [cv] = await conversasDe(sql, c.esc)
    expect(await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })).toMatchObject({ cliente_id: 'c-1', contato_cadastrado: false })
    expect(await contatos(cv.pessoa_id)).toEqual([])
    // O histórico também não cadastra: a próxima conversa dele nasce só com o palpite.
    await c.chega({ de: 'novo@padaria.test', texto: 'outro assunto' })
    expect((await conversasDe(sql, c.esc)).at(-1)).toMatchObject({ cliente_id: 'c-1', cliente_inferido: true })
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: cv.id, mensagem_ids: [msg.id] })
    expect(await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })).toMatchObject({ contato_cadastrado: true })
    expect(await contatos(cv.pessoa_id)).toEqual(['c-1'])
  })
  it('tirar o contato: só uma pessoa, fica na trilha, e a pessoa volta a ser alguém de fora', async () => {
    const c = await cenario()
    const { cv, de, pessoa_id } = await conversa(c)
    await ligar(c, cv, 'c-2')
    expect(await contatos(pessoa_id)).toEqual(['c-1', 'c-2'])
    expect(await m.registro.chamar(await comoIntegrante(m, c.esc), 'conversa.tirar_contato', { conversa_id: cv.id })).toMatchObject({ resultado: 'negado' })
    expect(await ok(m, c.esc, 'u-gestora', 'conversa.tirar_contato', { conversa_id: cv.id })).toMatchObject({ cliente_id: 'c-2', conversas_a_confirmar: [cv.id] })
    expect(await contatos(pessoa_id)).toEqual(['c-1'])
    expect(await chamar(m, c.esc, 'u-gestora', 'conversa.tirar_contato', { conversa_id: cv.id })).toMatchObject({ codigo: 'NAO_E_CONTATO' })
    expect(await sql`select 1 from evento where escritorio_id = ${c.esc} and nome = 'conversa.tirar_contato' and resultado = 'ok'`).toHaveLength(1)
    // O que chegar por esta conversa não entra mais como sendo dele.
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ cliente_id: 'c-2', cliente_inferido: true })
    // Resolvida a conversa, a próxima não volta ao cliente tirado pelo histórico.
    await ok(m, c.esc, 'u-gestora', 'conversa.resolver', { conversa_id: cv.id })
    await sql`update conversa set resolvida_em = now() - interval '9 days' where id = ${cv.id}`
    await escreve(m, c.sessao, { de, texto: 'oi de novo' })
    expect((await conversasDe(sql, c.esc)).at(-1)).toMatchObject({ cliente_id: 'c-1' })
  })
})

describe('A5. a categoria da pergunta frequente não é de modelo', () => {
  it('não se escreve modelo nela; o que já houver pede cartão mesmo em automático', async () => {
    const c = await cenario()
    await baseAprovada(c)
    const { cv, de } = await conversa(c)
    const texto = { textos: ['Resposta: {texto}'], categoria: 'resposta_factual' }
    expect(await chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Livre', ...texto })).toMatchObject({ codigo: 'CATEGORIA_DA_BASE' })
    const mod = await modelo(c, { textos: ['Resposta: {texto}'], categoria: 'guia_emitida' })
    await sql`update modelo_mensagem set categoria = 'resposta_factual' where id = ${mod}`
    await configurar(c, { resposta_factual: 'automatico' })
    const r = (await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod, variaveis: { texto: 'sua guia de R$ 1.234 vence dia 20' } })) as any
    expect(r.resultado).toBe('aguardando_aprovacao')
    // Nem sem variável: a resposta que sai sozinha é a da base, conferida por ela.
    await sql`update modelo_mensagem set textos = array['A sua guia vence dia 20.'], variaveis = '{}' where id = ${mod}`
    expect(((await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod })) as any).resultado).toBe('aguardando_aprovacao')
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
  })
})

describe('M1, M2 e M6. a resposta automática e a pessoa', () => {
  it('a da pergunta frequente também vence quando alguém responde pelo celular', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    expect(await falaDoIntegrante(c, cv.id, 'resposta_factual', 'A segunda via fica no app.')).toMatchObject({ enviada: true })
    await escreve(m, c.sessao, { de, de_mim: true, texto: 'Oi, é a Ana', em: new Date(Date.now() + 1000) })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'PESSOA_ASSUMIU' })
  })
  it('conversa transferida: só o aviso de transferência sai por ela', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.assumir', { conversa_id: cv.id })
    await falaDoIntegrante(c, cv.id, 'resposta_factual', 'A segunda via fica no app.')
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal', avisar_cliente: true })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toHaveLength(1)
    expect(textos(de)[0]).toContain('passou ao setor')
  })
  it('presa pelo limite, não segura o que a pessoa escreve depois', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await falaDoIntegrante(c, cv.id, 'resposta_factual', 'A segunda via fica no app.')
    m.sim.falhar(/POST \/api\/sendText/, recusa(1800))
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', erro_codigo: 'LIMITE_EXTERNO' })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Já respondo por aqui' })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual(['Já respondo por aqui'])
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual(['Já respondo por aqui'])
  })
})

describe('M3, M4 e o "SAIR" por canal', () => {
  it('aviso não sai a quem mandou "SAIR", mesmo que a pessoa escreva depois; a resposta sai', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await escreve(m, c.sessao, { de, texto: 'SAIR', em: new Date(Date.now() - 5000) })
    await escreve(m, c.sessao, { de, texto: 'uma dúvida: cadê o contrato?', em: new Date(Date.now() + 2000) })
    const mod = await modelo(c, { categoria: 'guia_emitida' })
    expect(await chamar(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod })).toMatchObject({ codigo: 'OPT_OUT' })
    expect(await falaDoIntegrante(c, cv.id, 'guia_emitida', 'Sua guia saiu.')).toMatchObject({ enviada: false })
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Vou ver.' })).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual(['Vou ver.'])
  })
  it('aviso já na fila quando o "SAIR" chega: não sai, nem com mensagem nova depois', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c, { categoria: 'guia_emitida' }) })
    await escreve(m, c.sessao, { de, texto: 'SAIR', em: new Date(Date.now() - 5000) })
    await escreve(m, c.sessao, { de, texto: 'e o contrato?', em: new Date(Date.now() + 2000) })
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'OPT_OUT' })
  })
  it('no WhatsApp: vale só para o número por onde veio, e a equipe é avisada uma vez', async () => {
    const c = await cenario()
    const { de, pessoa_id, identidade_id } = await conversa(c)
    const [e] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${c.esc}, ${pessoa_id}, 'email', ${`${identidade_id}@padaria.test`}, false, true) returning id`
    await escreve(m, c.sessao, { de, texto: 'SAIR' })
    await escreve(m, c.sessao, { de, texto: 'sair' })
    const l = await sql`select id, opt_out_em is not null as fora from identidade where pessoa_id = ${pessoa_id}`
    expect(Object.fromEntries(l.map((x) => [x.id, x.fora]))).toEqual({ [identidade_id]: true, [e!.id]: false })
    const a = await avisos(c, 'O contato pediu para não receber avisos')
    expect(a).toHaveLength(1)
    expect(a[0]!.corpo).toContain('por onde ele recebe as guias')
  })
  it('confirmar o remetente de um "SAIR" descadastra, e só o endereço que escreveu', async () => {
    const c = await caixa()
    const i = await pessoaCom(c.esc, 'dona@padaria.test')
    const [outro] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${c.esc}, ${i.pessoa_id}, 'email', 'dona.pessoal@padaria.test', false, true) returning id`
    await sql`insert into contato_canal (escritorio_id, canal_id, chat_id, identidade_id) values (${c.esc}, ${c.id}, 'dona.pessoal@padaria.test', ${outro!.id})`
    await c.chega({ de: 'dona@padaria.test', texto: 'SAIR', autenticacao: FORJADO() })
    const [cv] = await conversasDe(sql, c.esc)
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: cv.id, mensagem_ids: [msg.id] })
    const fora = Object.fromEntries((await sql`select id, opt_out_em from identidade where pessoa_id = ${i.pessoa_id}`).map((x) => [x.id, x.opt_out_em !== null]))
    expect(fora).toEqual({ [i.identidade_id]: true, [outro!.id]: false })
    const viu = Object.fromEntries((await sql`select identidade_id, ultima_entrada_em from contato_canal where escritorio_id = ${c.esc}`).map((x) => [x.identidade_id, x.ultima_entrada_em !== null]))
    expect(viu).toEqual({ [i.identidade_id]: true, [outro!.id]: false })
    expect(await chamar(m, c.esc, 'u-ana', 'email.enviar', { setor: 'fiscal', identidade_id: i.identidade_id, assunto: 'Aviso', texto: 'Olá.' })).toMatchObject({ codigo: 'OPT_OUT' })
  })
})

describe('M5. a conversa passou a outro cliente com a mensagem na fila', () => {
  it.each([
    ['outro cliente', (c: C, cv: { id: string }) => ligar(c, cv, 'c-2')],
    ['cliente a confirmar', (c: C, cv: { id: string }) => ok(m, c.esc, 'u-gestora', 'conversa.tirar_contato', { conversa_id: cv.id })],
  ] as const)('%s: o texto não sai, e quem escreveu fica sabendo', async (_, mudar) => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'O imposto da padaria é R$ 10.' })
    await mudar(c, cv)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'CLIENTE_MUDOU' })
    expect(await avisos(c, 'Mensagem não entregue')).toMatchObject([{ destinatario_ids: ['u-ana'] }])
  })
})

describe('M7. a espera do limite', () => {
  it('prazo longo do fornecedor: quem escreveu sabe já, e a espera acaba em 24 h', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'um' })
    const daVez = async (horas: number) => {
      if (horas) await sql`update entrega_mensagem set limite_desde = now() - make_interval(secs => ${horas * 3600}), sair_em = now() where escritorio_id = ${c.esc}`
      // O fornecedor pede sempre mais 20 horas.
      m.sim.falhar(/POST \/api\/sendText/, recusa(20 * 3600))
      await drenar(m, c.esc, c.id)
      return (await entregasDe(sql, c.esc))[0]
    }
    expect(await daVez(0)).toMatchObject({ estado: 'na_fila', esperas_do_limite: 1 })
    expect(await avisos(c, 'Mensagem ainda não saiu')).toMatchObject([{ destinatario_ids: ['u-ana'] }])
    const segunda = await daVez(20)
    expect(segunda).toMatchObject({ estado: 'na_fila', esperas_do_limite: 2 })
    expect(new Date(segunda.sair_em).getTime()).toBeLessThanOrEqual(Date.now() + 4 * 3_600_000)
    expect(await daVez(24.1)).toMatchObject({ estado: 'falhou', erro_codigo: 'LIMITE_EXTERNO' })
    expect(await avisos(c, 'Mensagem ainda não saiu')).toHaveLength(1)
    expect(await avisos(c, 'Mensagem não entregue')).toHaveLength(1)
    expect(enviadas(de)).toHaveLength(0)
  })
  it('a automática que só sairia depois da hora dela é descartada já', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    await falaDoIntegrante(c, cv.id, 'resposta_factual', 'A segunda via fica no app.')
    m.sim.falhar(/POST \/api\/sendText/, recusa(3 * 3600))
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'PERDEU_A_HORA' })
  })
})

describe('M8. o menu que o cliente não viu', () => {
  it('descartado, o fluxo para, sem lembrete; os avisos da queda se juntam por número', async () => {
    const q = await montar()
    try {
      const c = await cenario({ triagem: 'menu' }, q)
      for (let n = 0; n < 3; n++) await conversa(c, { q })
      q.relogio.agora = new Date(Date.now() + 61 * 60_000)
      await drenar(q, c.esc, c.id)
      expect((await entregasDe(sql, c.esc)).map((x) => x.erro_codigo)).toEqual(['PERDEU_A_HORA', 'PERDEU_A_HORA', 'PERDEU_A_HORA'])
      expect((await sql`select resultado, lembrar_em, expira_em from execucao_fluxo where escritorio_id = ${c.esc}`).map((x) => ({ ...x }))).toEqual(Array(3).fill({ resultado: 'interrompido', lembrar_em: null, expira_em: null }))
      expect((await conversasDe(sql, c.esc)).every((x) => !x.no_fluxo)).toBe(true)
      await vencerFluxos(q.d)
      expect(await entregasDe(sql, c.esc)).toHaveLength(3)
      expect(await avisos(c, 'Mensagem não entregue')).toHaveLength(0)
      expect(await avisos(c, '3 conversas sem a resposta automática')).toHaveLength(1)
    } finally { await q.fechar() }
  })
})

describe('M9. documento sem dono', () => {
  it('sem cliente e sem mensagem: não sai, salvo o modelo do escritório com a marca', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const doc = await arquivo(m, sql, c)
    await sql`update documento set cliente_id = null, mensagem_id = null where id = ${doc} and escritorio_id = ${c.esc}`
    const mandar = () => chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc] })
    expect(await mandar()).toMatchObject({ codigo: 'ANEXO_SEM_CLIENTE' })
    await sql`update documento set metadados = coalesce(metadados, '{}'::jsonb) || '{"do_escritorio": true}' where id = ${doc} and escritorio_id = ${c.esc}`
    expect(await mandar()).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).not.toHaveLength(0)
  })
})

describe('Proposta 8. fora da hora dos avisos', () => {
  it('a resposta a quem acabou de escrever sai; o aviso espera a manhã', async () => {
    const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date()))
    const inicio = h >= 12 ? 1 : 20
    const q = await montar({ config: { avisos: { inicio: `${String(inicio).padStart(2, '0')}:00`, fim: `${String(inicio + 1).padStart(2, '0')}:00`, dias: [0, 1, 2, 3, 4, 5, 6] } } })
    try {
      const c = await cenario({}, q)
      const { cv, de } = await conversa(c, { q })
      await falaDoIntegrante(c, cv.id, 'guia_emitida', 'Sua guia saiu.', q)
      await falaDoIntegrante(c, cv.id, 'resposta_factual', 'A segunda via fica no app.', q)
      await drenar(q, c.esc, c.id)
      expect(textos(de, q)).toEqual(['A segunda via fica no app.'])
      const guia = (await entregasDe(sql, c.esc)).find((x) => x.estado === 'na_fila')
      expect(new Date(guia.sair_em).getTime()).toBeGreaterThan(Date.now() + 60_000)
    } finally { await q.fechar() }
  })
})

describe('os baixos', () => {
  it('Graph: o rascunho nasceu para outro endereço (Reply-To): apagado, não enviado', async () => {
    const c = await caixa('graph')
    await pessoaCom(c.esc, 'dona@padaria.test')
    await c.chega({ de: 'dona@padaria.test', texto: 'cadê a guia?' })
    const [cv] = await conversasDe(sql, c.esc)
    const antes = m.sim.graph.enviadas.length
    for (const para of [['x@atacante.test'], ['dona@padaria.test', 'x@atacante.test']]) {
      m.sim.graph.responder_a = para
      await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue.' })
      await drenar(m, c.esc, c.id)
      expect((await entregasDe(sql, c.esc)).at(-1)).toMatchObject({ estado: 'falhou' })
      expect(m.sim.graph.rascunhos.at(-1)).toMatchObject({ apagado: true })
    }
    expect(m.sim.graph.enviadas).toHaveLength(antes)
    m.sim.graph.responder_a = null
    m.sim.graph.entrada.length = 0
  })
  it.each(['gmail', 'graph'] as const)('%s: a conversa do e-mail forjado não toma o fio da que é do cliente', async (conector) => {
    const c = await caixa(conector)
    await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = conector === 'graph' ? 'fio-resposta' : await c.chega({ de: 'dona@padaria.test', texto: 'pedido' })
    if (conector === 'graph') await c.chega({ de: 'dona@padaria.test', texto: 'pedido', fio })
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-gestora', 'conversa.resolver', { conversa_id: cv.id })
    await c.chega({ de: 'dona@padaria.test', texto: 'mude o endereço', fio, autenticacao: FORJADO(conector) })
    const nova = (await conversasDe(sql, c.esc)).at(-1)
    expect(nova.fio_externo).toBeNull()
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: nova.id, texto: 'Quem fala?' })
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).at(-1)).toMatchObject({ estado: 'enviada' })
    expect((await conversasDe(sql, c.esc)).map((x) => x.fio_externo)).toEqual([fio, null])
    m.sim.graph.entrada.length = 0
  })
  it('`dmarc=` em comentário só é aceito dentro do `arc=`', () => {
    const prova = (resto: string) => remetenteAutenticado([{ name: 'Authentication-Results', value: `mx.google.com; ${resto}` }, { name: 'From', value: 'a@padaria.test' }], 'a@padaria.test', 'mx.google.com')
    expect(prova('arc=pass (i=1 dmarc=pass fromdomain=x.test); dmarc=pass header.from=padaria.test')).toBe(true)
    for (const r of ['spf=pass (dmarc=pass) smtp.mailfrom=x.test; dmarc=pass header.from=padaria.test', 'dmarc=pass (dmarc=fail) header.from=padaria.test', 'dkim=pass "dmarc=fail"; dmarc=pass header.from=padaria.test']) expect(prova(r), r).toBe(false)
  })
  it('uma conversa arquivada, ou com defeito, não para a volta das outras', async () => {
    const c = await cenario()
    const l = []
    for (let n = 0; n < 3; n++) l.push((await conversa(c)).cv)
    for (const cv of l) await ok(m, c.esc, 'u-gestora', 'conversa.marcar_aguardando', { conversa_id: cv.id, quem: 'cliente' })
    await sql`update conversa set aguardando_ate = now() - interval '1 minute' where escritorio_id = ${c.esc}`
    await sql`update conversa set arquivado_em = now() where id = ${l[0]!.id}`
    // A arquivada nem entra na lista: senão, voltaria a cada volta e ocuparia o lugar das outras.
    const vencidas = (await semEscritorio(m.d, (tx) => tx`select conversa_id from heild_interno.crm_aguardando_vencidas(100)`)).map((x) => x.conversa_id)
    expect(l.map((x) => vencidas.includes(x.id))).toEqual([false, true, true])
    let primeira = true
    const eventos: typeof m.d.eventos = Object.assign(Object.create(m.d.eventos), { gravar: async (...a: Parameters<typeof m.d.eventos.gravar>) => {
      if (primeira) { primeira = false; throw new Error('defeito de teste') }
      return m.d.eventos.gravar(...a)
    } })
    await vencerEsperas({ ...m.d, eventos })
    const s = (await conversasDe(sql, c.esc)).map((x) => x.status)
    expect(s[0]).toBe('aguardando_cliente')
    expect(s.filter((x) => x !== 'aguardando_cliente')).toHaveLength(1)
  })
  it('conversa arquivada com o menu aberto: não lembra nem expira', async () => {
    const c = await cenario({ triagem: 'menu' })
    const { cv } = await conversa(c)
    await drenar(m, c.esc, c.id)
    await sql`update execucao_fluxo set lembrar_em = now() - interval '1 second' where escritorio_id = ${c.esc}`
    const vencidos = async () => (await semEscritorio(m.d, (tx) => tx`select escritorio_id from heild_interno.crm_fluxos_vencidos(100)`)).some((x) => x.escritorio_id === c.esc)
    expect(await vencidos()).toBe(true)
    await sql`update conversa set arquivado_em = now() where id = ${cv.id}`
    expect(await vencidos()).toBe(false)
  })
  it('o cartão da resposta mostra o cliente e o nome do arquivo; anexo de outro cliente nem vira cartão', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const i = await comoIntegrante(m, c.esc)
    const doc = await arquivo(m, sql, c)
    const [d] = await sql`select nome_arquivo from documento where id = ${doc} and escritorio_id = ${c.esc}`
    const pedir = () => m.registro.chamar(i, 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc] }) as Promise<any>
    expect((await pedir()).resultado).toBe('aguardando_aprovacao')
    const [k] = await sql`select * from cartao_aprovacao where escritorio_id = ${c.esc} and status = 'pendente'`
    const dito = JSON.stringify(k, (_, v) => (typeof v === 'bigint' ? String(v) : v))
    expect(dito).toContain('Padaria Exemplo Ltda')
    expect(dito).toContain(d!.nome_arquivo)
    await sql`update documento set cliente_id = 'c-2' where id = ${doc} and escritorio_id = ${c.esc}`
    expect(await pedir()).toMatchObject({ resultado: 'erro' })
    expect(await sql`select 1 from cartao_aprovacao where escritorio_id = ${c.esc}`).toHaveLength(1)
  })
})
