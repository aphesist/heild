import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { lerEnderecos, remetenteAutenticado } from '../src/adaptadores/mime.ts'
import { processarEntradas, receberWebhook } from '../src/entrada.ts'
import { baixarMidia, lerCaixa } from '../src/tempos.ts'
import { mensagemWaha, pedidoWaha } from './simuladores.ts'
import { arquivo, chamar, contatoDoCliente, conversasDe, drenar, entregar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O que a terceira leitura do CRM apontou: cada teste cai se a correção for retirada. */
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
const enviadas = (chat: string, q = m) => q.sim.waha.filter((x) => x.chat === chat)
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}, q = m) => String((await ok(q, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Aviso ${Math.random()}`, textos: ['Sua guia está pronta.'], ...o })).modelo_id)
const vencer = (c: { esc: string }) => sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`

let serie = 0
async function caixa() {
  const conector = 'gmail'
  const s = await semear(sql)
  const endereco = `terceira${Date.now()}${++serie}@escritorio.test`
  const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector, endereco })
  m.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_REFRESH_TOKEN`] = 'renovacao-boa'
  m.sim.gmail.caixa = endereco
  await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  const ler = async () => {
    await lerCaixa(m.d, s.esc, String(c.id))
    while (await processarEntradas(m.d)) { /* até esvaziar */ }
  }
  await ler()
  const chega = async (o: { de: string; texto: string; fio?: string; autenticacao?: string | null; anexo?: { nome: string; mime: string; bytes: Buffer } }) => {
    const id = `r3-${++serie}`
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

const avisos = async (c: { esc: string }, titulo: string) => (await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = ${titulo}`).length
const FORJADO = 'mx.google.com; dmarc=fail header.from=padaria.test'
const textos = (chat: string, q = m) => enviadas(chat, q).map((x) => x.texto.split('\n').at(-1))

describe('2. a resposta automática é da hora em que nasceu', () => {
  /** O cliente escreve com o número já na fila: o menu fica por sair. */
  async function menuNaFila(q = m) {
    const c = await cenario({ triagem: 'menu' }, q)
    const { cv, de } = await conversa(c, 'oi', q)
    expect(await entregasDe(sql, c.esc)).toMatchObject([{ estado: 'na_fila', natureza: 'resposta' }])
    return { c, cv, de }
  }
  it.each([
    ['assumiu', async (c: C, cv: { id: string }) => void (await ok(m, c.esc, 'u-gestora', 'conversa.assumir', { conversa_id: cv.id }))],
    ['encerrou', async (c: C, cv: { id: string }) => void (await ok(m, c.esc, 'u-gestora', 'conversa.resolver', { conversa_id: cv.id }))],
    ['falou pelo aparelho', async (c: C, _: { id: string }, de: string) => escreve(m, c.sessao, { de, de_mim: true, texto: 'Oi, é a Ana', em: new Date(Date.now() + 1000) })],
  ] as const)('uma pessoa %s antes de ela sair: descartada, sem alarme', async (_, fazer) => {
    const { c, cv, de } = await menuNaFila()
    await fazer(c, cv, de)
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'PESSOA_ASSUMIU' })
    expect(await avisos(c, 'Mensagem não entregue')).toBe(0)
  })
  it('ninguém pegou e passou da hora: não sai atrasada, e a equipe fica sabendo', async () => {
    const q = await montar()
    try {
      const { c, de } = await menuNaFila(q)
      q.relogio.agora = new Date(Date.now() + 61 * 60_000)
      await drenar(q, c.esc, c.id)
      expect(enviadas(de, q)).toHaveLength(0)
      expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'PERDEU_A_HORA' })
      expect(await avisos(c, 'Mensagem não entregue')).toBeGreaterThan(0)
    } finally { await q.fechar() }
  })
  it('fora da hora dos avisos: descarta em vez de guardar para a manhã', async () => {
    // Uma janela que não inclui agora, seja que hora for.
    const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date()))
    const inicio = h >= 12 ? 1 : 20
    const q = await montar({ config: { avisos: { inicio: `${String(inicio).padStart(2, '0')}:00`, fim: `${String(inicio + 1).padStart(2, '0')}:00`, dias: [0, 1, 2, 3, 4, 5, 6] } } })
    try {
      const { c, de } = await menuNaFila(q)
      await sql`update contato_canal set ultima_entrada_em = now() - interval '3 hours' where escritorio_id = ${c.esc}`
      await drenar(q, c.esc, c.id)
      expect(enviadas(de, q)).toHaveLength(0)
      expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'PERDEU_A_HORA' })
    } finally { await q.fechar() }
  })
})

