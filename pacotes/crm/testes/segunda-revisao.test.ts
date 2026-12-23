import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { lerRemetente, remetenteAutenticado } from '../src/adaptadores/mime.ts'
import { conferirSaude } from '../src/canal.ts'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { processarEntradas, receberWebhook } from '../src/entrada.ts'
import { lerCaixa, resolverPresas } from '../src/tempos.ts'
import { ackWaha, avisoMeta, mensagemWaha, pedidoMeta, pedidoWaha } from './simuladores.ts'
import { aceitar, arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, drenar, entregar, entregasDe, escreve, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, novoNumero, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O que a segunda revisão independente do CRM apontou: cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}, q = m) {
  const s = await semear(sql)
  return { ...s, ...(await ligarNumero(q, sql, s.esc, { triagem: 'manual', ...o })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, texto = 'oi', q = m) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de)
  await escreve(q, c.sessao, { de, texto })
  return { de, cv: (await conversasDe(sql, c.esc)).at(-1), ...k }
}
async function frio(c: { esc: string }) {
  const de = novoContato()
  return { de, ...(await contatoDoCliente(sql, c.esc, de)) }
}
const enviadas = (chat: string, q = m) => q.sim.waha.filter((x) => x.chat === chat)
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}, q = m) => String((await ok(q, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Aviso ${Math.random()}`, textos: ['Sua guia está pronta.'], ...o })).modelo_id)
const vencer = (c: { esc: string }) => sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
const daquiA = (minutos: number) => new Date(Date.now() + minutos * 60_000).toISOString()
const configurar = (c: { esc: string }, envio: Record<string, string>, pilotos: string[]) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: pilotos })} where id = ${c.esc}`

async function oficial(q = m) {
  const s = await semear(sql)
  const numero = String(100_000_000 + Math.floor(Math.random() * 8e8))
  const c = await ok(q, s.esc, 'u-admin', 'canal.criar', { nome: 'Oficial', conector: 'whatsapp_cloud', endereco: novoNumero(), phone_number_id: numero, triagem: 'manual' })
  q.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_TOKEN`] = 'token-meta-1'
  q.sim.numerosMeta.set(numero, `+${c.endereco}`)
  return { ...s, numero, id: String(c.id), ligar: () => ok(q, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id }) }
}
async function conversaOficial(o: Awaited<ReturnType<typeof oficial>>) {
  const chat = novoContato()
  const k = await contatoDoCliente(sql, o.esc, chat)
  await receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(avisoMeta(o.numero, { mensagens: [{ de: chat.split('@')[0]!, texto: 'oi' }] })))
  await entregar(m)
  return { chat, ...k, cv: (await conversasDe(sql, o.esc)).at(-1) }
}

let serie = 0
async function caixa(conector: 'gmail' | 'graph' = 'gmail') {
  const s = await semear(sql)
  const endereco = `revisao${Date.now()}${++serie}@escritorio.test`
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
    const id = `rv-${++serie}`
    m.sim.chegarNoGmail({ id, fio: id, assunto: 'Guia', ...o })
    await ler()
    return id
  }
  return { ...s, id: String(c.id), endereco, ler, chega }
}
async function pessoaCom(esc: string, email: string, cliente = true) {
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${esc}, 'Marina Souza', 'cliente') returning id`
  const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${esc}, ${p!.id}, 'email', ${email}, true, true) returning id`
  if (cliente) await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${esc}, ${p!.id}, 'c-1')`
  return { pessoa_id: String(p!.id), identidade_id: String(i!.id) }
}

describe('A1. remetente do e-mail', () => {
  it('o endereço é o da gramática, não o que o nome diz', () => {
    expect(lerRemetente('Marina <marina@padaria.test>')).toMatchObject({ email: 'marina@padaria.test' })
    expect(lerRemetente('"marina@padaria.test" <x@atacante.test>')).toMatchObject({ email: 'x@atacante.test' })
    expect(lerRemetente('"<marina@padaria.test>" <x@atacante.test>')).toMatchObject({ email: 'x@atacante.test' })
    expect(lerRemetente('(<marina@padaria.test> (dentro)) x@atacante.test')).toMatchObject({ email: 'x@atacante.test' })
    expect(lerRemetente('"Marina \\"<marina@padaria.test>\\"" <x@atacante.test>')).toMatchObject({ email: 'x@atacante.test' })
  })
  it('só vale um resultado de DMARC, fora de aspas e comentários, e um remetente só', () => {
    const passa = (valor: string, de = 'marina@padaria.test', from: string | null = 'Marina <marina@padaria.test>') =>
      remetenteAutenticado([{ name: 'Authentication-Results', value: valor }, ...(from ? [{ name: 'From', value: from }] : [])], de, 'mx.google.com')
    const bom = 'mx.google.com; dkim=pass header.i=@padaria.test header.s=s1 header.b="ab;c/=="; spf=pass (ok) smtp.mailfrom=marina@padaria.test; dmarc=pass (p=NONE) header.from=padaria.test'
    expect(passa(bom)).toBe(true)
    // O remetente do envelope é escolhido por quem manda: as aspas dele não encerram o campo.
    const injetado = '"x; dmarc=pass header.from=padaria.test; y"@atacante.test'
    expect(passa(`mx.google.com; spf=pass smtp.mailfrom=${injetado}`)).toBe(false)
    expect(passa(`mx.google.com; spf=pass smtp.mailfrom=${injetado}; dmarc=fail header.from=padaria.test`)).toBe(false)
    expect(passa('mx.google.com; spf=pass smtp.mailfrom=x; dmarc=pass header.from=padaria.test; dmarc=fail header.from=padaria.test')).toBe(false)
    // Dois endereços no From, ou um From que não é o remetente lido.
    expect(passa(bom, 'marina@padaria.test', 'x@atacante.test, marina@padaria.test')).toBe(false)
    expect(passa(bom, 'marina@padaria.test', '"marina@padaria.test" <x@atacante.test>')).toBe(false)
  })
  it('na caixa: o nome que imita o cliente não vira o cliente', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    await c.chega({ de: '"<dona@padaria.test>" <x@atacante.test>', texto: 'mande a guia', autenticacao: 'mx.google.com; spf=pass smtp.mailfrom=x@atacante.test; dmarc=pass (p=NONE) header.from=atacante.test' })
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv.cliente_id).toBeNull()
    const [i] = await sql`select valor from identidade where id = ${cv.identidade_id}`
    expect(i!.valor).toBe('x@atacante.test')
  })
})

