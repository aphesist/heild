import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { lerExecucao, pessoa } from '../../integrantes/testes/ambiente.ts'
import { BASE_PADRAO } from '../../integrantes/src/setores/atendimento.ts'
import { avisarFalha } from '../src/entrada.ts'
import { fluxoDePartida } from '../src/fluxo/definicao.ts'
import { triarConversa, vencerFluxos } from '../src/tempos.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, esperar, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** A sexta leitura do delta: cliente arquivado, texto que não se vê e aviso a quem já saiu. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar({ workers: true, saida_parada: true }) })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql, { executa_sozinho: ['GES-TRIAR-REPASSAR'] })
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, texto = 'oi') {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  const entrada = (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.direcao === 'entrada')
  return { de, cv, entrada, ...k }
}
const textos = (chat: string) => m.sim.waha.filter((x) => x.chat === chat).map((x) => x.texto)
const erros = async (c: C) => (await entregasDe(sql, c.esc)).map((x) => x.erro_codigo)
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Temos uma novidade sua.'], ...o })).modelo_id)
const integrante = async (c: { esc: string }, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
const avisos = async (c: { esc: string }, usuario: string) => (await sql`select titulo, corpo from notificacao where escritorio_id = ${c.esc} and ${usuario} = any(destinatario_ids) order by criado_em, id`) as unknown as { titulo: string; corpo: string }[]
const naoSaiu = async (c: C, usuario: string) => (await avisos(c, usuario)).filter((x) => x.titulo === 'Mensagem não entregue' && /foi arquivado/.test(x.corpo)).length
const arquivar = (c: C) => sql`update cliente set arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
const desligar = (c: { esc: string }, usuario: string) => sql`update usuario set situacao = 'desativado' where escritorio_id = ${c.esc} and id = ${usuario}`
/** Tudo o que está na fila sai agora, também o que foi agendado. */
async function drenarTudo(c: C) {
  await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
  await drenar(m, c.esc, c.id)
}

const PERGUNTA = 'Como pego a segunda via do boleto?'
async function perguntaFrequente(c: C, modo: 'automatico' | 'cartao', antes: () => Promise<unknown> = async () => {}) {
  await sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: { resposta_factual: modo }, envio_pilotos: ['c-1'] })} where id = ${c.esc}`
  await comEscritorio(sql, c.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${tx.json(exemplosAprovados(BASE_PADRAO) as never)}, 1)`)
  const v = await conversa(c, PERGUNTA)
  const doc = await arquivo(m, sql, c)
  await sql`update documento set tipo = 'mensagem', mensagem_id = ${v.entrada.id}, metadados = ${sql.json({ texto_extraido: PERGUNTA })} where id = ${doc}`
  await antes()
  const { execucao_id } = await m.motor.iniciar(await pessoa(sql, c.esc, 'u-ana'), 'GES-FAQ-RESPONDER', { cliente_id: 'c-1', documento_id: doc })
  const ex = await esperar(() => lerExecucao(sql, c.esc, execucao_id), (e) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado))
  return { ...v, ex, envio: async () => (await sql`select metadados->'resposta_faq'->'envio' as envio from documento where id = ${doc}`)[0]!.envio }
}

describe('1. para cliente arquivado só sai o que uma pessoa escreve à mão depois', () => {
  it('a pergunta frequente em automático: arquivado antes, nem entra na fila; na fila, não sai', async () => {
    const c = await cenario()
    const antes = await perguntaFrequente(c, 'automatico', () => arquivar(c))
    expect(await antes.envio()).toMatchObject({ enviada: false, motivo: expect.stringContaining('está arquivado') })
    expect((await avisos(c, 'u-gestora')).map((x) => x.titulo)).toContain('O integrante não pôde escrever ao cliente')
    const d = await cenario()
    const v = await perguntaFrequente(d, 'automatico')
    expect(await v.envio()).toMatchObject({ enviada: true })
    await arquivar(d)
    await drenarTudo(d)
    expect([...textos(antes.de), ...textos(v.de)]).toEqual([])
    expect(await erros(d)).toEqual(['CLIENTE_ARQUIVADO'])
    expect(await naoSaiu(d, 'u-gestora')).toBe(1)
  })
  it('no chat do app do cliente, que não tem fila de saída, a resposta também não é escrita', async () => {
    const c = await cenario()
    const v = await perguntaFrequente(c, 'automatico', async () => { await sql`update conversa set canal_id = null where escritorio_id = ${c.esc}`; await arquivar(c) })
    expect(await v.envio()).toMatchObject({ enviada: false, motivo: expect.stringContaining('está arquivado') })
    expect((await mensagensDe(sql, c.esc, v.cv.id)).filter((x) => x.direcao === 'saida')).toEqual([])
  })
  it('o cartão do integrante: não se aprova depois de arquivar, nem se pede de novo; aprovado antes, não sai', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const pedir = () => integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Já estamos vendo o seu pedido.' })
    const [um, dois] = [await pedir(), await pedir()]
    await decidir(m, c.esc, 'u-gestora', { cartao_id: um.cartao_id, decisao: 'aprovar' })
    await arquivar(c)
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: dois.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: dois.cartao_id, decisao: 'editar', argumentos_editados: { texto: 'Outro texto.' } })).rejects.toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    expect(await pedir()).toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    await drenarTudo(c)
    expect(textos(de)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ARQUIVADO'])
    // Quem aprovou é avisado.
    expect(await naoSaiu(c, 'u-gestora')).toBe(1)
  })
  it('o cartão da pergunta frequente também não se aprova', async () => {
    const c = await cenario()
    const v = await perguntaFrequente(c, 'cartao')
    expect(v.ex.estado).toBe('aguardando_cartao')
    await arquivar(c)
    await expect(m.motor.decidirCartao(await pessoa(sql, c.esc, 'u-ana'), { cartao_id: v.ex.cartao_id!, decisao: 'aprovar' })).rejects.toThrow('O cliente foi arquivado. Recuse este cartão')
  })
  it('a agendada e o modelo mandado por pessoa', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const e = { conversa_id: cv.id, modelo_id: await modelo(c) }
    await ok(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', { ...e, quando: new Date(Date.now() + 86_400_000).toISOString() })
    await arquivar(c)
    expect(await chamar(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', e)).toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    await drenarTudo(c)
    expect(textos(de)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ARQUIVADO'])
    expect(await naoSaiu(c, 'u-gestora')).toBe(1)
  })
  it('a mensagem de pessoa que estava na fila não sai e quem escreveu é avisado; a escrita depois sai', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'escrita antes' })
    await arquivar(c)
    await drenarTudo(c)
    expect(textos(de)).toEqual([])
    expect(await naoSaiu(c, 'u-ana')).toBe(1)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'escrita depois' })
    await drenarTudo(c)
    expect(textos(de)).toEqual([expect.stringContaining('escrita depois')])
    // A conversa mostra que o cliente está arquivado, na lista e aberta.
    expect(await ok(m, c.esc, 'u-ana', 'conversa.obter', { conversa_id: cv.id })).toMatchObject({ cliente_arquivado: true })
    expect((await ok(m, c.esc, 'u-ana', 'conversa.listar', { visao: 'tela' })).linhas).toMatchObject([{ id: cv.id, cliente_arquivado: true }])
    // Desarquivado, tudo volta.
    await sql`update cliente set arquivado_em = null where escritorio_id = ${c.esc} and id = 'c-1'`
    expect(await ok(m, c.esc, 'u-ana', 'conversa.obter', { conversa_id: cv.id })).toMatchObject({ cliente_arquivado: false })
    expect((await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Olá de novo.' })).resultado).toBe('aguardando_aprovacao')
  })
  it('o menu do chatbot: arquivado antes, o fluxo nem começa e a equipe é avisada; no meio, para', async () => {
    const c = await cenario({ triagem: 'menu' })
    const no_menu = await conversa(c)
    expect(no_menu.cv.no_fluxo).toBe(true)
    await arquivar(c)
    // O menu que estava na fila não sai.
    await drenarTudo(c)
    expect(textos(no_menu.de)).toEqual([])
    const novo = await conversa(c, 'voltei')
    expect(novo.cv).toMatchObject({ no_fluxo: false, status: 'nova', cliente_id: 'c-1' })
    expect(await sql`select 1 from execucao_fluxo where conversa_id = ${novo.cv.id}`).toHaveLength(0)
    await escreve(m, c.sessao, { de: novo.de, texto: 'alguém?' })
    // Um aviso por conversa enquanto ninguém lê.
    expect((await avisos(c, 'u-gestora')).filter((x) => x.titulo === 'Mensagem de cliente arquivado')).toHaveLength(1)
    await drenarTudo(c)
    expect(textos(novo.de)).toEqual([])
  })
  it('com o menu já lido: nem "Ainda está aí?", nem a resposta à escolha', async () => {
    const c = await cenario({ triagem: 'menu' })
    const [um, dois] = [await conversa(c), await conversa(c)]
    await drenarTudo(c)
    const lidos = textos(um.de).length
    expect(lidos).toBeGreaterThan(0)
    await arquivar(c)
    await sql`update execucao_fluxo set lembrar_em = now() - interval '1 second' where conversa_id = ${um.cv.id}`
    await vencerFluxos(m.d)
    await escreve(m, c.sessao, { de: dois.de, texto: '1' })
    await drenarTudo(c)
    expect([textos(um.de).length, textos(dois.de).length]).toEqual([lidos, lidos])
    expect((await entregasDe(sql, c.esc)).filter((x) => x.estado !== 'enviada')).toEqual([])
    for (const v of [um, dois]) expect((await conversasDe(sql, c.esc)).find((x) => x.id === v.cv.id)).toMatchObject({ no_fluxo: false, status: 'nova' })
  })
  it('a triagem conversando: não começa, e a pergunta que estava na fila não sai', async () => {
    const c = await cenario({ triagem: 'integrante' })
    const v = await conversa(c)
    await esperar(() => entregasDe(sql, c.esc), (l) => l.length === 1, 60_000)
    await arquivar(c)
    await drenarTudo(c)
    expect(textos(v.de)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ARQUIVADO'])
    const execucoes = async () => (await sql`select count(*)::int as n from execucao where escritorio_id = ${c.esc} and procedimento_id = 'GES-TRIAR-REPASSAR'`)[0]!.n
    const n = await execucoes()
    const novo = await conversa(c, 'preciso da guia do imposto')
    // Nem pelo trabalho que já estava na fila quando o cliente foi arquivado.
    await new Promise((r) => setTimeout(r, 1200))
    await triarConversa(m.d, { escritorio_id: c.esc, conversa_id: novo.cv.id })
    expect(await execucoes()).toBe(n)
    expect((await avisos(c, 'u-gestora')).filter((x) => x.titulo === 'Mensagem de cliente arquivado')).toHaveLength(1)
    expect(textos(novo.de)).toEqual([])
  })
  it('o aviso de fora do horário e o de mudança de setor', async () => {
    const c = await cenario()
    // Aberto só num dia que não é hoje nem o vizinho.
    await sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ horario_atendimento: { ligado: true, inicio: '08:00', fim: '18:00', dias: [(new Date().getUTCDay() + 3) % 7] } })} where id = ${c.esc}`
    await conversa(c)
    expect(await entregasDe(sql, c.esc)).toHaveLength(1)
    await arquivar(c)
    const novo = await conversa(c, 'alguém?')
    expect(await entregasDe(sql, c.esc)).toHaveLength(1)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: novo.cv.id })
    expect(await ok(m, c.esc, 'u-ana', 'conversa.transferir', { conversa_ids: [novo.cv.id], setor: 'fiscal', avisar_cliente: true })).toMatchObject({ transferidas: [{ avisou_cliente: false }] })
    await drenarTudo(c)
    expect(m.sim.waha.filter((x) => x.sessao === c.sessao)).toEqual([])
  })
})