describe('3 e 8. quem pediu para sair e um e-mail forjado', () => {
  it('o e-mail sem prova não reabre o canal de quem se descadastrou; confirmado o remetente, dá para responder', async () => {
    const c = await caixa()
    const i = await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'SAIR' })
    await c.chega({ de: 'dona@padaria.test', texto: 'mudei de ideia', fio, autenticacao: FORJADO })
    const [cv] = await conversasDe(sql, c.esc)
    const responder = () => chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    expect(await responder()).toMatchObject({ codigo: 'OPT_OUT' })
    expect(await chamar(m, c.esc, 'u-ana', 'email.enviar', { setor: 'fiscal', identidade_id: i.identidade_id, assunto: 'Aviso', texto: 'Olá.' })).toMatchObject({ codigo: 'OPT_OUT' })
    const falsa = (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.corpo === 'mudei de ideia')
    await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: cv.id, mensagem_ids: [falsa.id] })
    expect(await responder()).toMatchObject({ resultado: 'ok' })
  })
  it('"SAIR" sem prova: não descadastra, e a equipe é avisada para conferir', async () => {
    const c = await caixa()
    const i = await pessoaCom(c.esc, 'dona@padaria.test')
    await c.chega({ de: 'dona@padaria.test', texto: 'SAIR', autenticacao: FORJADO })
    expect((await sql`select opt_out_em from identidade where id = ${i.identidade_id}`)[0]!.opt_out_em).toBeNull()
    expect(await avisos(c, 'Pedido para não receber avisos, sem prova do remetente')).toBeGreaterThan(0)
  })
  it('resposta já na fila quando o cliente manda "SAIR": não sai, e quem escreveu fica sabendo', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Já vejo.' })
    await escreve(m, c.sessao, { de, texto: 'SAIR', em: new Date(Date.now() + 2000) })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'OPT_OUT' })
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'Mensagem não entregue' and destinatario_ids = array['u-ana']`).toHaveLength(1)
  })
})

describe('5 e 7. o anexo que não se sabe de quem é', () => {
  it('chegou por outra conversa: não sai por esta, nem se a ligação mudar com a mensagem na fila', async () => {
    const c = await cenario()
    const a = await conversa(c)
    const b = await conversa(c)
    const [deA] = await mensagensDe(sql, c.esc, a.cv.id)
    const [deB] = await mensagensDe(sql, c.esc, b.cv.id)
    const doc = await arquivo(m, sql, c)
    const chegouPor = (id: string) => sql`update documento set cliente_id = null, mensagem_id = ${id} where id = ${doc} and escritorio_id = ${c.esc}`
    const mandar = () => chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: a.cv.id, texto: 'Segue', documento_ids: [doc] })
    await chegouPor(deB.id)
    expect(await mandar()).toMatchObject({ resultado: 'erro', codigo: 'ANEXO_SEM_CLIENTE' })
    await chegouPor(deA.id)
    expect(await mandar()).toMatchObject({ resultado: 'ok' })
    await chegouPor(deB.id)
    await drenar(m, c.esc, c.id)
    expect(enviadas(a.de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'ANEXO_SEM_CLIENTE' })
  })
  it('veio de e-mail com o remetente por confirmar: nem na própria conversa', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    await c.chega({ de: 'dona@padaria.test', texto: 'segue', autenticacao: FORJADO })
    const [cv] = await conversasDe(sql, c.esc)
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    const doc = await arquivo(m, sql, c)
    await sql`update documento set cliente_id = null where id = ${doc} and escritorio_id = ${c.esc}`
    await sql`update documento set mensagem_id = ${msg.id} where id = ${doc} and escritorio_id = ${c.esc}`
    const mandar = () => chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc] })
    expect(await mandar()).toMatchObject({ codigo: 'ANEXO_SEM_CLIENTE' })
    await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: cv.id, mensagem_ids: [msg.id] })
    expect(await mandar()).toMatchObject({ resultado: 'ok' })
  })
  it('arquivo cujo hash ainda não foi calculado espera a conferência', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const doc = await arquivo(m, sql, c)
    await sql`update documento set hash_sha256 = 'em_conferencia' where id = ${doc} and escritorio_id = ${c.esc}`
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc] })).toMatchObject({ codigo: 'ANEXO_EM_CONFERENCIA' })
  })
})

describe('6 e 16. o resultado do provedor', () => {
  const prova = (valor: string, from = 'Marina <marina@padaria.test>') => remetenteAutenticado([{ name: 'Authentication-Results', value: valor }, { name: 'From', value: from }], 'marina@padaria.test', 'mx.google.com')
  const bom = 'dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=padaria.test'
  it('o resumo do ARC, em comentário, não anula nem prova', () => {
    const arc = 'arc=pass (i=1 spf=pass spfdomain=padaria.test dkim=pass dkdomain=padaria.test dmarc=pass fromdomain=padaria.test)'
    expect(prova(`mx.google.com; dkim=pass header.i=@padaria.test header.s=selector1 header.b=abc; ${arc}; spf=pass (google.com: domain of marina@padaria.test designates 40.107.0.1 as permitted sender) smtp.mailfrom=marina@padaria.test; ${bom}`)).toBe(true)
    expect(prova(`mx.google.com; ${arc}; spf=pass smtp.mailfrom=marina@padaria.test`)).toBe(false)
    expect(prova(`mx.google.com; ${arc}; dmarc=fail header.from=padaria.test`)).toBe(false)
    expect(prova(`mx.google.com; spf=pass smtp.mailfrom="x"@atacante.test; ${arc}; ${bom}`)).toBe(false)
  })
  it('aspas coladas ao endereço são parte dele: não há de quem provar', () => {
    for (const from of ['<"x"marina@padaria.test>', '"x"marina@padaria.test', 'Marina <marina@padaria.test"x">']) {
      expect(lerEnderecos(from).unico, from).toBe(false)
      expect(prova(`mx.google.com; ${bom}`, from), from).toBe(false)
    }
    for (const from of ['"Marina Souza" <marina@padaria.test>', '"Marina"<marina@padaria.test>', 'marina@padaria.test (Marina)']) expect(prova(`mx.google.com; ${bom}`, from), from).toBe(true)
  })
})

describe('9 a 11. a vez na fila', () => {
  const recusa = { status: 429, corpo: { message: 'Too Many Requests' } }
  it('a que o fornecedor mandou esperar segura a vez da conversa', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    for (const texto of ['um', 'dois']) await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto })
    m.sim.falhar(/POST \/api\/sendText/, recusa)
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual([])
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', erro_codigo: 'LIMITE_EXTERNO', tentativas: 0, esperas_do_limite: 1 })
    // Mesmo que o prazo dado seja longo.
    await sql`update entrega_mensagem set sair_em = now() + interval '1 hour' where escritorio_id = ${c.esc} and erro_codigo = 'LIMITE_EXTERNO'`
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual([])
    await vencer(c)
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual(['um', 'dois'])
  })
  it('o aviso que o fornecedor mandou esperar não prende por horas a resposta escrita depois', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 3_600_000).toISOString() })
    await vencer(c)
    m.sim.falhar(/POST \/api\/sendText/, { ...recusa, cabecalhos: { 'retry-after': '3600' } })
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', natureza: 'iniciada', erro_codigo: 'LIMITE_EXTERNO', esperas_do_limite: 1 })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Resposta de agora' })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual(['Resposta de agora'])
  })
  it('a espera cresce e tem fim: no limite, falha e avisa', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'um' })
    const daVez = async (esperas: number) => {
      await sql`update entrega_mensagem set esperas_do_limite = ${esperas}, sair_em = now() where escritorio_id = ${c.esc}`
      m.sim.falhar(/POST \/api\/sendText/, recusa)
      await drenar(m, c.esc, c.id)
      return (await entregasDe(sql, c.esc))[0]
    }
    expect(new Date((await daVez(4)).sair_em).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000)
    expect(await daVez(m.d.config.esperas_do_limite - 1)).toMatchObject({ estado: 'na_fila' })
    expect(await daVez(m.d.config.esperas_do_limite)).toMatchObject({ estado: 'falhou', erro_codigo: 'LIMITE_EXTERNO' })
    expect(enviadas(de)).toHaveLength(0)
    expect(await avisos(c, 'Mensagem não entregue')).toBe(1)
  })
  it('a agendada que espera o ritmo das iniciadas não segura a resposta escrita depois', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 3_600_000).toISOString() })
    await vencer(c)
    await drenar(m, c.esc, c.id)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 3_600_000).toISOString() })
    await vencer(c)
    // Mesmo a que já falhou por pouco: sem ritmo, ela não sai agora de qualquer jeito.
    m.sim.falhar(/POST \/api\/sendText/, 'cai_antes')
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc)).at(-1)).toMatchObject({ estado: 'na_fila', natureza: 'iniciada', tentativas: 1 })
    await sql`update ritmo_canal set proxima_iniciada_em = now() + interval '10 minutes' where escritorio_id = ${c.esc}`
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Resposta de agora' })
    await drenar(m, c.esc, c.id)
    expect(textos(de).at(-1)).toBe('Resposta de agora')
    expect(enviadas(de)).toHaveLength(2)
  })
})

describe('12. e-mail forjado num fio parado', () => {
  it('não reabre a conversa resolvida: abre outra, ligada a ela, e o próximo e-mail do cliente volta à dele', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'segue o pedido' })
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-gestora', 'conversa.resolver', { conversa_id: cv.id })
    for (const texto of ['mude o endereço', 'e então?']) await c.chega({ de: 'dona@padaria.test', texto, fio, autenticacao: FORJADO })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(2)
    expect(l[0].status).toBe('resolvida')
    expect(l[1]).toMatchObject({ status: 'nova', cliente_id: null, conversa_anterior_id: cv.id, fio_externo: null })
    expect(await mensagensDe(sql, c.esc, l[1].id)).toHaveLength(2)
    await c.chega({ de: 'dona@padaria.test', texto: 'obrigada', fio })
    const [antiga] = await conversasDe(sql, c.esc)
    expect(antiga.status).not.toBe('resolvida')
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1).corpo).toBe('obrigada')
  })
  it('não encerra a espera pelo cliente', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'segue o pedido' })
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-gestora', 'conversa.marcar_aguardando', { conversa_id: cv.id, quem: 'cliente' })
    await c.chega({ de: 'dona@padaria.test', texto: 'aqui está', fio, autenticacao: FORJADO })
    expect((await conversasDe(sql, c.esc))[0].status).toBe('aguardando_cliente')
    await c.chega({ de: 'dona@padaria.test', texto: 'agora sim', fio })
    expect((await conversasDe(sql, c.esc))[0].status).not.toBe('aguardando_cliente')
  })
})

describe('15. o cliente é ligado enquanto o arquivo desce', () => {
  it('o documento nasce no cliente certo', async () => {
    const c = await cenario()
    const ref = 'http://wa-gateway:3000/api/files/corrida.pdf'
    m.sim.arquivos.set('corrida.pdf', Buffer.from('%PDF-1.4 corrida'))
    await escreve(m, c.sessao, { de: novoContato(), midia: { url: ref, mimetype: 'application/pdf', filename: 'corrida.pdf' } })
    const [cv] = await conversasDe(sql, c.esc)
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    const armazem = { ...m.d.armazem, guardar: async (a: Parameters<typeof m.d.armazem.guardar>[0]) => {
      await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })
      return m.d.armazem.guardar(a)
    } }
    await baixarMidia({ ...m.d, armazem }, { escritorio_id: c.esc, mensagem_id: msg.id, indice: 0, ref }, false)
    expect(await sql`select cliente_id from documento where escritorio_id = ${c.esc}`).toEqual([{ cliente_id: 'c-1' }])
  })
})

describe('17. número arquivado', () => {
  it('o que chegou por ele sai da fila de entrada, e os outros seguem', async () => {
    const c = await cenario()
    await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(c.sessao, { de: novoContato(), texto: 'oi' })))
    const vez = async () => (await m.sql`select * from heild_interno.crm_entradas_pendentes(1000)`).filter((x) => x.canal_id === c.id)
    expect(await vez()).toHaveLength(1)
    await sql`update canal set arquivado_em = now() where id = ${c.id} and escritorio_id = ${c.esc}`
    expect(await vez()).toHaveLength(0)
    expect((await conversa(await cenario())).cv).toBeTruthy()
    await entregar(m)
  })
})

describe('17. uma conversa com defeito', () => {
  it('não para a entrada das outras', async () => {
    const [ruim, boa] = [await cenario(), await cenario()]
    const de = novoContato()
    for (const c of [ruim, boa]) await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(c.sessao, { de, texto: 'oi' })))
    // Toda transação do primeiro escritório falha ao abrir.
    const quebra = (alvo: object): never =>
      new Proxy(alvo, {
        apply: (f, eu, args) => {
          if (args.some((a: unknown) => typeof a === 'string' && a.includes(ruim.esc))) throw new Error('defeito de teste')
          return Reflect.apply(f as never, eu, args)
        },
        get: (f, k) => (k === 'begin' ? (fn: (tx: never) => unknown) => m.d.sql.begin((tx) => fn(quebra(tx)) as never) : Reflect.get(f, k)),
      }) as never
    await processarEntradas({ ...m.d, sql: quebra(m.d.sql) }, 1000)
    expect(await conversasDe(sql, ruim.esc)).toHaveLength(0)
    expect(await conversasDe(sql, boa.esc)).toHaveLength(1)
    await entregar(m)
    expect(await conversasDe(sql, ruim.esc)).toHaveLength(1)
  })
})

describe('contato a partir do fio', () => {
  it('quem entrou no fio e foi conferido vira contato do cliente, por uma pessoa: as próximas chegam sem a marca', async () => {
    const c = await caixa()
    await pessoaCom(c.esc, 'dona@padaria.test')
    const fio = await c.chega({ de: 'dona@padaria.test', texto: 'segue o pedido' })
    await c.chega({ de: 'socio@padaria.test', texto: 'sou o sócio', fio })
    const [cv] = await conversasDe(sql, c.esc)
    const dele = (await mensagensDe(sql, c.esc, cv.id)).at(-1)
    const p = { conversa_id: cv.id, mensagem_id: dele.id }
    expect(await chamar(m, c.esc, 'u-gestora', 'conversa.adicionar_contato', p)).toMatchObject({ codigo: 'REMETENTE_NAO_CONFIRMADO' })
    await ok(m, c.esc, 'u-gestora', 'conversa.confirmar_remetente', { conversa_id: cv.id, mensagem_ids: [dele.id] })
    expect((await chamar(m, c.esc, 'u-dp', 'conversa.adicionar_contato', p)).resultado).not.toBe('ok')
    expect(await ok(m, c.esc, 'u-gestora', 'conversa.adicionar_contato', p)).toMatchObject({ pessoa_id: dele.autor_id, cliente_id: 'c-1' })
    await c.chega({ de: 'socio@padaria.test', texto: 'pode mandar', fio })
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1).extras).not.toHaveProperty('remetente_nao_confirmado')
  })
})

describe('a marca de restauração', () => {
  it('o papel da API não a usa para apagar nem reescrever o que foi dito, nem trocar o anexo ou o cliente para quem foi escrito', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const doc = await arquivo(m, sql, c)
    const { mensagem_id } = await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [doc] })
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    const comMarca = (papel: 'api' | 'dono', fazer: (tx: Parameters<Parameters<typeof comEscritorio>[2]>[0]) => Promise<unknown>) => {
      const rodar = async (tx: Parameters<Parameters<typeof comEscritorio>[2]>[0]) => {
        await tx`select set_config('heild.restaurando', 'sim', true)`
        return fazer(tx)
      }
      return papel === 'api' ? comEscritorio(sql, c.esc, rodar) : sql.begin((tx) => rodar(tx as never))
    }
    // O aceite tem uma barreira antes do gatilho: a RLS não dá política de exclusão, e o comando não acha linha.
    await comMarca('api', (tx) => tx`delete from aceite_risco_whatsapp where escritorio_id = ${c.esc}`)
    expect(await sql`select 1 from aceite_risco_whatsapp where escritorio_id = ${c.esc}`).not.toHaveLength(0)
    for (const t of ['mensagem', 'conversa']) await expect(comMarca('api', (tx) => tx`delete from ${tx(t)} where escritorio_id = ${c.esc}`), t).rejects.toThrow('não permitida')
    for (const papel of ['api', 'dono'] as const) {
      await expect(comMarca(papel, (tx) => tx`update mensagem set corpo = 'outra coisa' where id = ${msg.id} and escritorio_id = ${c.esc}`)).rejects.toThrow('não se reescreve')
      for (const troca of [{ anexos: [] }, { cliente_id: 'c-9' }, { cliente_certo: false }]) await expect(comMarca(papel, (tx) => tx`update mensagem set extras = extras || ${tx.json(troca as never)} where id = ${mensagem_id} and escritorio_id = ${c.esc}`), JSON.stringify(troca)).rejects.toThrow('depois de gravada')
      await expect(comMarca(papel, (tx) => tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo) values (${c.esc}, ${cv.id}, 'saida', 'whatsapp', 'usuario', 'x')`)).rejects.toThrow('só sai pelas ferramentas')
    }
    // A função de restaurar roda como o dono dela e apaga tudo.
    await comEscritorio(sql, c.esc, (tx) => tx`select restaurar_demonstracao()`)
    expect(await sql`select 1 from mensagem where escritorio_id = ${c.esc}`).toHaveLength(0)
  })
})
