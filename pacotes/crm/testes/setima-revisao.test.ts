import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { textoTemNumeroOuData } from '@heild/integrantes'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { lerExecucao, pessoa } from '../../integrantes/testes/ambiente.ts'
import { BASE_PADRAO, perguntaDeProcesso } from '../../integrantes/src/setores/atendimento.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, esperar, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** A quarta leitura do delta: o que o cartão aprova é o que sai, lido de novo. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar({ workers: true, saida_parada: true }) })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario() {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual' })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, texto = 'oi', clientes = ['c-1']) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, clientes)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  const entrada = (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.direcao === 'entrada')
  return { de, cv, entrada, ...k }
}
const textos = (chat: string) => m.sim.waha.filter((x) => x.chat === chat).map((x) => x.texto)
const erros = async (c: C) => (await entregasDe(sql, c.esc)).map((x) => x.erro_codigo).filter(Boolean)
const configurar = (c: C, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const modelo = async (c: C, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Temos uma novidade sua.'], ...o })).modelo_id)
const enviar = async (c: C, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', e)) as any
const tarefa = async (c: C, o: Record<string, unknown> = {}) => String((await sql`insert into tarefa ${sql({ escritorio_id: c.esc, cliente_id: 'c-1', setor_id: 'fiscal', atividade_id: 'DP-006', titulo: 'Garantir que o S-2200 foi transmitido até a véspera', origem: 'core', quem_conclui: 'pessoa', status: 'concluida', status_desde: new Date(), concluida_em: new Date(), concluida_por_tipo: 'usuario', prioridade: 'normal', competencia: '2026-11', ...o } as never)} returning id`)[0]!.id)

const terminal = (e: { estado: string }) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado)
async function rodar(c: C, usuario: string, proc: string, documento_id: string) {
  const { execucao_id } = await m.motor.iniciar(await pessoa(sql, c.esc, usuario), proc, { cliente_id: 'c-1', documento_id })
  return esperar(() => lerExecucao(sql, c.esc, execucao_id), terminal)
}
const decidirDoMotor = async (c: C, usuario: string, cartao_id: string, o: object = { decisao: 'aprovar' }) => m.motor.decidirCartao(await pessoa(sql, c.esc, usuario), { cartao_id, ...o } as never)
const fim = (c: C, id: string) => esperar(() => lerExecucao(sql, c.esc, id), (e) => ['concluida', 'falhou', 'cancelada', 'parcial'].includes(e.estado))
const saidas = async (c: C, conversa_id: string) => (await mensagensDe(sql, c.esc, conversa_id)).filter((x) => x.direcao === 'saida')

describe('1. a guia aprovada no cartão é lida de novo', () => {
  /** Sem código de receita: o tributo e a competência são os que a pessoa aprova. */
  const DAS = { texto_extraido: 'DAS do Simples Nacional. Período de apuração: 10/2026.', valor_centavos: 123456, apuracao: { DAS: { '2026-10': 123456 }, ISS: { '2026-09': 123456 } } }
  async function guiaNoCartao(metadados: Record<string, unknown> = DAS) {
    const c = await cenario()
    const v = await conversa(c, 'minha guia', ['c-1', 'c-2'])
    await sql`update conversa set cliente_id = 'c-1', cliente_inferido = false where id = ${v.cv.id}`
    const guia = await guiaLiberada(m, sql, c, metadados)
    await sql`update documento set mensagem_id = ${v.entrada.id} where id = ${guia}`
    const ex = await rodar(c, 'u-fiscal', 'FIS-GUIA-CONFERIR', guia)
    expect(ex.estado).toBe('aguardando_cartao')
    return { c, ...v, guia, ex }
  }
  type G = Awaited<ReturnType<typeof guiaNoCartao>>
  const refeita = { valor_centavos: 999900, apuracao: { DAS: { '2026-10': 999900 } } }
  const MUDANCAS: [string, (g: G) => Promise<unknown>][] = [
    ['a apuração refeita', (g) => sql`update documento set metadados = metadados || ${sql.json(refeita)} where id = ${g.guia}`],
    ['só a apuração, sem a guia', (g) => sql`update documento set metadados = metadados || ${sql.json({ apuracao: refeita.apuracao })} where id = ${g.guia}`],
    ['a guia arquivada', (g) => sql`update documento set arquivado_em = now() where id = ${g.guia}`],
    ['a guia substituída', async (g) => { const nova = await arquivo(m, sql, g.c); await sql`update documento set versao_de = ${g.guia} where id = ${nova}` }],
    ['a guia escondida do cliente', (g) => sql`update documento set visivel_ao_cliente = false where id = ${g.guia}`],
    ['a guia passada a outro cliente', (g) => sql`update documento set cliente_id = 'c-2' where id = ${g.guia}`],
  ]
  it.each(MUDANCAS)('%s com o cartão esperando: não se aprova', async (_n, mudar) => {
    const g = await guiaNoCartao()
    await mudar(g)
    await expect(decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)).rejects.toThrow('confira a guia de novo')
    expect(await saidas(g.c, g.cv.id)).toHaveLength(0)
  })
  it.each(MUDANCAS)('%s com a mensagem já na fila: não sai', async (_n, mudar) => {
    const g = await guiaNoCartao()
    await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
    await fim(g.c, g.ex.id)
    expect(await saidas(g.c, g.cv.id)).toHaveLength(1)
    await mudar(g)
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de)).toEqual([])
    expect(await erros(g.c)).toEqual(['DADO_MUDOU'])
  })
  it('nada mudou: sai o que o cartão mostrou, também na guia que o cliente mandou e ainda não vê', async () => {
    const g = await guiaNoCartao()
    await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
    await fim(g.c, g.ex.id)
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de)).toEqual([expect.stringMatching(/guia de DAS da competência 10\/2026 está pronta: R\$\s1\.234,56/)])
  })
  it('o tributo e a competência dizem qual guia é: quem aprova não os troca', async () => {
    const g = await guiaNoCartao()
    const [k] = await sql`select argumentos from cartao_aprovacao where id = ${g.ex.cartao_id}`
    for (const [campo, valor] of [['tributo', 'ISS'], ['competencia', '2026-09']]) await expect(decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!, { decisao: 'editar', argumentos_editados: { ...k!.argumentos, [campo!]: valor } })).rejects.toMatchObject({ codigo: 'CAMPO_NAO_EDITAVEL', campo: `argumentos_editados.${campo}` })
    expect((await sql`select status from cartao_aprovacao where id = ${g.ex.cartao_id}`)[0]!.status).toBe('pendente')
    expect(textos(g.de)).toEqual([])
  })
})