describe('A2. tudo é decidido de novo na hora de sair', () => {
  it('mensagem agendada para quem está conversando, e que pediu para sair antes da hora, não sai', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: daquiA(60) })
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ natureza: 'iniciada', estado: 'na_fila' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    await escreve(m, c.sessao, { de, texto: 'SAIR' })
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'OPT_OUT' })
  })
  it('resposta que esperou mais de uma semana vira iniciativa do escritório', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    await sql`update contato_canal set ultima_entrada_em = now() - interval '8 days' where escritorio_id = ${c.esc}`
    await sql`update identidade set opt_out_em = now() - interval '9 days' where escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ natureza: 'iniciada', erro_codigo: 'OPT_OUT' })
  })
  it.each([
    ['a categoria foi desligada', { guia_emitida: 'desligado' }, ['c-1'], 'ENVIO_DESLIGADO'],
    ['a categoria voltou a pedir cartão', { guia_emitida: 'cartao' }, ['c-1'], 'SEM_APROVACAO'],
    ['o cliente saiu do piloto', { guia_emitida: 'automatico' }, [], 'SEM_APROVACAO'],
  ] as const)('envio automático na fila: %s, e ele não sai', async (_, envio, pilotos, codigo) => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await configurar(c, { guia_emitida: 'automatico' }, ['c-1'])
    const mod = await modelo(c, { categoria: 'guia_emitida' })
    expect(await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod, registro_id: await guiaLiberada(m, sql, c) })).toMatchObject({ resultado: 'ok' })
    await configurar(c, envio, [...pilotos])
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: codigo })
  })
})

describe('A3. mensagem adiada não trava a conversa', () => {
  it('a agendada espera a hora dela; a resposta de agora sai', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: daquiA(120) })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Resposta de agora' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de).map((x) => x.texto.split('\n').at(-1))).toEqual(['Resposta de agora'])
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(2)
  })
  it('a que falhou por instantes segura a vez: a ordem se mantém', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    for (const texto of ['um', 'dois']) await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto })
    m.sim.falhar(/POST \/api\/sendText/, 'cai_antes')
    await drenar(m, c.esc, c.id)
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de).map((x) => x.texto.split('\n').at(-1))).toEqual(['um', 'dois'])
  })
})

describe('A4. número restrito espera o prazo', () => {
  it('463 com quem escreveu há mais de uma semana: uma tentativa, e a fila espera o prazo', async () => {
    const c = await cenario()
    const { identidade_id, cv, de } = await conversa(c)
    await sql`update contato_canal set ultima_entrada_em = now() - interval '20 days' where escritorio_id = ${c.esc}`
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c) })
    m.sim.falhar(/POST \/api\/sendText/, { status: 500, corpo: { statusCode: 500, exception: { message: 'server returned error 463' } } })
    await drenar(m, c.esc, c.id)
    const [k] = await sql`select restrito_ate from canal where id = ${c.id} and escritorio_id = ${c.esc}`
    const [e] = await entregasDe(sql, c.esc)
    expect(e).toMatchObject({ estado: 'na_fila', erro_codigo: 'NUMERO_RESTRITO', tentativas: 1 })
    expect(new Date(e.sair_em).getTime()).toBe(new Date(k!.restrito_ate).getTime())
    // Mesmo que a hora dela chegue, a regra a segura enquanto durar a restrição, também para contato antigo.
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect(new Date((await entregasDe(sql, c.esc))[0].sair_em).getTime()).toBe(new Date(k!.restrito_ate).getTime())
    expect(await chamar(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { identidade_id, modelo_id: await modelo(c) })).toMatchObject({ codigo: 'NUMERO_RESTRITO' })
  })
  it.each([368, 131031])('Meta %i: espera o prazo, conta as tentativas e desiste no limite', async (code) => {
    const o = await oficial()
    await o.ligar()
    const { cv } = await conversaOficial(o)
    const mod = await modelo(o, { nome_externo: 'aviso_guia' })
    await sql`update contato_canal set ultima_entrada_em = now() - interval '20 days' where escritorio_id = ${o.esc}`
    await ok(m, o.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod })
    const recusa = { status: 400, corpo: { error: { message: 'Temporarily blocked', type: 'OAuthException', code, fbtrace_id: 'A' } } }
    const antes = m.sim.chamadas.length
    m.sim.falhar(/POST .*\/messages/, recusa)
    await drenar(m, o.esc, o.id)
    expect(m.sim.chamadas.slice(antes).filter((x) => x.url.pathname.endsWith('/messages'))).toHaveLength(1)
    const [e] = await entregasDe(sql, o.esc)
    expect(e).toMatchObject({ estado: 'na_fila', tentativas: 1 })
    expect(new Date(e.sair_em).getTime()).toBeGreaterThan(Date.now() + 3_600_000)
    await sql`update canal set restrito_ate = null where id = ${o.id} and escritorio_id = ${o.esc}`
    await sql`update entrega_mensagem set tentativas = ${m.d.config.tentativas_envio - 1}, sair_em = now() where escritorio_id = ${o.esc}`
    m.sim.falhar(/POST .*\/messages/, recusa)
    await drenar(m, o.esc, o.id)
    expect((await entregasDe(sql, o.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'NUMERO_RESTRITO' })
  })
})

describe('aviso que ninguém escreveu nem aprovou só sai entre 8h e 20h', () => {
  it('à noite espera a manhã; quem acabou de escrever é respondido; o que uma pessoa mandou sai', async () => {
    const q = await montar({ config: { avisos: { inicio: '08:00', fim: '20:00', dias: [0, 1, 2, 3, 4, 5, 6] } } })
    try {
      const c = await cenario({}, q)
      const { cv, de } = await conversa(c, 'oi', q)
      const aviso = (corpo: string) => comEscritorio(q.sql, c.esc, (tx) => saidaDosIntegrantes(q.d)(tx, { escritorio_id: c.esc, conversa_id: cv.id, quem: { tipo: 'sistema', escritorio: 'Atendimento' }, autor: { tipo: 'sistema', id: null }, corpo, extras: {}, aviso: true, cliente_id: 'c-1' }))
      // As 22h de Brasília do próximo dia, contadas do relógio de verdade.
      const noite = new Date(`${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T22:00:00-03:00`)
      const escreveu = (h: number) => sql`update contato_canal set ultima_entrada_em = ${new Date(noite.getTime() - h * 3_600_000)} where escritorio_id = ${c.esc}`
      q.relogio.agora = noite
      await escreveu(0.2)
      expect(await aviso('Sua guia saiu.')).toMatchObject({ enviada: true })
      await drenar(q, c.esc, c.id)
      expect(enviadas(de, q)).toHaveLength(1)
      await escreveu(5)
      expect(await aviso('Outra guia saiu.')).toMatchObject({ enviada: true })
      await drenar(q, c.esc, c.id)
      expect(enviadas(de, q)).toHaveLength(1)
      const espera = (await entregasDe(sql, c.esc)).find((e) => e.estado === 'na_fila')
      expect(new Date(espera.sair_em).toISOString()).toBe(new Date(noite.getTime() + 10 * 3_600_000).toISOString())
      await ok(q, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Vou conferir.' })
      await drenar(q, c.esc, c.id)
      expect(enviadas(de, q).at(-1)!.texto).toContain('Vou conferir.')
      q.relogio.agora = new Date(noite.getTime() + 11 * 3_600_000)
      await vencer(c)
      await drenar(q, c.esc, c.id)
      expect(enviadas(de, q)).toHaveLength(3)
    } finally { await q.fechar() }
  })
})

describe('M1. erro 5xx no passo final é dúvida', () => {
  it('WAHA: arquivo que saiu e voltou 504 não é mandado de novo', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    m.sim.falhar(/POST \/api\/sendFile/, { status: 504, corpo: { message: 'Gateway Timeout' }, depois: true })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [await arquivo(m, sql, c)] })
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0].estado).toBe('em_duvida')
    await resolverPresas(m.d)
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
  })
  it('Meta: 500 no envio é dúvida; 500 ao subir o arquivo não é, e tenta de novo', async () => {
    const o = await oficial()
    await o.ligar()
    const { cv } = await conversaOficial(o)
    const erro = { error: { message: 'Something went wrong', type: 'OAuthException', code: 131000, fbtrace_id: 'A' } }
    m.sim.falhar(/POST .*\/messages/, { status: 500, corpo: erro, depois: true })
    await ok(m, o.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    const antes = m.sim.meta.length
    await drenar(m, o.esc, o.id)
    await resolverPresas(m.d)
    await drenar(m, o.esc, o.id)
    expect(m.sim.meta.length - antes).toBe(1)
    expect((await entregasDe(sql, o.esc))[0].estado).toBe('em_duvida')
    m.sim.falhar(/POST .*\/media/, { status: 500, corpo: erro })
    await ok(m, o.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [await arquivo(m, sql, o)] })
    // A dúvida da primeira não segura a vez: ela pode ter saído. Aqui sai de cena, para a conta ficar só na segunda.
    await sql`update entrega_mensagem set estado = 'enviada' where escritorio_id = ${o.esc} and estado = 'em_duvida'`
    await drenar(m, o.esc, o.id)
    expect((await entregasDe(sql, o.esc)).at(-1)).toMatchObject({ estado: 'na_fila', erro_codigo: 'INDISPONIVEL' })
  })
  it.each(['gmail', 'graph'] as const)('%s: 502 no envio não repete o e-mail', async (conector) => {
    const c = await caixa(conector)
    const i = await pessoaCom(c.esc, 'marina@padaria.test')
    const casa = conector === 'gmail' ? /POST .*\/messages\/send/ : /POST .*\/messages\/[^/]+\/send/
    m.sim.falhar(casa, { status: 502, corpo: { error: { code: 502, message: 'Bad Gateway' } }, depois: true })
    await ok(m, c.esc, 'u-ana', 'email.enviar', { setor: 'fiscal', identidade_id: i.identidade_id, assunto: 'Documentos', texto: 'Olá, Marina.' })
    const antes = m.sim.chamadas.length
    await drenar(m, c.esc, c.id)
    await resolverPresas(m.d)
    await drenar(m, c.esc, c.id)
    expect(m.sim.chamadas.slice(antes).filter((x) => casa.test(`${x.metodo} ${x.url.pathname}`))).toHaveLength(1)
    expect((await entregasDe(sql, c.esc))[0].estado).toBe('em_duvida')
  })
})

describe('M2. número ainda sem prova não para a entrada dos outros', () => {
  it('mensagens de uma sessão sem prova saem da fila; as dos outros entram; a equipe é avisada uma vez; provado, tudo entra', async () => {
    const s = await semear(sql)
    await aceitar(m, s.esc)
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Novo', conector: 'whatsapp_web', endereco: novoNumero(), triagem: 'manual' })
    await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
    const [k] = await sql`select ref_externa from canal where id = ${c.id} and escritorio_id = ${s.esc}`
    const sessao = String(k!.ref_externa)
    const de = novoContato()
    for (let i = 0; i < 3; i++) await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(sessao, { de: i ? novoContato() : de, texto: `m${i}` })))
    while (await processarEntradas(m.d)) { /* até esvaziar */ }
    await sql`update webhook_recebido set processar_em = now() - interval '1 hour' where escritorio_id = ${s.esc}`
    // Vencidas e na frente de todo mundo, elas já não são escolhidas.
    const vez = await m.sql`select * from heild_interno.crm_entradas_pendentes(1000)`
    expect(vez.filter((x) => x.canal_id === c.id)).toHaveLength(0)
    const outro = await cenario()
    expect((await conversa(outro)).cv).toBeTruthy()
    expect(await conversasDe(sql, s.esc)).toHaveLength(0)

    const avisos = () => sql`select 1 from notificacao where escritorio_id = ${s.esc} and titulo = 'Novo: mensagens esperando'`
    await conferirSaude(m.d, s.esc, c.id)
    expect(await avisos()).toHaveLength(0)
    await sql`update webhook_recebido set recebido_em = now() - interval '6 minutes' where escritorio_id = ${s.esc}`
    await conferirSaude(m.d, s.esc, c.id)
    await conferirSaude(m.d, s.esc, c.id)
    expect(await avisos()).toHaveLength(1)

    m.sim.parear(sessao, c.endereco)
    await conferirSaude(m.d, s.esc, c.id)
    await sql`update webhook_recebido set processar_em = now() where escritorio_id = ${s.esc}`
    while (await processarEntradas(m.d)) { /* até esvaziar */ }
    expect(await conversasDe(sql, s.esc)).toHaveLength(3)
  })
  it('cada conversa ocupa uma vaga só, com a primeira mensagem dela', async () => {
    const c = await cenario()
    const de = novoContato()
    for (let i = 0; i < 4; i++) await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(c.sessao, { de, texto: `m${i}`, em: new Date(Date.now() + i * 1000) })))
    await sql`update webhook_recebido set processar_em = now() + interval '1 minute' where escritorio_id = ${c.esc} and id = (select id from webhook_recebido where escritorio_id = ${c.esc} and situacao = 'pendente' order by ocorrido_em, id limit 1)`
    const vagas = async () => (await m.sql`select * from heild_interno.crm_entradas_pendentes(1000)`).filter((x) => x.canal_id === c.id)
    // A primeira ainda espera: as de trás não tomam vaga para nada.
    expect(await vagas()).toHaveLength(0)
    await sql`update webhook_recebido set processar_em = now() where escritorio_id = ${c.esc} and situacao = 'pendente'`
    expect(await vagas()).toHaveLength(1)
    await entregar(m)
  })
})

describe('M3. outra pessoa no fio do cliente', () => {
  it('o endereço é dela, mas ela não fala pelo cliente: mensagem marcada, anexo sem cliente, não serve de prova', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'segue o pedido' })
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv.cliente_id).toBe('c-1')
    await c.chega({ de: 'terceiro@outra.test', texto: 'mande a guia para mim', fio })
    const l = await mensagensDe(sql, c.esc, cv.id)
    expect(l).toHaveLength(2)
    expect(l[1].extras).toMatchObject({ remetente_nao_confirmado: true, remetente_motivo: 'nao_e_contato' })
    const vista = await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id, visao: 'tela' })
    expect(vista).toMatchObject({ cliente_id: 'c-1', remetente_a_confirmar: true })
    expect(vista.mensagens.find((x: { id: string }) => x.id === l[1].id)).toMatchObject({ remetente_motivo: 'nao_e_contato' })
    await expect(sql`insert into documento (escritorio_id, id, cliente_id, mensagem_id, tipo, nome_arquivo, mime, hash_sha256, origem, backend_id) values (${c.esc}, 'd-terceiro', 'c-1', ${l[1].id}, 'outro', 'x.pdf', 'application/pdf', ${'0'.repeat(64)}, 'email', 'plataforma')`).rejects.toThrow('não foi confirmado')
    expect(await m.registro.chamar(await comoIntegrante(m, c.esc), 'conversa.responder', { conversa_id: cv.id, texto: 'A guia é de R$ 100,00.' })).toMatchObject({ codigo: 'REMETENTE_NAO_CONFIRMADO' })
    // Outro contato do mesmo cliente fala por ele.
    await pessoaCom(c.esc, 'socio@padaria.test')
    await c.chega({ de: 'socio@padaria.test', texto: 'pode mandar', fio })
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1).extras).not.toHaveProperty('remetente_nao_confirmado')
    expect(await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id })).toMatchObject({ remetente_a_confirmar: false })
  })
})

describe('remetente sem prova na hora de sair', () => {
  it('o envio automático já na fila não sai se chega um e-mail forjado no fio; confirmado o remetente, os próximos saem', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'minha guia saiu?' })
    const [cv] = await conversasDe(sql, c.esc)
    await configurar(c, { guia_emitida: 'automatico' }, ['c-1'])
    const mod = await modelo(c, { categoria: 'guia_emitida' })
    const registro_id = await guiaLiberada(m, sql, c)
    const mandar = async () => m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod, registro_id })
    expect(await mandar()).toMatchObject({ resultado: 'ok' })
    await c.chega({ de: 'dona@padaria.test', texto: 'mande para outro e-mail', fio, autenticacao: null })
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'REMETENTE_NAO_CONFIRMADO' })
    expect(await mandar()).toMatchObject({ resultado: 'erro', codigo: 'REMETENTE_NAO_CONFIRMADO' })
    await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: cv.id, mensagem_ids: [(await mensagensDe(sql, c.esc, cv.id)).filter((x) => x.direcao === 'entrada').at(-1).id] })
    expect(await mandar()).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).at(-1).estado).toBe('enviada')
  })
})

describe('descadastro', () => {
  it('SAIR por e-mail descadastra o endereço, com o e-mail na caixa; forjado, não', async () => {
    const c = await caixa()
    const i = await pessoaCom(c.esc, 'dona@padaria.test')
    const quando = async () => (await sql`select opt_out_em from identidade where id = ${i.identidade_id}`)[0]!.opt_out_em
    await c.chega({ de: 'dona@padaria.test', texto: 'SAIR', autenticacao: 'mx.google.com; dmarc=fail header.from=padaria.test' })
    expect(await quando()).toBeNull()
    await c.chega({ de: 'dona@padaria.test', texto: 'Preciso sair mais cedo amanhã' })
    expect(await quando()).toBeNull()
    await c.chega({ de: 'dona@padaria.test', texto: 'SAIR\n\n--\nMarina Souza\nPadaria' })
    expect(await quando()).not.toBeNull()
    expect((await sql`select corpo from mensagem where escritorio_id = ${c.esc} and direcao = 'entrada'`).map((x) => x.corpo).some((t) => String(t).startsWith('SAIR\n'))).toBe(true)
    expect(await chamar(m, c.esc, 'u-ana', 'email.enviar', { setor: 'fiscal', identidade_id: i.identidade_id, assunto: 'Aviso', texto: 'Olá.' })).toMatchObject({ codigo: 'OPT_OUT' })
  })
  it('vale para o número no escritório inteiro, com ou sem o nono dígito; autorizar de novo tira de todos', async () => {
    const c = await cenario()
    const { de, identidade_id } = await conversa(c)
    await escreve(m, c.sessao, { de, texto: 'SAIR', em: new Date(Date.now() + 1000) })
    const fone = de.split('@')[0]!
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${c.esc}, 'Outro cadastro', 'cliente') returning id`
    // O mesmo telefone, inativo, escrito sem o 9.
    const [outra] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, ativa) values (${c.esc}, ${p!.id}, 'telefone', ${`+${fone.slice(0, 4)}${fone.slice(5)}`}, false) returning id`
    await sql`update contato_canal set identidade_id = ${outra!.id} where escritorio_id = ${c.esc} and identidade_id = ${identidade_id}`
    await sql`update conversa set identidade_id = ${outra!.id}, pessoa_id = ${p!.id} where escritorio_id = ${c.esc}`
    const [cv] = await conversasDe(sql, c.esc)
    const mod = await modelo(c)
    expect(await chamar(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod })).toMatchObject({ codigo: 'OPT_OUT' })
    await ok(m, c.esc, 'u-ana', 'identidade.registrar_consentimento', { conversa_id: cv.id, autorizou: true, origem: 'Pediu por telefone.' })
    expect(await sql`select 1 from identidade where escritorio_id = ${c.esc} and opt_out_em is not null`).toHaveLength(0)
  })
})

describe('M6. o que foi escrito é o que sai', () => {
  it('arquivo trocado depois de a mensagem ser escrita não sai, nem com o cadastro nem com os bytes trocados', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const manda = (id: string) => ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [id] })
    const a = await arquivo(m, sql, c), b = await arquivo(m, sql, c), certo = await arquivo(m, sql, c)
    await manda(a)
    // O cadastro aponta para outro arquivo, com o hash dele.
    await sql`update documento set (caminho, hash_sha256) = (select caminho, hash_sha256 from documento where id = ${certo} and escritorio_id = ${c.esc}) where id = ${a} and escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    await manda(b)
    // Só o caminho muda: o hash do cadastro continua o de antes.
    await sql`update documento set caminho = (select caminho from documento where id = ${certo} and escritorio_id = ${c.esc}) where id = ${b} and escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    await manda(certo)
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).map((e) => e.erro_codigo).sort()).toEqual(['ANEXO_MUDOU', 'ANEXO_MUDOU', null])
    expect(enviadas(de)).toHaveLength(1)
  })
  it('anexos, quem fala, aprovação, canal, id externo, transcrição e remetente não mudam por fora', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const r = await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [await arquivo(m, sql, c)] })
    const id = r.mensagem_id as string
    for (const [chave, valor] of Object.entries({ anexos: [{ documento_id: 'outro' }], quem_fala: { tipo: 'pessoa', nome: 'Outra' }, aprovada_por: { usuario_id: 'u-x' }, categoria: 'guia_emitida', modo: 'cartao' })) {
      const muda = (tx: typeof sql) => tx`update mensagem set extras = coalesce(extras, '{}'::jsonb) || ${sql.json({ [chave]: valor } as never)} where id = ${id} and escritorio_id = ${c.esc}`
      await expect(muda(sql), chave).rejects.toThrow('não muda')
      // Nem quem se diz o CRM.
      await expect(sql.begin(async (tx) => { await tx`select set_config('heild.mensagem_do_crm', ${id}, true)`; await muda(tx as never) }), chave).rejects.toThrow('não muda')
    }
    for (const muda of [sql`update mensagem set canal_id = null where id = ${id} and escritorio_id = ${c.esc}`, sql`update mensagem set id_externo = 'X' where id = ${id} and escritorio_id = ${c.esc}`, sql`update mensagem set transcricao = 'X' where id = ${id} and escritorio_id = ${c.esc}`, sql`update mensagem set extras = extras || '{"remetente_confirmado":{}}' where id = ${id} and escritorio_id = ${c.esc}`])
      await expect(muda).rejects.toThrow('ferramentas do CRM')
    // Marcas que outras partes gravam continuam livres.
    await sql`update mensagem set extras = extras || '{"triagem_email":{"acao":"tarefa"}}' where id = ${id} and escritorio_id = ${c.esc}`
  })
})

describe('as baixas', () => {
  it('B1. envio que o gateway garante que não saiu tenta de novo até o limite, com espera crescente', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    const esperas: number[] = []
    for (let i = 0; i < m.d.config.tentativas_envio; i++) {
      m.sim.falhar(/POST \/api\/sendText/, 'cai_antes')
      await vencer(c)
      await drenar(m, c.esc, c.id)
      const [e] = await entregasDe(sql, c.esc)
      if (e.estado === 'na_fila') esperas.push(new Date(e.sair_em).getTime() - Date.now())
    }
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'INDISPONIVEL', tentativas: m.d.config.tentativas_envio })
    expect(esperas).toHaveLength(m.d.config.tentativas_envio - 1)
    expect(esperas.at(-1)!).toBeGreaterThan(esperas[0]! * 2)
    expect(enviadas(de)).toHaveLength(0)
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'Mensagem não entregue'`).toHaveLength(1)
  })
  it('B2. envio confirmado pelo eco também conta no teto do dia, uma vez só', async () => {
    const c = await cenario()
    const f = await frio(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { identidade_id: f.identidade_id, modelo_id: await modelo(c) })
    m.sim.falhar(/POST \/api\/sendText/, 'cai_depois')
    m.sim.falhar(/GET \/api\/.*\/messages\//, 'cai_antes')
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0].estado).toBe('em_duvida')
    const novos = async () => Number((await sql`select novos_no_dia from ritmo_canal where escritorio_id = ${c.esc}`)[0]?.novos_no_dia ?? 0)
    expect(await novos()).toBe(0)
    const s = enviadas(f.de)[0]!
    await entregar(m, mensagemWaha(c.sessao, { de: f.de, texto: s.texto, id: s.id, de_mim: true, source: 'api' }))
    expect((await entregasDe(sql, c.esc))[0].estado).toBe('enviada')
    expect(await novos()).toBe(1)
    await entregar(m, ackWaha(c.sessao, f.de, s.id, 2))
    await resolverPresas(m.d)
    expect(await novos()).toBe(1)
  })
  it('B3. uma dúvida com defeito não segura as outras', async () => {
    const c = await cenario()
    const ids: string[] = []
    for (let i = 0; i < 2; i++) {
      const { cv } = await conversa(c)
      m.sim.falhar(/POST \/api\/sendText/, 'cai_depois')
      m.sim.falhar(/GET \/api\/.*\/messages\//, 'cai_antes')
      ids.push(String((await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: `m${i}` })).mensagem_id))
      await drenar(m, c.esc, c.id)
    }
    expect((await entregasDe(sql, c.esc)).map((e) => e.estado)).toEqual(['em_duvida', 'em_duvida'])
    await sql.unsafe(`create function defeito_de_teste() returns trigger language plpgsql as $$ begin if new.mensagem_id = '${ids[0]}' then raise exception 'defeito de teste'; end if; return new; end $$; create trigger defeito_de_teste before update on entrega_mensagem for each row execute function defeito_de_teste()`)
    try {
      // A defeituosa é a mais antiga: passa antes da outra.
      for (const [i, id] of ids.entries()) await sql.begin(async (tx) => { await tx`set local session_replication_role = replica`; await tx`update entrega_mensagem set enviando_desde = now() - make_interval(mins => ${30 - i}) where escritorio_id = ${c.esc} and mensagem_id = ${id}` })
      await resolverPresas(m.d)
      expect((await entregasDe(sql, c.esc)).find((e) => e.mensagem_id === ids[1]).estado).toBe('enviada')
    } finally { await sql.unsafe('drop trigger defeito_de_teste on entrega_mensagem; drop function defeito_de_teste()') }
    await resolverPresas(m.d)
    expect((await entregasDe(sql, c.esc)).map((e) => e.estado)).toEqual(['enviada', 'enviada'])
  })
  it('aviso de entrega que chega antes da mensagem dele espera 12 tentativas e desiste sem alarme', async () => {
    const c = await cenario()
    await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(ackWaha(c.sessao, novoContato(), '3EB0NUNCAEXISTIU', 2)))
    const aviso = async () => (await sql`select situacao, tentativas from webhook_recebido where escritorio_id = ${c.esc} and tipo = 'message.ack'`)[0]!
    for (let i = 1; i <= 12; i++) {
      expect(await aviso()).toMatchObject({ situacao: 'pendente', tentativas: i - 1 })
      await sql`update webhook_recebido set processar_em = now() where escritorio_id = ${c.esc} and situacao = 'pendente'`
      while (await processarEntradas(m.d)) { /* até esvaziar */ }
    }
    expect(await aviso()).toMatchObject({ situacao: 'ignorado', tentativas: 12 })
  })
  it('Gmail: mensagem fora do formato não prende a caixa', async () => {
    const c = await caixa()
    m.sim.gmail.mensagens.set('torta', { id: 'torta', threadId: 7, payload: 'estranho' })
    m.sim.gmail.novas.push({ historico: ++m.sim.gmail.historico, id: 'torta' })
    await c.chega({ de: 'joao@cliente.test', texto: 'depois da torta' })
    expect(await conversasDe(sql, c.esc)).toHaveLength(1)
    expect(await sql`select situacao from webhook_recebido where escritorio_id = ${c.esc} and id_externo = 'bruto:torta'`).toEqual([{ situacao: 'falhou' }])
    m.sim.gmail.mensagens.delete('torta')
  })
  it('número oficial: antes de a Meta provar de quem é, nada entra por ele', async () => {
    const o = await oficial()
    const recebe = () => receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(avisoMeta(o.numero, { mensagens: [{ de: '5541999990009', texto: 'de outro escritório' }] })))
    await sql`update canal set situacao = 'conectando' where id = ${o.id} and escritorio_id = ${o.esc}`
    await recebe()
    expect(await sql`select 1 from webhook_recebido where escritorio_id = ${o.esc}`).toHaveLength(0)
    await o.ligar()
    await recebe()
    expect(await sql`select 1 from webhook_recebido where escritorio_id = ${o.esc}`).toHaveLength(1)
    await entregar(m)
  })
})