/** Parecem vazios no balão: largura zero, junção, braile em branco, enchimento do hangul, hífen opcional, sozinhos e juntos. */
const INVISIVEIS = ['\u200B', '\u2060', '\u2800', '\u3164', '\u00AD', '\u115F', '\uFFA0', '\uFE0F', '\u034F', '\u200B\u2800 \u3164\u00AD']
describe('2. o que não se vê não sai, por nenhum caminho', () => {
  it.each(INVISIVEIS.map((x) => [[...x].map((k) => k.codePointAt(0)!.toString(16)).join(' '), x]))('U+%s', async (_, x) => {
    const c = await cenario()
    const { cv, identidade_id } = await conversa(c)
    // Pessoa e integrante.
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: x })).toMatchObject({ resultado: 'erro' })
    expect(await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: x })).toMatchObject({ resultado: 'erro' })
    // Cartão editado.
    const { cartao_id } = await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Já vamos ver.' })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id, decisao: 'editar', argumentos_editados: { texto: x } })).rejects.toThrow()
    // Modelo inteiro, uma das redações, e a variável (por pessoa, por integrante e no cartão).
    const salvar = (textos: string[]) => chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Modelo novo', textos })
    expect(await salvar([x.repeat(6)])).toMatchObject({ campo: 'textos.0' })
    expect(await salvar(['Temos uma novidade sua.', x.repeat(6)])).toMatchObject({ campo: 'textos.1' })
    const modelo_id = await modelo(c, { textos: ['Sobre {assunto}: está no app.'] })
    const e = { conversa_id: cv.id, modelo_id }
    expect(await chamar(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', { ...e, variaveis: { assunto: x } })).toMatchObject({ resultado: 'erro' })
    expect(await integrante(c, 'mensagem.enviar_modelo', { ...e, variaveis: { assunto: x } })).toMatchObject({ resultado: 'erro' })
    const k = await integrante(c, 'mensagem.enviar_modelo', { ...e, variaveis: { assunto: 'a folha' } })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: k.cartao_id, decisao: 'editar', argumentos_editados: { variaveis: { assunto: x } } })).rejects.toThrow()
    // O assunto e o texto do e-mail novo.
    const e_mail = { setor: 'fiscal', identidade_id, assunto: 'Guia', texto: 'Olá.' }
    expect(await chamar(m, c.esc, 'u-ana', 'email.enviar', { ...e_mail, assunto: x.repeat(3) })).toMatchObject({ campo: 'assunto' })
    expect(await chamar(m, c.esc, 'u-ana', 'email.enviar', { ...e_mail, texto: x })).toMatchObject({ campo: 'texto' })
    // O que o chatbot e o aviso de fora do horário dizem.
    const definicao = fluxoDePartida(['fiscal', 'dp'])
    const [id, bloco] = Object.entries(definicao.blocos).find(([, b]) => 'texto' in b)!
    expect((await chamar(m, c.esc, 'u-gestora', 'fluxo.editar', { canal_id: c.id, definicao })).resultado).toBe('ok')
    expect(await chamar(m, c.esc, 'u-gestora', 'fluxo.editar', { canal_id: c.id, definicao: { ...definicao, blocos: { ...definicao.blocos, [id]: { ...bloco, texto: x } } } })).toMatchObject({ campo: `definicao.blocos.${id}.texto` })
    expect(await chamar(m, c.esc, 'u-admin', 'atendimento.configurar_horario', { ligado: true, mensagem: x.repeat(4) })).toMatchObject({ campo: 'mensagem' })
    expect(await entregasDe(sql, c.esc)).toEqual([])
  })
  it('o emoji de uma pessoa é resposta, e o texto com um caractere desses no meio também', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    for (const texto of ['👍', 'Pre\u00ADencha o for\u200Bmulário.']) await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto })
    await drenarTudo(c)
    expect(textos(de)).toHaveLength(2)
  })
  it('chave simples sem preencher não sai: pessoa, integrante, cartão editado e e-mail', async () => {
    const c = await cenario()
    const { cv, identidade_id } = await conversa(c)
    for (const texto of ['Olá, {cliente}!', 'Olá, {{cliente}}!', 'Olá {}']) {
      expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto }), texto).toMatchObject({ codigo: 'TEXTO_COM_LACUNA' })
      const { cartao_id } = await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Já vamos ver.' })
      await expect(decidir(m, c.esc, 'u-gestora', { cartao_id, decisao: 'editar', argumentos_editados: { texto } })).rejects.toMatchObject({ codigo: 'TEXTO_COM_LACUNA' })
      expect(await chamar(m, c.esc, 'u-ana', 'email.enviar', { setor: 'fiscal', identidade_id, assunto: 'Guia', texto })).toMatchObject({ codigo: 'TEXTO_COM_LACUNA' })
    }
    expect(await entregasDe(sql, c.esc)).toEqual([])
  })
})