describe('C. o cliente recebe o texto que a pessoa aprovou', () => {
  async function faqNoCartao() {
    const c = await cenario()
    await comEscritorio(sql, c.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${tx.json(exemplosAprovados(BASE_PADRAO) as never)}, 1)`)
    const v = await conversa(c, 'Como pego a segunda via do boleto?')
    const doc = await arquivo(m, sql, c)
    await sql`update documento set tipo = 'mensagem', mensagem_id = ${v.entrada.id}, metadados = ${sql.json({ texto_extraido: 'Como pego a segunda via do boleto?' })} where id = ${doc}`
    const ex = await rodar(c, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    const [k] = await sql`select argumentos from cartao_aprovacao where id = ${ex.cartao_id}`
    return { c, ...v, doc, ex, args: k!.argumentos as { faq_id: string; texto: string } & Record<string, unknown> }
  }
  it('o texto corrigido no cartão é o que sai, e o que fica registrado', async () => {
    const f = await faqNoCartao()
    const resposta = 'Fica no app, na parte de boletos. Qualquer coisa, me chame.'
    await decidirDoMotor(f.c, 'u-ana', f.ex.cartao_id!, { decisao: 'editar', argumentos_editados: { ...f.args, texto: resposta } })
    await fim(f.c, f.ex.id)
    await drenar(m, f.c.esc, f.c.id)
    expect(textos(f.de)).toEqual([expect.stringContaining(resposta)])
    expect(textos(f.de)[0]).not.toContain(f.args.texto)
    expect((await sql`select metadados from documento where id = ${f.doc}`)[0]!.metadados.resposta_faq.texto).toBe(resposta)
  })
  it('em branco, não se aprova', async () => {
    const f = await faqNoCartao()
    await expect(decidirDoMotor(f.c, 'u-ana', f.ex.cartao_id!, { decisao: 'editar', argumentos_editados: { ...f.args, texto: '  ' } })).rejects.toThrow()
    expect(await saidas(f.c, f.cv.id)).toHaveLength(0)
  })
})

describe('2. o título da tarefa nunca sai sozinho', () => {
  it.each(['core', 'obrigacao', 'trilha'])('origem %s: com {servico}, vai a cartão; sem ele, sai', async (origem) => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const com = await modelo(c, { categoria: 'tarefa_concluida', textos: ['{servico}: {situacao}.'] })
    const sem = await modelo(c, { categoria: 'tarefa_concluida', textos: ['O serviço que você pediu: {situacao}.'] })
    await configurar(c, { tarefa_concluida: 'automatico' })
    const registro_id = await tarefa(c, { origem, origem_ref: 'das' })
    const r = await enviar(c, { conversa_id: cv.id, modelo_id: com, registro_id })
    expect(r.resultado).toBe('aguardando_aprovacao')
    // A pessoa ainda pode mandá-lo.
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: r.cartao_id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: sem, registro_id })).resultado).toBe('ok')
  })
  it('o título escolhido ao criar a tarefa, com a origem declarada, também não', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const mod = await modelo(c, { categoria: 'tarefa_concluida', textos: ['{servico}: {situacao}.'] })
    await configurar(c, { tarefa_concluida: 'automatico' })
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c, { origem: 'obrigacao', titulo: 'Refazer DAS que erramos' }) })).resultado).toBe('aguardando_aprovacao')
  })
})

describe('5. o cartão congela o modelo da Meta', () => {
  it.each([['o nome', { nome_externo: 'cobranca_b' }], ['o idioma', { idioma: 'en_US' }]])('%s trocado com o cartão esperando: não se aprova', async (_n, troca) => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const base = { nome: 'Aviso', textos: ['Temos uma novidade sua.'], nome_externo: 'aviso_a', categoria: 'guia_emitida' }
    const mod = await modelo(c, base)
    const pedir = async () => String((await enviar(c, { conversa_id: cv.id, modelo_id: mod })).cartao_id)
    const cartao_id = await pedir()
    await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { modelo_id: mod, setor: 'gestao_atendimento', ...base, ...troca })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'MODELO_MUDOU' })
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
    // O cartão pedido depois mostra o modelo novo, e passa.
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: await pedir(), decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
  })
  it('o texto aprovado na Meta é um só, e passa pela trava de número e data', async () => {
    const c = await cenario()
    const salvar = (textos: string[]) => chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Aviso', textos, nome_externo: 'aviso_a', categoria: 'guia_emitida' })
    await configurar(c, { guia_emitida: 'automatico' })
    expect(await salvar(['Temos uma novidade sua.', 'Há uma novidade sua.'])).toMatchObject({ codigo: 'MODELO_DA_META' })
    expect(await salvar(['A sua guia vence dia 20.'])).toMatchObject({ codigo: 'MODELO_COM_NUMERO' })
    expect(await salvar(['Temos uma novidade sua.'])).toMatchObject({ resultado: 'ok' })
  })
})

describe('3 e 4. religar e tirar o contato do cliente anterior', () => {
  it('religar devolve o que está na fila das outras conversas da pessoa com o anterior, e tirar o contato aceita o cliente', async () => {
    const c = await cenario()
    const { cv, identidade_id, pessoa_id } = await conversa(c)
    const outra = await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id, canal_id: c.id })
    const daqui = await ok(m, c.esc, 'u-admin', 'conversa.responder', { conversa_id: outra.conversa_id, texto: 'O seu documento está pronto.' })
    expect((await conversasDe(sql, c.esc)).find((x) => x.id === outra.conversa_id).cliente_id).toBe('c-1')
    const r = await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-2' })
    expect(r).toMatchObject({ segue_contato_do_anterior: 'c-1', fila_do_anterior: [{ mensagem_id: daqui.mensagem_id, conversa_id: outra.conversa_id, sair_em: expect.any(String) }] })
    // Ninguém a cancelou por conta própria.
    expect((await entregasDe(sql, c.esc)).map((x) => x.estado)).toEqual(['na_fila'])
    expect(await ok(m, c.esc, 'u-admin', 'conversa.tirar_contato', { conversa_id: cv.id, cliente_id: 'c-1' })).toMatchObject({ pessoa_id, cliente_id: 'c-1', conversas_a_confirmar: [outra.conversa_id] })
    const vinculos = await sql`select cliente_id from contato_cliente where pessoa_id = ${pessoa_id} and arquivado_em is null`
    expect(vinculos.map((x) => x.cliente_id)).toEqual(['c-2'])
    expect(await chamar(m, c.esc, 'u-admin', 'conversa.tirar_contato', { conversa_id: cv.id, cliente_id: 'c-1' })).toMatchObject({ codigo: 'NAO_E_CONTATO' })
    // Religada ao mesmo cliente, não há anterior.
    expect(await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-2' })).toMatchObject({ fila_do_anterior: [] })
  })
})

describe('6 e 7. as travas de texto', () => {
  it('hora, véspera, atraso e multa no texto fixo', () => {
    for (const t of ['Vence em uma hora.', 'Vence na véspera de Natal.', 'A guia já está vencida.', 'Você tem multa.', 'O pagamento está em atraso.', 'Fica para depois do feriado.']) expect(textoTemNumeroOuData(t), t).toBe(true)
    for (const t of ['Bom dia! A guia {documento} está no app.', 'O documento {documento} ainda está pendente.', 'A guia vence em {vencimento}.', 'Temos uma novidade sua.']) expect(textoTemNumeroOuData(t), t).toBe(false)
  })
  const TODAS = { pergunta: 'Como mando as notas?', palavras: [...BASE_PADRAO.flatMap((f) => [f.pergunta, ...f.palavras]), 'alvará', 'rescisão', 'boleto'] }
  it('a pergunta com dois assuntos sem "e" vai a uma pessoa; a de um só, não', () => {
    for (const t of ['Como mando as notas, a certidao negativa', 'como mando as notas & boleto', 'como mando as notas &amp; boleto', 'como mando as notas bem como o alvará', 'como mando as notas, alvará', 'como mando as notas além do alvará', 'Como pego a segunda via do boleto e por favor o alvará?', 'Como pego a segunda via do boleto e desde já a rescisão do João?']) expect(perguntaDeProcesso(t, TODAS), t).toBe(false)
    for (const t of ['Bom dia, como mando as notas?', 'Oi, tudo bem? Como mando as notas?', 'Como mando as notas, pelo app?', 'Como pego a segunda via do boleto?', 'Como mando as notas, por favor?']) expect(perguntaDeProcesso(t, TODAS), t).toBe(true)
  })
})
