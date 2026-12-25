import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { colunasDaDecisao, comEscritorio, decisaoAssinada, type Tx } from '@heild/processos'
import { chegouPeloApp } from '../src/chegada.ts'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { adulterar, arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, entregar, escreve, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem, type Semente } from './ambiente.ts'
import { mensagemWaha } from './simuladores.ts'

/** O escritório responde pelo app do cliente e marca a conversa como lida; e a conversa transferida que ficou aberta. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar({ workers: true, saida_parada: true }) })
afterAll(async () => { await m.fechar(); await sql.end() })

type C = Semente & { id: string; sessao: string }
async function cenario(): Promise<C> {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual' })) }
}
const lerCv = async (id: string) => (await sql`select * from conversa where id = ${id}`)[0] as any
const integrante = async (c: C, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
const saidas = async (c: C, id: string) => (await mensagensDe(sql, c.esc, id)).filter((x) => x.direcao === 'saida')

/** Conversa do app com uma mensagem do cliente, como o executor a deixa. */
async function noApp(c: C, o: { responsavel_id?: string | null; cliente_id?: string | null; canal?: string } = {}) {
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${c.esc}, 'Marina Souza', 'cliente') returning id`
  const id = randomUUID()
  await sql`insert into conversa (escritorio_id, id, pessoa_id, cliente_id, setor_id, status, responsavel_id, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, ${id}, ${p!.id}, ${o.cliente_id === undefined ? 'c-1' : o.cliente_id}, 'gestao_atendimento', 'nova', ${o.responsavel_id ?? null}, ${o.canal ?? 'chat_app'}, now())`
  return { id, pessoa_id: String(p!.id), ...(await chega(c, id, 'nova', true)) }
}
const chega = (c: C, id: string, status: string, nasce = false) => comEscritorio(m.sql, c.esc, async (tx) => {
  const [x] = await tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo, ordem) select escritorio_id, id, 'entrada', 'chat_app', 'pessoa', pessoa_id, 'Preciso da guia.', 7 from conversa where id = ${id} returning id`
  const r = await chegouPeloApp(tx, { conversa_id: id, mensagem_ids: [String(x!.id)], antes: nasce ? null : { status } })
  return { mensagem_id: String(x!.id), r }
})

