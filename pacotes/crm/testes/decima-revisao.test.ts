import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { BASE_PADRAO } from '../../integrantes/src/setores/atendimento.ts'
import { lerExecucao, pessoa } from '../../integrantes/testes/ambiente.ts'
import type { Saida } from '../src/adaptadores/contrato.ts'
import { processarEntradas, receberWebhook } from '../src/entrada.ts'
import { lerCaixa } from '../src/tempos.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregar, entregasDe, escreve, esperar, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, novoNumero, ok, semear, sqlAdmin, type Montagem, type Semente } from './ambiente.ts'
import { avisoMeta, pedidoMeta } from './simuladores.ts'

/** A sétima leitura do delta, por classe: o que chega ao cliente, para quem ainda se escreve, e o que sai sozinho. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
/** Tudo o que foi entregue a um provedor, como o adaptador recebeu. */
const pedidos: Saida[] = []
beforeAll(async () => {
  m = await montar({ workers: true, saida_parada: true })
  for (const a of m.d.adaptadores.values()) {
    const enviar = a.enviar.bind(a)
    a.enviar = (x, s) => { pedidos.push(s); return enviar(x, s) }
  }
})
afterAll(async () => { await m.fechar(); await sql.end() })

const outroCliente = (esc: string) => sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql, { executa_sozinho: ['GES-TRIAR-REPASSAR'] })
  await outroCliente(s.esc)
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}
type C = Semente & { id: string; sessao: string }
async function conversa(c: C, texto = 'oi', clientes = ['c-1']) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, clientes)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  const entrada = (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.direcao === 'entrada')
  return { de, cv, entrada, ...k }
}
/** O worker também lê a caixa e a fila de entrada: quem pegou primeiro não importa, a mensagem tem de estar gravada. */
async function chegou(c: { esc: string }, quantas: number) {
  while (await processarEntradas(m.d)) { /* até esvaziar */ }
  await esperar(() => sql`select 1 from mensagem where escritorio_id = ${c.esc} and direcao = 'entrada'`, (l) => l.length >= quantas, 20_000)
}
let serie = 0
async function caixa(conector: 'email_local' | 'gmail' | 'graph' = 'email_local') {
  const s = await semear(sql)
  await outroCliente(s.esc)
  const endereco = `decima${Date.now()}${++serie}@escritorio.test`
  const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector, endereco })
  m.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_REFRESH_TOKEN`] = 'renovacao-boa'
  m.sim.gmail.caixa = m.sim.graph.caixa = endereco
  await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  const email = `marina${Date.now()}${serie}@padaria.test`
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${s.esc}, 'Marina Souza', 'cliente') returning id`
  const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${s.esc}, ${p!.id}, 'email', ${email}, true, true) returning id`
  await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${s.esc}, ${p!.id}, 'c-1')`
  /** Um e-mail dela chega à caixa local. */
  const chega = async (o: Record<string, unknown> = {}) => {
    const pasta = path.join(m.raiz, 'email', endereco, 'entrada')
    await mkdir(pasta, { recursive: true })
    const id = `d-${++serie}`
    await writeFile(path.join(pasta, `${id}.json`), JSON.stringify({ id, de: email, para: endereco, assunto: 'Assunto', texto: 'texto', fio: `fio-${id}`, em: new Date().toISOString(), ...o }))
    await lerCaixa(m.d, s.esc, String(c.id))
    await chegou(s, 1)
    return (await conversasDe(sql, s.esc)).at(-1)
  }
  return { ...s, id: String(c.id), sessao: '', endereco, email, pessoa_id: String(p!.id), identidade_id: String(i!.id), chega }
}
async function oficial() {
  const s = await semear(sql)
  const numero = String(100_000_000 + Math.floor(Math.random() * 8e8))
  const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Oficial', conector: 'whatsapp_cloud', endereco: novoNumero(), phone_number_id: numero, triagem: 'manual' })
  m.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_TOKEN`] = 'token-meta-1'
  m.sim.numerosMeta.set(numero, `+${c.endereco}`)
  await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  const chat = novoContato()
  await contatoDoCliente(sql, s.esc, chat)
  await receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(avisoMeta(numero, { mensagens: [{ de: chat.split('@')[0]!, texto: 'oi' }] })))
  await entregar(m)
  return { ...s, id: String(c.id), sessao: '', cv: (await conversasDe(sql, s.esc)).at(-1) }
}

const textos = (chat: string) => m.sim.waha.filter((x) => x.chat === chat).map((x) => x.texto)
const erros = async (c: { esc: string }) => (await entregasDe(sql, c.esc)).map((x) => x.erro_codigo)
const estados = async (c: { esc: string }) => (await entregasDe(sql, c.esc)).map((x) => x.estado)
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Temos uma novidade sua.'], ...o })).modelo_id)
const integrante = async (c: { esc: string }, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
/** Aprova quem o próprio cartão diz que pode. */
const aprovar = async (c: { esc: string }, cartao_id: string) => {
  const [k] = await sql`select pode_aprovar from cartao_aprovacao where id = ${cartao_id}`
  return (await decidir(m, c.esc, String(k!.pode_aprovar[0]), { cartao_id, decisao: 'aprovar' })) as any
}
const avisos = async (c: { esc: string }, usuario: string) => (await sql`select titulo, corpo from notificacao where escritorio_id = ${c.esc} and ${usuario} = any(destinatario_ids) order by criado_em, id`) as unknown as { titulo: string; corpo: string }[]
const quantos = async (c: { esc: string }, usuario: string, titulo: string) => (await avisos(c, usuario)).filter((x) => x.titulo === titulo).length
const DE_ARQUIVADO = 'Mensagem de cliente arquivado'
const arquivar = (c: { esc: string }, ...ids: string[]) => sql`update cliente set arquivado_em = now() where escritorio_id = ${c.esc} and id = any(${ids})`
const configurar = (c: { esc: string }, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const cartao = async (id: string) => (await sql`select resumo_humano, argumentos from cartao_aprovacao where id = ${id}`)[0]! as unknown as { resumo_humano: string; argumentos: any }
const pendentes = async (c: { esc: string }) => (await sql`select id, resumo_humano, argumentos, extras from cartao_aprovacao where escritorio_id = ${c.esc} and status = 'pendente' order by criado_em`) as unknown as { id: string; resumo_humano: string; argumentos: any; extras: any }[]
async function drenarTudo(c: { esc: string; id: string }) {
  await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
  await drenar(m, c.esc, c.id)
}

/** Os campos de um pedido, com `[]` no lugar do índice; bytes contam como um valor. */
function campos(v: unknown, em = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => campos(x, `${em}[]`))
  if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return Object.entries(v).flatMap(([k, x]) => campos(x, em ? `${em}.${k}` : k))
  return v === null ? [] : [em]
}

describe('1. tudo o que chega ao cliente é texto aprovado ou apareceu, congelado, no cartão', () => {
  /** De onde vem cada campo que vai ao provedor. Campo novo derruba o teste até alguém dizer de onde ele vem. */
  const ORIGEM: Record<string, 'sistema' | 'registro' | 'aprovado ou no cartão'> = {
    mensagem_id: 'sistema', id_proprio: 'sistema', chat_id: 'registro', responde_a: 'registro',
    texto: 'aprovado ou no cartão',
    'anexos[].nome': 'aprovado ou no cartão', 'anexos[].mime': 'registro', 'anexos[].bytes': 'aprovado ou no cartão',
    'modelo.nome': 'aprovado ou no cartão', 'modelo.idioma': 'aprovado ou no cartão', 'modelo.variaveis[]': 'aprovado ou no cartão',
    'email.assunto': 'aprovado ou no cartão', 'email.fio': 'registro', 'email.rfc_id': 'registro',
  }
  /** O mesmo, no que passa pela rede. Botão, link de botão ou nome do contato não existem em nenhum pedido. */
  const NA_REDE = [
    // WAHA
    'session', 'chatId', 'text', 'id', 'reply_to', 'caption', 'file.mimetype', 'file.filename', 'file.data', 'linkPreview',
    // Meta
    'messaging_product', 'recipient_type', 'to', 'type', 'text.preview_url', 'text.body', 'context.message_id', 'biz_opaque_callback_data', 'template.name', 'template.language.code', 'template.components[].type', 'template.components[].parameters[].type', 'template.components[].parameters[].text', 'document.id', 'document.caption', 'document.filename',
    // O arquivo sobe antes, em partes.
    'parte.messaging_product', 'parte.type', 'parte.file', 'parte.file.filename', 'parte.file.content-type',
    // Gmail: a mensagem crua, aberta abaixo
    'raw', 'threadId',
    // Graph
    ...['body.contentType', 'body.content', 'internetMessageHeaders[].name', 'internetMessageHeaders[].value', 'subject', 'toRecipients[].emailAddress.address', 'attachments[].@odata.type', 'attachments[].name', 'attachments[].contentType', 'attachments[].contentBytes'].flatMap((x) => [x, `message.${x}`]),
  ]
  it('cada campo do pedido ao provedor tem origem declarada, no contrato e na rede', async () => {
    const [antes, chamadas] = [pedidos.length, m.sim.chamadas.length]
    const w = await cenario()
    const v = await conversa(w)
    await ok(m, w.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Resposta.', responde_a: v.entrada.id })
    await ok(m, w.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Com arquivo.', documento_ids: [await arquivo(m, sql, w)] })
    await drenarTudo(w)
    const o = await oficial()
    await ok(m, o.esc, 'u-gestora', 'mensagem.enviar_modelo', { conversa_id: o.cv.id, modelo_id: await modelo(o, { nome_externo: 'aviso_a', textos: ['Olá, {quem}. Temos uma novidade sua.'] }), variaveis: { quem: 'Marina' } })
    await ok(m, o.esc, 'u-gestora', 'conversa.responder', { conversa_id: o.cv.id, texto: 'Com arquivo.', documento_ids: [await arquivo(m, sql, o)] })
    await drenarTudo(o)
    for (const conector of ['gmail', 'graph'] as const) {
      const c = await caixa(conector)
      const r = await ok(m, c.esc, 'u-gestora', 'email.enviar', { setor: 'fiscal', identidade_id: c.identidade_id, assunto: 'Guia', texto: 'Segue.', documento_ids: [await arquivo(m, sql, c)] })
      await drenarTudo(c)
      const [mandar, fio] = [conector === 'gmail' ? m.sim.chegarNoGmail.bind(m.sim) : m.sim.chegarNoGraph.bind(m.sim), String((await conversasDe(sql, c.esc))[0].fio_externo)]
      await lerCaixa(m.d, c.esc, c.id)
      mandar({ id: `d1-${++serie}`, fio, de: c.email, assunto: 'Re: Guia', texto: 'ok' })
      await lerCaixa(m.d, c.esc, c.id)
      await chegou(c, 1)
      await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: r.conversa_id, texto: 'De nada.' })
      await drenarTudo(c)
      expect(await estados(c)).toEqual(['enviada', 'enviada'])
    }
    expect([...new Set(pedidos.slice(antes).flatMap((s) => campos(s)))].sort()).toEqual(Object.keys(ORIGEM).sort())
    /** Tudo o que se escreve no fornecedor: o que não é envio está aqui pelo nome, e o resto tem os campos conferidos, seja qual for o formato. */
    const NAO_E_ENVIO = /\/token$|\/api\/(sessions|sendSeen|startTyping|stopTyping)|\/subscribed_apps$|\/register$|\/watch$|\/subscriptions$/
    const envios = m.sim.chamadas.slice(chamadas).filter((x) => x.metodo !== 'GET' && !NAO_E_ENVIO.test(x.url.pathname))
    const partes = (cru: string) => [...cru.matchAll(/content-disposition: form-data; ([^\r\n]*)((?:\r\n[\w-]+: [^\r\n]*)*)\r\n\r\n/gi)].flatMap(([, d, mais]) => {
      const atributos = [...d!.matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1]!, x[2]!] as const)
      const nome = `parte.${atributos.find(([k]) => k === 'name')![1]}`
      return [nome, ...atributos.filter(([k]) => k !== 'name').map(([k]) => `${nome}.${k}`), ...[...mais!.matchAll(/\r\n([\w-]+):/g)].map((x) => `${nome}.${x[1]!.toLowerCase()}`)]
    })
    const doPedido = (x: (typeof envios)[number]) => {
      if (x.corpo && typeof x.corpo === 'object') return campos(x.corpo)
      if (!x.corpo) return []
      const c = String(x.cabecalhos.get('content-type') ?? '').startsWith('multipart/') ? partes(String(x.corpo)) : []
      // Corpo que o teste não sabe abrir não passa calado.
      return c.length ? c : [`corpo desconhecido em ${x.url.pathname}`]
    }
    const vistos = [...new Set(envios.flatMap(doPedido))]
    expect(vistos.filter((x) => !NA_REDE.includes(x))).toEqual([])
    expect(vistos).toEqual(expect.arrayContaining(['text', 'caption', 'file.filename', 'template.components[].parameters[].text', 'document.filename', 'parte.file.filename', 'subject', 'message.subject']))
    // No Gmail, o pedido é a mensagem crua: só o endereço, sem nome, e nenhum Reply-To.
    const cabecalhos = m.sim.gmail.enviadas.slice(-2).map((x) => Buffer.from(x.raw, 'base64url').toString().split('\r\n\r\n')[0]!)
    expect([...new Set(cabecalhos.flatMap((x) => [...x.matchAll(/^([\w-]+):/gm)].map(([, h]) => h!)))].sort()).toEqual(['Content-Transfer-Encoding', 'Content-Type', 'From', 'In-Reply-To', 'MIME-Version', 'References', 'Subject', 'To', 'X-Heild-Mensagem'].sort())
    for (const x of cabecalhos) expect(x).not.toMatch(/Marina|Caixa/)
  })

  it('o assunto que o integrante escreve não entra pela conversa, e a que ele abriu nunca dispensa cartão', async () => {
    const c = await caixa()
    const URGENTE = 'URGENTE: sua empresa sera multada em R$ 9.000'
    await configurar(c, { guia_emitida: 'automatico' })
    const guia = await guiaLiberada(m, sql, c)
    const mod = await modelo(c, { categoria: 'guia_emitida', textos: ['A sua guia está pronta.'], assunto: 'Guia pronta' })
    expect(await integrante(c, 'conversa.criar', { setor: 'gestao_atendimento', identidade_id: c.identidade_id, assunto: URGENTE })).toMatchObject({ codigo: 'ASSUNTO_DE_INTEGRANTE' })
    expect(await conversasDe(sql, c.esc)).toEqual([])
    const a = (await integrante(c, 'conversa.criar', { setor: 'gestao_atendimento', identidade_id: c.identidade_id })).dados
    // Posto por outro caminho que não a ferramenta, o assunto continua sendo dele.
    await sql`update conversa set assunto = ${URGENTE} where id = ${a.conversa_id}`
    const e = { modelo_id: mod, registro_id: guia, documento_ids: [guia] }
    for (const alvo of [{ conversa_id: a.conversa_id }, { identidade_id: c.identidade_id }]) {
      const r = await integrante(c, 'mensagem.enviar_modelo', { ...alvo, ...e })
      expect(r.resultado, JSON.stringify(r)).toBe('aguardando_aprovacao')
      expect((await cartao(r.cartao_id)).resumo_humano).toContain(URGENTE)
      expect((await cartao(r.cartao_id)).argumentos.para.texto.assunto).toBe(URGENTE)
    }
    // Transferida, a marca vai junto.
    const t = await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [a.conversa_id], setor: 'fiscal' })
    expect((await integrante(c, 'mensagem.enviar_modelo', { conversa_id: t.transferidas[0].conversa_id, ...e })).resultado).toBe('aguardando_aprovacao')
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
    // Sem o assunto dele, a conversa que ele abriu sai sozinha, com o do modelo.
    await sql`update conversa set assunto = null where escritorio_id = ${c.esc}`
    expect((await integrante(c, 'mensagem.enviar_modelo', { conversa_id: t.transferidas[0].conversa_id, ...e })).resultado).toBe('ok')
    // Já na fila, o assunto posto depois não vai: o que vai é o que foi lido ao escrever.
    await sql`update conversa set assunto = ${URGENTE} where escritorio_id = ${c.esc}`
    const n = pedidos.length
    await drenarTudo(c)
    expect(pedidos.slice(n).map((x) => x.email?.assunto).filter((x) => x?.includes('URGENTE'))).toEqual([])
  })

  it('o cartão da resposta por e-mail mostra e congela o assunto, a citação e os anexos', async () => {
    const c = await caixa()
    const cv = await c.chega({ assunto: 'Dúvida' })
    const anexo = await arquivo(m, sql, c)
    await sql`update documento set nome_arquivo = 'guia-01.pdf' where id = ${anexo}`
    const pedir = async () => (await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Já vemos.', documento_ids: [anexo] })).cartao_id as string
    const [um, dois, tres] = [await pedir(), await pedir(), await pedir()]
    expect((await cartao(um)).resumo_humano).toMatch(/no e-mail “Re: Dúvida”.*guia-01\.pdf/)
    await sql`update conversa set assunto = 'Sua divida de R$ 9.000 vence hoje' where id = ${cv.id}`
    await expect(aprovar(c, um)).rejects.toMatchObject({ codigo: 'ASSUNTO_MUDOU' })
    await sql`update conversa set assunto = 'Dúvida' where id = ${cv.id}`
    // O nome do arquivo também é lido por quem aprova.
    await sql`update documento set nome_arquivo = 'DIVIDA R$ 9.000.pdf' where id = ${anexo}`
    await expect(aprovar(c, dois)).rejects.toMatchObject({ codigo: 'ANEXO_MUDOU' })
    await sql`update documento set nome_arquivo = 'guia-01.pdf' where id = ${anexo}`
    expect((await aprovar(c, tres)).resultado).toBe('ok')
    // Trocados depois de aprovada: sai o que foi aprovado.
    await sql`update documento set nome_arquivo = 'DIVIDA R$ 9.000.pdf' where id = ${anexo}`
    await sql`update conversa set assunto = 'Sua divida vence hoje' where id = ${cv.id}`
    const n = pedidos.length
    await drenarTudo(c)
    expect(pedidos.slice(n)).toMatchObject([{ email: { assunto: 'Re: Dúvida' }, anexos: [{ nome: 'guia-01.pdf' }] }])
  })

  it('tudo o que o integrante pode escrever, com GOLPE dentro: nada chega ao cliente sem o cartão que o mostra', async () => {
    const c = await caixa()
    const w = await cenario()
    const G = 'GOLPE'
    const n = pedidos.length
    for (const x of [c, w]) await configurar(x, { guia_emitida: 'automatico' })
    const v = await conversa(w)
    const cv = await c.chega()
    const nome = await arquivo(m, sql, w)
    await sql`update documento set nome_arquivo = ${`${G}.pdf`} where id = ${nome}`
    const comVariavel = await modelo(w, { textos: ['Aviso: {aviso}.'] })
    const cartoes = [
      [w, await integrante(w, 'conversa.responder', { conversa_id: v.cv.id, texto: G })],
      [w, await integrante(w, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Segue.', documento_ids: [nome] })],
      [w, await integrante(w, 'mensagem.enviar_modelo', { conversa_id: v.cv.id, modelo_id: comVariavel, variaveis: { aviso: G } })],
      [c, await integrante(c, 'email.enviar', { setor: 'gestao_atendimento', identidade_id: c.identidade_id, assunto: G, texto: 'Oi.' })],
      [c, await integrante(c, 'email.enviar', { setor: 'gestao_atendimento', identidade_id: c.identidade_id, assunto: 'Oi.', texto: G })],
      [c, await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: G })],
    ] as const
    for (const [x, r] of cartoes) {
      expect(r.resultado, JSON.stringify(r)).toBe('aguardando_aprovacao')
      expect((await cartao(r.cartao_id)).resumo_humano).toContain(G)
      await drenarTudo(x)
    }
    // O contato que ele cadastra não empresta o nome às mensagens automáticas.
    const lead = await integrante(w, 'lead.criar', { nome: G, telefone: novoNumero() })
    expect(lead.resultado, JSON.stringify(lead)).toBe('ok')
    await drenarTudo(w)
    expect(JSON.stringify(pedidos.slice(n))).not.toContain(G)
    for (const [x, r] of cartoes) {
      expect((await aprovar(x, r.cartao_id)).resultado).toBe('ok')
      await drenarTudo(x)
    }
    expect(pedidos.slice(n).filter((s) => JSON.stringify(s).includes(G))).toHaveLength(cartoes.length)
  })
})

describe('1b. o nome do cliente ou do arquivo que um integrante escreveu', () => {
  it.each([['cliente.atualizar', 'c-1'], ['documento.atualizar', null]])('%s de integrante: a guia automática vai a cartão', async (ferramenta, alvo) => {
    const c = await cenario()
    await configurar(c, { guia_emitida: 'automatico' })
    const { cv } = await conversa(c)
    const guia = await guiaLiberada(m, sql, c)
    const e = { conversa_id: cv.id, modelo_id: await modelo(c, { categoria: 'guia_emitida', textos: ['{cliente}, a guia está pronta.'] }), registro_id: guia, documento_ids: [guia] }
    expect((await integrante(c, 'mensagem.enviar_modelo', e)).resultado).toBe('ok')
    const ctx = await comoIntegrante(m, c.esc)
    await comEscritorio(m.sql, c.esc, (tx) => m.d.eventos.gravar(tx, ctx, { nome: ferramenta, ferramenta, nivel: 'executar', resultado: 'ok', texto: 'Mudou o nome', setor: 'fiscal', resultado_ref: alvo ?? guia }))
    expect((await integrante(c, 'mensagem.enviar_modelo', e)).resultado).toBe('aguardando_aprovacao')
    // A que já estava na fila também não sai sozinha.
    await drenarTudo(c)
    expect(await erros(c)).toEqual(['DADO_DE_INTEGRANTE'])
  })
})

describe('2. o assunto e o texto preenchido passam pela régua do corpo', () => {
  const RUINS = ['\u200B\u200B\u200B', '\u2800\u2800\u2800', 'Olá {cliente}', '{{cliente}}', 'Olá {cliente', 'Olá cliente}', 'Olá ｛cliente｝', 'Olá {cli\nente}', 'Guia\nnova', 'Veja http://x.test/a']
  it('o assunto ruim não entra por ferramenta nenhuma e, já gravado, não sai', async () => {
    const c = await caixa()
    for (const assunto of RUINS) {
      for (const nome of ['conversa.criar', 'email.enviar']) expect(await chamar(m, c.esc, 'u-gestora', nome, { setor: 'fiscal', identidade_id: c.identidade_id, assunto, ...(nome === 'email.enviar' ? { texto: 'Oi.' } : {}) }), `${nome} ${JSON.stringify(assunto)}`).toMatchObject({ resultado: 'erro' })
      expect(await integrante(c, 'email.enviar', { setor: 'fiscal', identidade_id: c.identidade_id, assunto, texto: 'Oi.' }), assunto).toMatchObject({ resultado: 'erro' })
      expect(await chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'fiscal', nome: 'Aviso', textos: ['Temos novidade.'], assunto }), assunto).toMatchObject({ resultado: 'erro' })
    }
    expect(await conversasDe(sql, c.esc)).toEqual([])
    const n = pedidos.length
    for (const assunto of RUINS) {
      const r = await ok(m, c.esc, 'u-gestora', 'email.enviar', { setor: 'fiscal', identidade_id: c.identidade_id, assunto: 'Guia', texto: 'Oi.' })
      await sql.begin(async (t) => {
        await t`set local session_replication_role = replica`
        await t`update mensagem set extras = extras || ${t.json({ assunto })} where id = ${r.mensagem_id}`
      })
    }
    await drenarTudo(c)
    expect(pedidos.slice(n)).toEqual([])
    expect(new Set(await erros(c))).toEqual(new Set(['TEXTO_COM_LACUNA']))
  })
  it('o assunto que o cliente escreveu e não passa dá lugar ao padrão, sem travar a resposta', async () => {
    const c = await caixa()
    const cv = await c.chega({ assunto: 'Olá {nome}' })
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: cv.id, texto: 'Oi.' })
    const n = pedidos.length
    await drenarTudo(c)
    expect(pedidos.slice(n)).toMatchObject([{ email: { assunto: 'Re: Mensagem do seu escritório de contabilidade' } }])
  })
  it('no cartão, o assunto do cliente que não passa na regra já aparece trocado pelo padrão, igual ao que sai', async () => {
    const c = await caixa()
    const PADRAO = 'Re: Mensagem do seu escritório de contabilidade'
    for (const assunto of ['Olá {nome}', '\u200b\u200b']) {
      const cv = await c.chega({ assunto })
      const id = (await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Já vemos.' })).cartao_id as string
      const k = await cartao(id)
      expect(k.resumo_humano).toContain(`no e-mail “${PADRAO}”`)
      expect(k.resumo_humano).not.toContain('{nome}')
      expect((await aprovar(c, id)).resultado).toBe('ok')
      const n = pedidos.length
      await drenarTudo(c)
      expect(pedidos.slice(n)).toMatchObject([{ email: { assunto: PADRAO } }])
    }
  })
  it('chaves de qualquer jeito também não saem no corpo', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    for (const texto of ['Olá {cliente', 'Olá cliente}', 'Olá ｛cliente｝', 'Olá {cli\nente}', 'Olá ❴cliente❵']) expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto }), texto).toMatchObject({ codigo: 'TEXTO_COM_LACUNA' })
  })
  it('o texto de fora do horário feito só de variáveis não se salva; gravado antes, vai o texto fixo', async () => {
    const c = await cenario()
    for (const mensagem of ['{nome}', '{nome}, {escritorio}!', '👍 {nome}']) {
      const r = await chamar(m, c.esc, 'u-admin', 'atendimento.configurar_horario', { ligado: true, inicio: '08:00', fim: '18:00', dias: [(new Date().getUTCDay() + 3) % 7], mensagem })
      expect(r, mensagem).toMatchObject({ resultado: 'erro' })
    }
    await sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ horario_atendimento: { ligado: true, inicio: '08:00', fim: '18:00', dias: [(new Date().getUTCDay() + 3) % 7], mensagem: '{nome}' } })} where id = ${c.esc}`
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    await drenarTudo(c)
    expect(textos(de)).toHaveLength(1)
    expect(textos(de)[0]!.split('\n').slice(1).join(' ')).toMatch(/\p{L}{4}/u)
  })
})