describe('4. o aviso de falha vai a quem está no escritório', () => {
  const falha = (c: C, mensagem_id: string) => comEscritorio(sql, c.esc, (tx) => avisarFalha(m.d, tx, mensagem_id, { codigo: 'RECUSADO', mensagem: 'Não deu.' }))
  it('quem escreveu saiu: vai a quem gere o setor; quem está fica com o seu', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const r = await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá' })
    await falha(c, r.mensagem_id)
    const tem = async (u: string) => (await avisos(c, u)).filter((x) => x.corpo === 'Não deu.').length
    expect([await tem('u-ana'), await tem('u-gestora')]).toEqual([1, 0])
    await desligar(c, 'u-ana')
    await falha(c, r.mensagem_id)
    expect([await tem('u-ana'), await tem('u-gestora')]).toEqual([1, 1])
  })
  it('a execução que parou depois da aprovação de quem já saiu', async () => {
    const c = await cenario()
    const v = await perguntaFrequente(c, 'cartao')
    // Na mesma transação da decisão, a resposta sai da base e a pessoa sai do escritório: o efeito para.
    const nome = `nona_${Date.now()}`
    await sql.unsafe(`create function ${nome}() returns trigger language plpgsql security definer as $$ begin
      update usuario set situacao = 'desativado' where escritorio_id = new.escritorio_id and id = 'u-ana';
      update memoria_setor set valor = '[]'::jsonb where escritorio_id = new.escritorio_id and chave = 'faq'; return null; end $$;
      create trigger ${nome} after update on cartao_aprovacao for each row when (new.escritorio_id = '${c.esc}' and new.status = 'aprovado' and old.status = 'pendente') execute function ${nome}()`)
    try {
      await m.motor.decidirCartao(await pessoa(sql, c.esc, 'u-ana'), { cartao_id: v.ex.cartao_id!, decisao: 'aprovar' })
      await esperar(() => lerExecucao(sql, c.esc, v.ex.id), (e) => e.estado === 'falhou')
    } finally { await sql.unsafe(`drop trigger ${nome} on cartao_aprovacao; drop function ${nome}()`) }
    expect((await avisos(c, 'u-ana')).filter((x) => /parou depois/.test(x.titulo))).toEqual([])
    expect((await avisos(c, 'u-gestora')).filter((x) => /parou depois de aprovado/.test(x.titulo))).toHaveLength(1)
  })
})