describe('responder pelo app', () => {
  it('a pessoa responde: a mensagem fica na conversa como a tela a desenha, sem fila, e a conversa passa a ser dela, já lida', async () => {
    const c = await cenario()
    const a = await noApp(c)
    expect((await lerCv(a.id)).extras.tela.naoLidas).toBe(1)
    const r = await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: a.id, texto: 'Segue hoje à tarde.', responde_a: a.mensagem_id })
    expect(r).toMatchObject({ conversa_id: a.id, entrega: 'no_app' })
    const [s] = await saidas(c, a.id)
    const [u] = await sql`select nome from usuario where escritorio_id = ${c.esc} and id = 'u-ana'`
    expect(s).toMatchObject({ id: r.mensagem_id, canal: 'chat_app', canal_id: null, autor_tipo: 'usuario', autor_id: 'u-ana', corpo: 'Segue hoje à tarde.', ordem: 8, extras: { natureza: 'resposta', cliente_id: 'c-1' } })
    expect(s.extras.item).toEqual({ tipo: 'mensagem', id: r.mensagem_id.slice(a.id.length + 1), de: 'atendente', autor: u!.nome, hora: expect.stringMatching(/^\d\d:\d\d$/), canal: 'app', texto: 'Segue hoje à tarde.' })
    expect(await sql`select 1 from entrega_mensagem where mensagem_id = ${r.mensagem_id}`).toHaveLength(0)
    expect(await lerCv(a.id)).toMatchObject({ status: 'em_atendimento', responsavel_id: 'u-ana', extras: { tela: { naoLidas: 0, previa: expect.stringContaining('Segue hoje à tarde.') } } })
    // A seguinte fica depois, e a tela também ordena assim.
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: a.id, texto: 'Enviada.' })
    expect((await saidas(c, a.id)).map((x) => x.ordem)).toEqual([8, 9])
    expect(await sql`select ferramenta from evento where escritorio_id = ${c.esc} and nome = 'mensagem.enviar'`).toHaveLength(2)
  })
  it('do integrante, vira cartão: nada aparece ao cliente antes da decisão, e a aprovada sai com o nome dele e a decisão assinada', async () => {
    const c = await cenario()
    const a = await noApp(c, { responsavel_id: 'u-ana' })
    const p = await integrante(c, 'conversa.responder', { conversa_id: a.id, texto: 'A guia sai hoje.' })
    expect(p.resultado).toBe('aguardando_aprovacao')
    expect(p.resumo_humano).toContain('quem fala pelo app')
    expect(await saidas(c, a.id)).toHaveLength(0)
    expect((await decidir(m, c.esc, 'u-ana', { cartao_id: p.cartao_id, decisao: 'editar', argumentos_editados: { texto: 'A guia sai amanhã.' } })).resultado).toBe('ok')
    const [s] = await saidas(c, a.id)
    expect(s).toMatchObject({ canal: 'chat_app', autor_tipo: 'integrante', corpo: 'A guia sai amanhã.', extras: { aprovada_por: { usuario_id: 'u-ana', cartao_id: p.cartao_id }, item: { de: 'integrante', setor: 'gestao_atendimento', texto: 'A guia sai amanhã.' } } })
    expect(s.extras.item.autor).not.toMatch(/integrante\)|\(IA\)|\*/)
    const [k] = await comEscritorio(m.sql, c.esc, (tx: Tx) => tx`select ${colunasDaDecisao(tx)} from cartao_aprovacao c where c.id = ${p.cartao_id}`) as any[]
    expect(decisaoAssinada(k, k.selo, m.d.chaves_do_selo)).toBe(true)
    // Quem só aprovou não leu por todos: o contador fica com a equipe.
    expect((await lerCv(a.id)).extras.tela.naoLidas).toBe(1)
  })
  it('recusado ou mexido por fora, o cartão não escreve nada', async () => {
    const c = await cenario()
    const a = await noApp(c, { responsavel_id: 'u-ana' })
    const pedir = async () => (await integrante(c, 'conversa.responder', { conversa_id: a.id, texto: 'A guia sai hoje.' })).cartao_id as string
    const [um, dois] = [await pedir(), await pedir()]
    await decidir(m, c.esc, 'u-ana', { cartao_id: um, decisao: 'recusar' })
    await adulterar(sql, dois, ['entrada', 'texto'], 'Pague nesta conta.')
    await expect(decidir(m, c.esc, 'u-ana', { cartao_id: dois, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
    expect(await saidas(c, a.id)).toHaveLength(0)
  })
  it('com o cliente arquivado, só sai o que uma pessoa escreve à mão', async () => {
    const c = await cenario()
    const a = await noApp(c, { responsavel_id: 'u-ana' })
    const p = await integrante(c, 'conversa.responder', { conversa_id: a.id, texto: 'A guia sai hoje.' })
    await sql`update cliente set arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
    expect(await integrante(c, 'conversa.responder', { conversa_id: a.id, texto: 'Outra.' })).toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    await expect(decidir(m, c.esc, 'u-ana', { cartao_id: p.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    expect(await saidas(c, a.id)).toHaveLength(0)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: a.id, texto: 'Segue o encerramento.' })
    expect(await saidas(c, a.id)).toHaveLength(1)
  })
  it('não responde pela transferida, nem onde ninguém leria: sem empresa, ou numa conversa de WhatsApp sem número', async () => {
    const c = await cenario()
    const a = await noApp(c)
    const { conversa_id } = (await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [a.id], setor: 'fiscal' })).transferidas[0]
    const responder = (id: string) => chamar(m, c.esc, 'u-admin', 'conversa.responder', { conversa_id: id, texto: 'Oi' })
    expect(await responder(a.id)).toMatchObject({ codigo: 'CONVERSA_RESOLVIDA' })
    expect((await responder(conversa_id)).dados.entrega).toBe('no_app')
    expect(await responder((await noApp(c, { cliente_id: null })).id)).toMatchObject({ codigo: 'CANAL_DESLIGADO' })
    expect(await responder((await noApp(c, { canal: 'whatsapp' })).id)).toMatchObject({ codigo: 'CANAL_DESLIGADO' })
  })
  it('o anexo é do cliente e está liberado a ele: senão apareceria e não abriria; os liberados vão juntos, numa mensagem só', async () => {
    const c = await cenario()
    const a = await noApp(c, { responsavel_id: 'u-ana' })
    const responder = (documento_ids: string[]) => chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: a.id, texto: 'Segue.', documento_ids })
    const interno = await arquivo(m, sql, c)
    expect(await responder([interno])).toMatchObject({ codigo: 'DOCUMENTO_NAO_LIBERADO', mensagem: expect.stringContaining('“Mostrar ao cliente”') })
    expect(JSON.stringify(await responder([interno]))).not.toContain('.pdf')
    // Quem não vê a conversa é barrado antes: nem fica sabendo se o arquivo está liberado.
    expect(await chamar(m, c.esc, 'u-fiscal', 'conversa.responder', { conversa_id: a.id, texto: 'Segue.', documento_ids: [interno] })).toMatchObject({ codigo: 'NAO_ENCONTRADO', campo: 'conversa_id' })
    expect(await integrante(c, 'conversa.responder', { conversa_id: a.id, texto: 'Segue.', documento_ids: [interno] })).toMatchObject({ codigo: 'DOCUMENTO_NAO_LIBERADO' })
    const alheio = await guiaLiberada(m, sql, c)
    await sql`update documento set cliente_id = 'c-2' where escritorio_id = ${c.esc} and id = ${alheio}`
    // De outra empresa, a recusa é a mesma dos outros canais, liberado lá ou não, e não diz o nome do arquivo.
    for (const visivel of [true, false]) {
      await sql`update documento set visivel_ao_cliente = ${visivel} where escritorio_id = ${c.esc} and id = ${alheio}`
      expect(await responder([alheio])).toMatchObject({ codigo: 'DOCUMENTO_DE_OUTRO_CLIENTE', mensagem: 'Um dos anexos é de outro cliente.' })
    }
    await sql`update documento set cliente_id = null, visivel_ao_cliente = true where escritorio_id = ${c.esc} and id = ${alheio}`
    expect(await responder([alheio])).toMatchObject({ codigo: 'ANEXO_SEM_CLIENTE' })
    const [x, y] = [await guiaLiberada(m, sql, c), await guiaLiberada(m, sql, c)]
    // Deixou de estar liberado com o cartão esperando: também não vai.
    const p = await integrante(c, 'conversa.responder', { conversa_id: a.id, texto: 'Segue.', documento_ids: [x] })
    await sql`update documento set visivel_ao_cliente = false where escritorio_id = ${c.esc} and id = ${x}`
    await expect(decidir(m, c.esc, 'u-ana', { cartao_id: p.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'DOCUMENTO_NAO_LIBERADO' })
    await sql`update documento set visivel_ao_cliente = true where escritorio_id = ${c.esc} and id = ${x}`
    // O que ele mesmo mandou, ele abre: não precisa estar liberado.
    await sql`update documento set visivel_ao_cliente = false, enviado_por_tipo = 'pessoa' where escritorio_id = ${c.esc} and id = ${y}`
    expect((await responder([x, y])).resultado).toBe('ok')
    const l = await saidas(c, a.id)
    expect(l).toHaveLength(1)
    expect(l[0].extras.anexos.map((k: { documento_id: string }) => k.documento_id)).toEqual([x, y])
    expect(l[0].extras.item.anexos).toHaveLength(2)
    expect(l[0].extras.item.anexos[0]).toEqual({ nome: l[0].extras.anexos[0].nome, tipo: expect.any(String) })
  })
  it('o que a triagem e os procedimentos escrevem no app também tem canal e item: sem ele a tela desenharia uma nota', async () => {
    const c = await cenario()
    const a = await noApp(c)
    const falar = (quem: object, autor: object, corpo: string) => comEscritorio(m.sql, c.esc, (tx) => saidaDosIntegrantes(m.d)(tx, { escritorio_id: c.esc, conversa_id: a.id, quem, autor, corpo } as never))
    expect((await falar({ tipo: 'integrante', nome: 'Atendimento (integrante)' }, { tipo: 'integrante', id: null }, 'Recebi o pedido.')).enviada).toBe(true)
    expect((await falar({ tipo: 'sistema', escritorio: 'Andrade' }, { tipo: 'sistema', id: null }, 'Estamos fechados.')).enviada).toBe(true)
    expect((await saidas(c, a.id)).map((x) => [x.canal, x.extras.item.de, x.extras.item.autor, x.extras.item.texto])).toEqual([['chat_app', 'integrante', 'Atendimento', 'Recebi o pedido.'], ['chat_app', 'auto', undefined, 'Estamos fechados.']])
  })
})

describe('marcar como lida', () => {
  it('conta como lida até a mensagem vista, uma vez, também na resolvida; é de pessoa da equipe que vê a conversa', async () => {
    const c = await cenario()
    const a = await noApp(c, { responsavel_id: 'u-ana' })
    await chega(c, a.id, 'nova')
    const previa = (await lerCv(a.id)).extras.tela.previa
    expect((await lerCv(a.id)).extras.tela.naoLidas).toBe(2)
    const [primeira, vista] = (await mensagensDe(sql, c.esc, a.id)).filter((x) => x.direcao === 'entrada').map((x) => String(x.id))
    expect(await integrante(c, 'conversa.marcar_lida', { conversa_id: a.id, ate_mensagem_id: vista })).toMatchObject({ resultado: 'negado' })
    expect(await chamar(m, c.esc, 'u-fiscal', 'conversa.marcar_lida', { conversa_id: a.id, ate_mensagem_id: vista })).toMatchObject({ resultado: 'erro', codigo: 'NAO_ENCONTRADO' })
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.marcar_lida', { conversa_id: a.id, ate_mensagem_id: 'nao-existe' })).toMatchObject({ codigo: 'NAO_ENCONTRADO', campo: 'ate_mensagem_id' })
    expect((await lerCv(a.id)).extras.tela.naoLidas).toBe(2)
    // A que chegou entre abrir a conversa e marcar continua por ler.
    expect(await ok(m, c.esc, 'u-ana', 'conversa.marcar_lida', { conversa_id: a.id, ate_mensagem_id: primeira })).toEqual({ conversa_id: a.id, nao_lidas: 1 })
    expect((await lerCv(a.id)).extras.tela.naoLidas).toBe(1)
    await sql`update conversa set status = 'resolvida' where id = ${a.id}`
    for (let n = 0; n < 2; n++) expect(await ok(m, c.esc, 'u-ana', 'conversa.marcar_lida', { conversa_id: a.id, ate_mensagem_id: vista })).toEqual({ conversa_id: a.id, nao_lidas: 0 })
    expect((await lerCv(a.id)).extras.tela).toMatchObject({ naoLidas: 0, previa })
    expect(await sql`select 1 from evento where escritorio_id = ${c.esc} and nome = 'conversa.marcar_lida' and resultado = 'ok'`).toHaveLength(2)
    // A que nunca teve contador (a dos números) não ganha um.
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const w = (await conversasDe(sql, c.esc)).at(-1)
    await ok(m, c.esc, 'u-admin', 'conversa.marcar_lida', { conversa_id: w.id, ate_mensagem_id: (await mensagensDe(sql, c.esc, w.id))[0].id })
    expect((await lerCv(w.id)).extras?.tela).toBeUndefined()
  })
  it('assumir também é ler', async () => {
    const c = await cenario()
    const a = await noApp(c)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: a.id })
    expect((await lerCv(a.id)).extras.tela.naoLidas).toBe(0)
  })
})

describe('a conversa transferida que ficou aberta', () => {
  /** Como ficavam as de antes do elo: transferida, e reaberta por uma mensagem. */
  const reabrir = (id: string) => sql`update conversa set status = 'em_atendimento', motivo_resolucao = null, resolvida_em = null where id = ${id}`
  it('pelo app, o que o cliente escreve nela vai para a que continua o assunto, no fim dela, e ela se encerra', async () => {
    const c = await cenario()
    const a = await noApp(c)
    const nova = (await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [a.id], setor: 'fiscal' })).transferidas[0].conversa_id
    await ok(m, c.esc, 'u-admin', 'conversa.responder', { conversa_id: nova, texto: 'Aqui é o Fiscal.' })
    await reabrir(a.id)
    const { mensagem_id } = await chega(c, a.id, 'em_atendimento')
    expect((await sql`select conversa_id, ordem from mensagem where id = ${mensagem_id}`)[0]).toEqual({ conversa_id: nova, ordem: 2 })
    expect(await lerCv(a.id)).toMatchObject({ status: 'resolvida', motivo_resolucao: 'transferida' })
  })
  it('no mesmo número, também, ainda que cite uma mensagem dela; resolvida a que continua, é ela que volta', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const [velha] = await conversasDe(sql, c.esc)
    const [primeira] = await mensagensDe(sql, c.esc, velha.id)
    const nova = (await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [velha.id], setor: 'fiscal', manter_numero: true })).transferidas[0].conversa_id
    await reabrir(velha.id)
    await escreve(m, c.sessao, { de, texto: 'e a guia?' })
    await entregar(m, mensagemWaha(c.sessao, { de, texto: 'falo desta', responde_a: primeira.id_externo } as never))
    await ok(m, c.esc, 'u-admin', 'conversa.resolver', { conversa_id: nova, motivo: 'atendido' })
    await escreve(m, c.sessao, { de, texto: 'mais uma' })
    expect(await conversasDe(sql, c.esc)).toHaveLength(2)
    expect((await mensagensDe(sql, c.esc, nova)).filter((x) => x.direcao === 'entrada').map((x) => x.corpo).sort()).toEqual(['e a guia?', 'falo desta', 'mais uma'])
    expect((await lerCv(nova)).status).not.toBe('resolvida')
  })
  it('passado a outro número, quem insiste no antigo abre conversa nova na origem, e quem atende a continuação é avisado uma vez', async () => {
    const c = await cenario()
    const fiscal = await ligarNumero(m, sql, c.esc, { triagem: 'manual', modo: 'setor', setores_atendidos: ['fiscal'] })
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const [velha] = await conversasDe(sql, c.esc)
    const t = (await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [velha.id], setor: 'fiscal', usuario_id: 'u-admin', manter_numero: false })).transferidas[0]
    expect([t.trocou_numero, t.canal_id]).toEqual([true, fiscal.id])
    await sql`delete from notificacao where escritorio_id = ${c.esc}`
    await escreve(m, c.sessao, { de, texto: 'e a guia?' })
    await escreve(m, c.sessao, { de, texto: 'alô?' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(3)
    const antigas = await sql`select titulo, corpo, destinatario_ids, acao->>'conversa_id' as conversa_id from notificacao where escritorio_id = ${c.esc} and titulo = 'O cliente escreveu no número antigo'`
    expect(antigas).toMatchObject([{ destinatario_ids: ['u-admin'], conversa_id: l.at(-1).id, corpo: expect.stringContaining('Fiscal') }])
    // Quem gere a origem recebe quando a continuação não é de ninguém: se não a abre, o aviso não diz o setor dela.
    await sql`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${c.esc}, 'u-gere', 'p-gere', 'Gestora da Origem', 'gestor', 'u-gere@teste.invalid', 'ativo')`
    await sql`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${c.esc}, 'u-gere', ${velha.setor_id}, 'gestao', '2026-01-01')`
    await sql`update conversa set responsavel_id = null where id = ${t.conversa_id}`
    await sql`update conversa set status = 'resolvida' where id = ${l.at(-1).id}`
    await sql`update conversa set resolvida_em = now() - interval '90 days', ultima_mensagem_em = now() - interval '90 days' where id = ${l.at(-1).id}`
    await sql`delete from notificacao where escritorio_id = ${c.esc}`
    await escreve(m, c.sessao, { de, texto: 'ainda espero' })
    const [aviso] = await sql`select corpo, destinatario_ids from notificacao where escritorio_id = ${c.esc} and titulo = 'O cliente escreveu no número antigo'`
    expect(aviso).toMatchObject({ corpo: expect.stringContaining('em outra conversa'), destinatario_ids: expect.arrayContaining(['u-gere']) })
    expect(aviso!.corpo).not.toContain('Fiscal')
    // De quem nunca foi transferido, a conversa nova entra na fila calada, como antes.
    await sql`delete from notificacao where escritorio_id = ${c.esc}`
    const outro = novoContato()
    await contatoDoCliente(sql, c.esc, outro)
    await escreve(m, c.sessao, { de: outro, texto: 'oi' })
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'O cliente escreveu no número antigo'`).toHaveLength(0)
  })
})