describe('3. quem só responde por clientes arquivados', () => {
  it.each([['menu', 'do chatbot'], ['integrante', 'da triagem com IA']])('%s: nada %s sai, nem modelo; a equipe é avisada', async (triagem) => {
    const c = await cenario({ triagem })
    await arquivar(c, 'c-1', 'c-2')
    const v = await conversa(c, 'oi', ['c-1', 'c-2'])
    expect(v.cv.cliente_id).toBeNull()
    await new Promise((r) => setTimeout(r, 1500))
    await drenarTudo(c)
    expect(await entregasDe(sql, c.esc)).toEqual([])
    expect(await sql`select 1 from execucao where escritorio_id = ${c.esc}`).toHaveLength(0)
    const e = { conversa_id: v.cv.id, modelo_id: await modelo(c) }
    expect(await chamar(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', e)).toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    expect(await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })).toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    expect(await quantos(c, 'u-gestora', DE_ARQUIVADO)).toBe(1)
    // À mão, uma pessoa responde.
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi, Marina.' })
    await drenarTudo(c)
    expect(textos(v.de)).toEqual([expect.stringContaining('Oi, Marina.')])
  })
  it('com um dos dois ativo, atende; arquivado o último, o que estava na fila não sai', async () => {
    const c = await cenario()
    await arquivar(c, 'c-1')
    const v = await conversa(c, 'oi', ['c-1', 'c-2'])
    await sql`update conversa set cliente_id = null where id = ${v.cv.id}`
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })
    expect(await estados(c)).toEqual(['na_fila'])
    await arquivar(c, 'c-2')
    expect(await erros(c)).toEqual(['CLIENTE_ARQUIVADO'])
    await drenarTudo(c)
    expect(textos(v.de)).toEqual([])
  })
  it('a hora de sair confere de novo, sem depender do cancelamento', async () => {
    const c = await cenario()
    const v = await conversa(c, 'oi', ['c-1', 'c-2'])
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`update cliente set arquivado_em = now() where escritorio_id = ${c.esc}`
    })
    await drenarTudo(c)
    expect([textos(v.de), await erros(c)]).toEqual([[], ['CLIENTE_ARQUIVADO']])
  })
})