describe('5. o cartão mostra o assunto que vai', () => {
  async function comCaixa() {
    const s = await semear(sql)
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector: 'email_local', endereco: `caixa${Date.now()}${Math.floor(Math.random() * 1e6)}@escritorio.test` })
    await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${s.esc}, 'Marina Souza', 'cliente') returning id`
    const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${s.esc}, ${p!.id}, 'email', ${`marina${Math.random()}@padaria.test`}, true, true) returning id`
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${s.esc}, ${p!.id}, 'c-1')`
    return { ...s, ...c, identidade_id: String(i!.id) }
  }
  const assuntoNoCartao = async (id: string) => (await sql`select argumentos->'para'->'texto'->>'assunto' as a from cartao_aprovacao where id = ${id}`)[0]!.a
  const assuntoDa = async (mensagem_id: string) => (await sql`select extras->>'assunto' as a from mensagem where id = ${mensagem_id}`)[0]!.a
  it('com a conversa de e-mail aberta, é o dela, pelo contato ou pela conversa; sem ela, o do modelo', async () => {
    const c = await comCaixa()
    const um = await modelo(c, { assunto: 'Assunto do primeiro' })
    const dois = await modelo(c, { assunto: 'Assunto do segundo' })
    const e = { identidade_id: c.identidade_id, modelo_id: um }
    const k = await integrante(c, 'mensagem.enviar_modelo', e)
    expect(await assuntoNoCartao(k.cartao_id)).toBe('Assunto do primeiro')
    const r = (await decidir(m, c.esc, 'u-gestora', { cartao_id: k.cartao_id, decisao: 'aprovar' }) as any).dados.resultado
    expect(await assuntoDa(r.mensagem_id)).toBe('Assunto do primeiro')
    for (const alvo of [{ identidade_id: c.identidade_id }, { conversa_id: r.conversa_id }]) {
      const s = await integrante(c, 'mensagem.enviar_modelo', { ...alvo, modelo_id: dois })
      expect(await assuntoNoCartao(s.cartao_id)).toBe('Assunto do primeiro')
      const x = (await decidir(m, c.esc, 'u-gestora', { cartao_id: s.cartao_id, decisao: 'aprovar' }) as any).dados.resultado
      expect(x.conversa_id).toBe(r.conversa_id)
      expect(await assuntoDa(x.mensagem_id)).toBe('Assunto do primeiro')
    }
    // Na conversa em que o cliente já escreveu, sai como resposta, e o cartão diz isso; a resposta que chega depois não o desatualiza.
    const antes = await integrante(c, 'mensagem.enviar_modelo', { conversa_id: r.conversa_id, modelo_id: dois })
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo, canal_id, id_externo) values (${c.esc}, ${`m${Math.random()}`}, ${r.conversa_id}, 'entrada', 'email', 'pessoa', 'ok', ${c.id}, ${`x${Math.random()}`})`
    })
    const depois = await integrante(c, 'mensagem.enviar_modelo', { conversa_id: r.conversa_id, modelo_id: dois })
    expect(await assuntoNoCartao(depois.cartao_id)).toBe('Re: Assunto do primeiro')
    for (const x of [antes, depois]) expect((await decidir(m, c.esc, 'u-gestora', { cartao_id: x.cartao_id, decisao: 'aprovar' })).resultado).toBe('ok')
    // Encerrada enquanto o cartão esperava: a mensagem abriria outra, com outro assunto.
    const tarde = await integrante(c, 'mensagem.enviar_modelo', { identidade_id: c.identidade_id, modelo_id: dois })
    await sql`update conversa set status = 'resolvida', resolvida_em = now() where id = ${r.conversa_id}`
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: tarde.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'ASSUNTO_MUDOU' })
  })
  it('no WhatsApp não há assunto', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const k = await integrante(c, 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c, { assunto: 'Só no e-mail' }) })
    expect(await assuntoNoCartao(k.cartao_id)).toBe('')
  })
  it('quem envia pelo registro vê o texto com o dado dentro antes de enviar', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const [t] = await sql`insert into tarefa ${sql({ escritorio_id: c.esc, cliente_id: 'c-1', setor_id: 'fiscal', atividade_id: 'DP-006', titulo: 'Rescisão do João', origem: 'core', quem_conclui: 'pessoa', status: 'concluida', status_desde: new Date(), concluida_em: new Date(), concluida_por_tipo: 'usuario', prioridade: 'normal', competencia: '2026-11' })} returning id`
    const e = { conversa_id: cv.id, registro_id: t!.id, modelo_id: await modelo(c, { categoria: 'tarefa_concluida', textos: ['O serviço {servico} terminou.'] }) }
    const r = await ok(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', { ...e, validar_apenas: true })
    expect(r).toEqual({ validado: true, texto: 'O serviço Rescisão do João terminou.', assunto: null })
    expect(await entregasDe(sql, c.esc)).toEqual([])
    // O cartão do integrante mostra o mesmo texto.
    const k = await integrante(c, 'mensagem.enviar_modelo', e)
    expect(k.resumo_humano).toContain('O serviço Rescisão do João terminou.')
  })
})