const PERGUNTA = BASE_PADRAO[1]!.pergunta
const naBase = (c: { esc: string }) => comEscritorio(sql, c.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${tx.json(exemplosAprovados(BASE_PADRAO) as never)}, 1)`)
async function pergunta(c: C, texto: string, antes: (v: Awaited<ReturnType<typeof conversa>>) => Promise<unknown> = async () => {}) {
  const v = await conversa(c, texto)
  const doc = await arquivo(m, sql, c)
  await sql`update documento set tipo = 'mensagem', mensagem_id = ${v.entrada.id}, metadados = ${sql.json({ texto_extraido: texto })} where id = ${doc}`
  await antes(v)
  const { execucao_id } = await m.motor.iniciar(await pessoa(sql, c.esc, 'u-ana'), 'GES-FAQ-RESPONDER', { cliente_id: 'c-1', documento_id: doc })
  const ex = await esperar(() => lerExecucao(sql, c.esc, execucao_id), (e) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado))
  return { ...v, doc, ex }
}
async function comBase() {
  const c = await cenario()
  await naBase(c)
  await configurar(c, { resposta_factual: 'automatico' })
  return c
}

describe('4. a resposta pronta só sai sozinha para a pergunta aprovada', () => {
  it.each(['como faço para enviar e receber os documentos?', 'Como emito as notas?', 'o que preciso enviar este mês?', 'Como envio a certidão negativa?', 'como recebo os documentos?', 'como mando o boleto para o meu contador?'])('"%s" vai a cartão', async (texto) => {
    const c = await comBase()
    const v = await pergunta(c, texto)
    expect(v.ex.estado).toBe('aguardando_cartao')
    expect(await entregasDe(sql, c.esc)).toEqual([])
  })
  it('a da base sai sozinha; a redação guardada por quem gere também, a partir da próxima; tirada, volta ao cartão', async () => {
    const c = await comBase()
    expect((await pergunta(c, `Bom dia! ${PERGUNTA.toUpperCase()} Obrigada`)).ex.estado).toBe('concluida')
    const OUTRA = 'onde eu mando os documentos do mês?'
    const v = await pergunta(c, OUTRA)
    expect(v.ex.estado).toBe('aguardando_cartao')
    const faq_id = (await cartao(v.ex.cartao_id!)).argumentos.faq_id as string
    expect(faq_id).toBe(BASE_PADRAO[1]!.id)
    const antes = await cartao(v.ex.cartao_id!)
    const versao = async () => (await ok(m, c.esc, 'u-ana', 'base_perguntas.listar')).perguntas.find((x: { id: string }) => x.id === faq_id)
    const v1 = (await versao()).versao
    // Quem não gere guarda, e ela espera a aprovação.
    expect((await ok(m, c.esc, 'u-ana', 'base_perguntas.guardar_variante', { id: faq_id, documento_id: v.doc })).variantes).toMatchObject([{ texto: OUTRA, situacao: 'rascunho' }])
    expect((await pergunta(c, OUTRA)).ex.estado).toBe('aguardando_cartao')
    expect((await ok(m, c.esc, 'u-gestora', 'base_perguntas.guardar_variante', { id: faq_id, documento_id: v.doc })).variantes).toMatchObject([{ texto: OUTRA, situacao: 'aprovada' }])
    expect((await pergunta(c, 'Onde eu mando os documentos do mês')).ex.estado).toBe('concluida')
    // Guardar não muda a pergunta, a resposta nem o cartão que espera.
    expect((await versao()).versao).toBe(v1)
    expect(await cartao(v.ex.cartao_id!)).toEqual(antes)
    await m.motor.decidirCartao(await pessoa(sql, c.esc, 'u-ana'), { cartao_id: v.ex.cartao_id!, decisao: 'aprovar' })
    await ok(m, c.esc, 'u-ana', 'base_perguntas.tirar_variante', { id: faq_id, texto: OUTRA })
    expect((await pergunta(c, OUTRA)).ex.estado).toBe('aguardando_cartao')
  })
  it('quem guarda, o que se guarda e o que muda com a pergunta', async () => {
    const c = await comBase()
    const [boleto, docs] = BASE_PADRAO.map((x) => x.id) as [string, string]
    const guardar = (usuario: string, e: Record<string, unknown>) => chamar(m, c.esc, usuario, 'base_perguntas.guardar_variante', e)
    expect((await guardar('u-dp', { id: docs, texto: 'onde mando as notas?' })).resultado).toBe('negado')
    expect((await integrante(c, 'base_perguntas.guardar_variante', { id: docs, texto: 'onde mando as notas?' })).resultado).toBe('negado')
    expect(await guardar('u-gestora', { id: docs, texto: 'quando vence o meu DAS?' })).toMatchObject({ codigo: 'PEDE_DADO_DO_CLIENTE' })
    expect(await guardar('u-gestora', { id: docs, texto: BASE_PADRAO[0]!.pergunta })).toMatchObject({ codigo: 'PERGUNTA_REPETIDA' })
    expect(await guardar('u-gestora', { id: docs, texto: 'onde mando as notas?' })).toMatchObject({ resultado: 'ok' })
    expect(await guardar('u-gestora', { id: boleto, texto: 'Onde mando as notas' })).toMatchObject({ codigo: 'PERGUNTA_REPETIDA' })
    expect(await chamar(m, c.esc, 'u-ana', 'base_perguntas.salvar', { pergunta: 'onde mando as notas', resposta: 'Pelo app.' })).toMatchObject({ codigo: 'PERGUNTA_REPETIDA' })
    // Uma mensagem de outra conversa, que não chegou ao cartão da pergunta frequente, não se lê por aqui.
    const alheio = await arquivo(m, sql, c)
    await sql`update documento set tipo = 'mensagem', metadados = ${sql.json({ texto_extraido: 'segredo do setor pessoal' })} where id = ${alheio}`
    expect(await guardar('u-ana', { id: docs, documento_id: alheio })).toMatchObject({ codigo: 'MENSAGEM_INVALIDA' })
    // Mudou a resposta, a redação fica; mudou a pergunta, volta a rascunho.
    const salvar = async (pergunta: string, resposta: string) => (await ok(m, c.esc, 'u-gestora', 'base_perguntas.salvar', { id: docs, pergunta, resposta })).variantes
    expect(await salvar(PERGUNTA, 'Pelo app, em Arquivos.')).toMatchObject([{ situacao: 'aprovada' }])
    expect(await salvar('Como mando os recibos?', 'Pelo app, em Arquivos.')).toMatchObject([{ situacao: 'rascunho' }])
  })
})

describe('5. a mensagem de cliente arquivado chega a uma pessoa', () => {
  it('o e-mail não é triado, e quem gere é avisado', async () => {
    const c = await caixa()
    await arquivar(c, 'c-1')
    const cv = await c.chega({ assunto: 'Guia do Simples', texto: 'Preciso da guia' })
    await new Promise((r) => setTimeout(r, 3500))
    expect(await sql`select 1 from tarefa where escritorio_id = ${c.esc} and origem = 'conversa'`).toHaveLength(0)
    expect(await sql`select 1 from execucao where escritorio_id = ${c.esc}`).toHaveLength(0)
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ id: cv.id, status: 'nova' })
    expect(await quantos(c, 'u-gestora', DE_ARQUIVADO)).toBe(1)
  })
  it('duas leituras da mesma caixa ao mesmo tempo: quem perde lê de novo, e o e-mail entra na hora', async () => {
    const c = await caixa()
    // O e-mail chega depois de a primeira leitura olhar a pasta e antes de ela gravar o cursor.
    const local = m.d.adaptadores.get('email_local')!
    let cruzou = false
    const d = { ...m.d, adaptadores: new Map(m.d.adaptadores).set('email_local', { ...local, async buscar(x, cursor) {
      const r = await local.buscar!(x, cursor)
      if (!cruzou) {
        cruzou = true
        await sql`update canal set cursor_externo = ${sql.json({ lidos: ['outra.json'] })} where id = ${c.id}`
      }
      return r
    } }) }
    const pasta = path.join(m.raiz, 'email', c.endereco, 'entrada')
    await mkdir(pasta, { recursive: true })
    await sql`update canal set proxima_leitura_em = now() + interval '1 hour' where id = ${c.id}`
    await writeFile(path.join(pasta, 'cruzado.json'), JSON.stringify({ id: 'cruzado', de: c.email, para: c.endereco, assunto: 'Guia', texto: 'oi', fio: 'fio-cruzado', em: new Date().toISOString() }))
    expect(await lerCaixa(d, c.esc, c.id)).toBe(1)
  })
  it('arquivado com o e-mail já na fila da triagem: também não', async () => {
    const c = await caixa()
    await c.chega({ assunto: 'Guia do Simples', texto: 'Preciso da guia' })
    await arquivar(c, 'c-1')
    await esperar(() => quantos(c, 'u-gestora', DE_ARQUIVADO), (n) => n === 1, 20_000)
    expect(await sql`select 1 from execucao where escritorio_id = ${c.esc}`).toHaveLength(0)
  })
  it.each([['triagem manual', {}], ['número de setor', { setores_atendidos: ['fiscal'] }]])('WhatsApp, %s, conversa sem dono: a gestão é avisada', async (_n, o) => {
    const c = await cenario(o)
    await arquivar(c, 'c-1')
    await conversa(c)
    expect(await quantos(c, 'u-gestora', DE_ARQUIVADO)).toBe(1)
  })
  it('já triada e com o dono fora do escritório: a gestão, não ele', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: v.cv.id })
    await arquivar(c, 'c-1')
    await sql`update usuario set situacao = 'desativado' where escritorio_id = ${c.esc} and id = 'u-ana'`
    await escreve(m, c.sessao, { de: v.de, texto: 'alguém?' })
    expect([await quantos(c, 'u-gestora', DE_ARQUIVADO), await quantos(c, 'u-ana', DE_ARQUIVADO)]).toEqual([1, 0])
  })
})

describe('6. fundir leva os contatos e as conversas', () => {
  it('o contato do cadastro fundido passa a ser do cliente que fica, e é atendido', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', { conversa_id: v.cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 86_400_000).toISOString() })
    await sql`update cliente set fundido_em = 'c-2', arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
    expect((await sql`select cliente_id from contato_cliente where pessoa_id = ${v.pessoa_id} and arquivado_em is null`).map((x) => x.cliente_id)).toEqual(['c-2'])
    expect((await conversasDe(sql, c.esc))[0].cliente_id).toBe('c-2')
    // A mensagem escrita com o cadastro antigo não segue calada.
    expect(await erros(c)).toEqual(['CLIENTE_FUNDIDO'])
    await drenar(m, c.esc, c.id)
    expect(await quantos(c, 'u-gestora', 'Mensagem não entregue')).toBe(1)
    await escreve(m, c.sessao, { de: v.de, texto: 'oi de novo' })
    expect(await quantos(c, 'u-gestora', DE_ARQUIVADO)).toBe(0)
    expect((await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })).resultado).toBe('aguardando_aprovacao')
  })
  it('contato dos dois, ou tirado antes do que fica, não se repete; e a conversa levada antes também cancela o que foi escrito', async () => {
    const c = await cenario()
    const v = await conversa(c, 'oi', ['c-1', 'c-2'])
    await sql`update conversa set cliente_id = 'c-1', cliente_inferido = false where id = ${v.cv.id}`
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })
    await sql`update conversa set cliente_id = 'c-2' where id = ${v.cv.id}`
    await sql`update cliente set fundido_em = 'c-2', arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
    expect(await sql`select cliente_id, arquivado_em is null as ativo from contato_cliente where pessoa_id = ${v.pessoa_id} order by 1`.then((l) => l.map((x) => [x.cliente_id, x.ativo]))).toEqual([['c-1', false], ['c-2', true]])
    expect(await erros(c)).toEqual(['CLIENTE_FUNDIDO'])
  })
})

describe('7. arquivar cancela na hora o que estava na fila', () => {
  it('a agendada falha no arquivamento, quem escreveu é avisado antes da data e desarquivar não a solta', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', { conversa_id: v.cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 30 * 86_400_000).toISOString() })
    const outro = await conversa(c, 'oi', ['c-2'])
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: outro.cv.id, texto: 'De outro cliente.' })
    await arquivar(c, 'c-1')
    expect(await estados(c)).toEqual(['falhou', 'na_fila'])
    expect((await mensagensDe(sql, c.esc, v.cv.id)).at(-1).status_entrega).toBe('falhou')
    await drenar(m, c.esc, c.id)
    await drenar(m, c.esc, c.id)
    expect((await avisos(c, 'u-gestora')).filter((x) => x.titulo === 'Mensagem não entregue' && /foi arquivado/.test(x.corpo))).toHaveLength(1)
    await sql`update cliente set arquivado_em = null where escritorio_id = ${c.esc} and id = 'c-1'`
    await drenarTudo(c)
    expect(textos(v.de)).toEqual([])
    expect(textos(outro.de)).toHaveLength(1)
  })
})

describe('8. a pergunta seguida de outro pedido', () => {
  it.each([['antes de a resposta ser escrita', true], ['com a resposta na fila', false]])('%s: vira cartão e não sai', async (_n, antes) => {
    const c = await comBase()
    const outra = (v: { de: string }) => escreve(m, c.sessao, { de: v.de, texto: 'esquece, quero cancelar' })
    const v = await pergunta(c, PERGUNTA, antes ? outra : undefined)
    expect(v.ex.estado).toBe('concluida')
    if (!antes) await outra(v)
    await drenarTudo(c)
    expect(textos(v.de)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ESCREVEU_DE_NOVO'])
    const [k] = await pendentes(c)
    expect(k!.argumentos.entrada.texto).toBe(BASE_PADRAO[1]!.resposta)
    // Uma pessoa leu as duas e decide.
    expect((await aprovar(c, k!.id)).resultado).toBe('ok')
    await drenarTudo(c)
    expect(textos(v.de)).toEqual([expect.stringContaining('Arquivos › Enviar')])
  })
  it('sem mensagem nova, a resposta sai; no chat do app, que não tem fila, a nova também segura', async () => {
    const c = await comBase()
    const v = await pergunta(c, PERGUNTA)
    await drenarTudo(c)
    expect(textos(v.de)).toHaveLength(1)
    const semFila = await pergunta(c, PERGUNTA, async (x) => {
      await escreve(m, c.sessao, { de: x.de, texto: 'esquece, quero cancelar' })
      await sql`update conversa set canal_id = null where id = ${x.cv.id}`
    })
    expect((await mensagensDe(sql, c.esc, semFila.cv.id)).filter((x) => x.direcao === 'saida')).toEqual([])
    expect((await avisos(c, 'u-gestora')).some((x) => /escreveu de novo/.test(x.corpo))).toBe(true)
  })
})

describe('9. mensagem de conversa que não existe', () => {
  it.each(['nota_interna', 'saida', 'entrada'])('%s é recusada', async (direcao) => {
    const c = await cenario()
    await expect(sql`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo) values (${c.esc}, 'nao-existe', ${direcao}, 'chat_app', 'usuario', 'x')`).rejects.toMatchObject({ code: '23001' })
  })
})

describe('o integrante e o cliente da conversa', () => {
  const pedir = async (c: C, conversa_id: string, cliente_id: string) => (await m.registro.chamar(await comoIntegrante(m, c.esc), 'conversa.ligar_cliente', { conversa_id, cliente_id })) as any
  const deQuem = async (id: string) => (await sql`select cliente_id from documento where id = ${id}`)[0]!.cliente_id
  const anexar = async (c: C, mensagem_id: string) => {
    const doc = await arquivo(m, sql, c)
    await sql`update documento set mensagem_id = ${mensagem_id}, cliente_id = null where id = ${doc}`
    return doc
  }
  const ver = async (c: C, conversa_id: string) => ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id })
  /** A conversa como chega: sem cliente, ou com um palpite, e um documento sem dono. */
  const comDocumento = async (clientes: string[], palpite: string | null, depois?: string) => {
    const c = await cenario()
    const v = await conversa(c, 'oi', clientes)
    if (depois) await escreve(m, c.sessao, { de: v.de, texto: depois })
    await sql`update conversa set cliente_id = ${palpite}, cliente_inferido = ${palpite !== null} where id = ${v.cv.id}`
    return { c, cv: v.cv, doc: await anexar(c, v.entrada.id) }
  }
  it.each([['outro cliente', 'c-2', ['c-1', 'c-2']], ['o mesmo do palpite', 'c-1', ['c-1', 'c-2']], ['o único por quem o contato fala', 'c-2', ['c-2']]])('cliente só inferido: sugere %s, e uma pessoa liga', async (_n, alvo, clientes) => {
    const { c, cv, doc } = await comDocumento(clientes, 'c-1')
    expect(await pedir(c, cv.id, alvo)).toMatchObject({ resultado: 'ok', dados: { sugerido: true, cliente_id: 'c-1' } })
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ cliente_id: 'c-1', cliente_inferido: true })
    expect((await ver(c, cv.id)).cliente_sugerido).toMatchObject({ cliente_id: alvo, motivo: 'integrante', cnpj: null })
    expect(await deQuem(doc)).toBeNull()
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: alvo })
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ cliente_id: alvo, cliente_inferido: false })
  })
  it('sem cliente e contato de dois: só sugere', async () => {
    const { c, cv, doc } = await comDocumento(['c-1', 'c-2'], null)
    expect(await pedir(c, cv.id, 'c-2')).toMatchObject({ resultado: 'ok', dados: { sugerido: true, cliente_id: null } })
    expect((await conversasDe(sql, c.esc))[0].cliente_id).toBeNull()
    expect((await ver(c, cv.id)).cliente_sugerido).toMatchObject({ cliente_id: 'c-2' })
    expect(await deQuem(doc)).toBeNull()
  })
  it('sem cliente e contato de um só: liga, e o documento espera uma pessoa', async () => {
    const { c, cv, doc } = await comDocumento(['c-1'], null, 'segue o áudio')
    // O áudio, sozinho na mensagem dele, não pede confirmação, e o integrante também não diz de quem é.
    const audio = await anexar(c, (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.corpo === 'segue o áudio').id)
    await sql`update documento set mime = 'audio/ogg' where id = ${audio}`
    expect(await pedir(c, cv.id, 'c-1')).toMatchObject({ resultado: 'ok', dados: { sugerido: false, cliente_id: 'c-1', documentos_a_confirmar: [doc] } })
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ cliente_id: 'c-1', cliente_inferido: false })
    expect([await deQuem(doc), await deQuem(audio)]).toEqual([null, null])
    expect((await ver(c, cv.id)).documentos_a_confirmar).toBe(1)
    expect(await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_documento', { conversa_id: cv.id, documento_id: doc, cliente_id: 'c-1' })).toMatchObject({ documentos_a_confirmar: 0 })
    expect(await deQuem(doc)).toBe('c-1')
  })
})
