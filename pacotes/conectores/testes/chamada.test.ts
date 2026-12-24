import { z } from 'zod'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { comEscritorio, desistirDaExecucaoParada, ErroEnvioEmDuvida, ErroForaDaVez, ErroRegra, NAO_SAIU, PortaEventos, type ContextoExec } from '@heild/processos'
import { consulta, definirConector, envio, FILAS_CONECTORES, type Envio, type ErroConector, type PedidoChamada } from '../src/index.ts'
import { cartao, comA1, comPago, fonte, montar, mundo, orgao, pago, pessoa, respostaJson, semear, type Ambiente, type Mundo, type Semente } from './ambiente.ts'

let m: Mundo
let a: Ambiente
let s: Semente
let admin: ContextoExec
let conexao: string

beforeAll(async () => {
  m = await mundo()
  a = await montar(m)
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  s = await semear(a.sql)
  admin = await pessoa(a.sql, s.esc, 'u-admin', 'tela')
  a.relogio.adiantado = 0
  conexao = (await comPago(a, s, admin)).id
  m.limpar()
  m.estado.responder = (p) => respostaJson({ nome: p.caminho })
})

/** O que o motor faz antes de chamar o conector: reserva o efeito para a execução. */
async function reservar(chave: string) {
  const execucao_id = `ex-${chave}-${s.esc}`
  await a.sql`insert into execucao (escritorio_id, id, procedimento_id, versao, setor, entrada, hash_entrada, estado, ator_tipo, origem, prioridade, pagador_tipo, orcamento_centavos, orcamento_tokens, chave_idempotencia)
    values (${s.esc}, ${execucao_id}, 'x', 1, 'contabil', '{}', 'x', 'executando', 'pessoa', 'tela', 1, 'bolsa_setor', 0, 0, ${execucao_id})`
  await a.sql`insert into efeito_externo (escritorio_id, chave, execucao_id, ferramenta, argumentos_hash, estado) values (${s.esc}, ${chave}, ${execucao_id}, 'teste', 'x', 'reservado')`
  return execucao_id
}
const codigo = (p: Promise<unknown>) => p.then(() => 'passou', (e) => (e as ErroConector).codigo)
const consultar = (doc: string, o: Partial<PedidoChamada> = {}) => a.c.chamar<{ nome: string }>({ escritorio_id: s.esc, conector: 'pago', capacidade: 'consultar', entrada: { doc }, ...o }, admin)
const gasto = async () => Number((await a.sql`select coalesce(sum(centavos), 0) as n from conexao_consumo where escritorio_id = ${s.esc}`)[0]!.n)

describe('consulta: cache, custo e ritmo', () => {
  it('repetir dentro da janela custa zero; depois dela, ou forçando com motivo, consulta de novo', async () => {
    expect(await consultar('1')).toMatchObject({ dados: { nome: '/c/1' }, cache: false, custo_centavos: 100 })
    expect(await consultar('1')).toMatchObject({ dados: { nome: '/c/1' }, cache: true, custo_centavos: 0 })
    expect(await consultar('1', { forcar: { motivo: 'cliente contestou' } })).toMatchObject({ cache: false, custo_centavos: 100 })
    a.relogio.passar(86_401)
    expect((await consultar('1')).cache).toBe(false)
    expect(m.pedidos()).toHaveLength(3)
    expect(await gasto()).toBe(300)
  })

  it('avisa em 80% uma vez, para em 100%, e uma pessoa passa com motivo', async () => {
    for (let i = 1; i <= 10; i++) await consultar(String(i))
    expect(await codigo(consultar('11'))).toBe('TETO_CUSTO')
    expect(await codigo(consultar('12'))).toBe('TETO_CUSTO')
    expect(m.pedidos()).toHaveLength(10)
    expect(await consultar('11', { acima_do_teto: { usuario_id: 'u-admin', motivo: 'urgente' } })).toMatchObject({ custo_centavos: 100 })
    const avisos = await a.sql`select titulo from notificacao where escritorio_id = ${s.esc} and id like 'teto:%' order by titulo`
    expect(avisos.map((x) => x.titulo)).toEqual(['Fornecedor Pago: 80% do teto do mês', 'Fornecedor Pago: teto do mês atingido'])
    expect(await a.sql`select 1 from evento where escritorio_id = ${s.esc} and nome = 'conector.custo.teto'`).toHaveLength(2)
    // Mês novo, conta nova.
    a.relogio.passar(32 * 86_400)
    expect((await consultar('13')).custo_centavos).toBe(100)
  })

  it('chamadas ao mesmo tempo não furam o teto', async () => {
    await a.c.mudarTeto(admin, { conector: 'pago', teto_centavos: 300 })
    m.estado.responder = () => respostaJson({ nome: 'x' }, { atraso_ms: 50 })
    const r = await Promise.all(Array.from({ length: 12 }, (_, i) => codigo(consultar(`p${i}`))))
    expect(r.filter((x) => x === 'passou')).toHaveLength(3)
    expect(m.pedidos()).toHaveLength(3)
    expect(await gasto()).toBe(300)
  })

  it('o teto do escritório soma todos os conectores', async () => {
    await a.c.mudarTeto(admin, { teto_centavos: 150 })
    await consultar('1')
    expect(await codigo(consultar('2'))).toBe('TETO_CUSTO')
  })

  it('devolve a reserva quando o fornecedor não respondeu, e não devolve quando respondeu torto', async () => {
    m.estado.responder = () => ({ status: 503 })
    expect(await codigo(consultar('1'))).toBe('INDISPONIVEL')
    expect(await gasto()).toBe(0)
    m.estado.responder = () => respostaJson({ outro: 1 })
    expect(await codigo(consultar('1'))).toBe('ESQUEMA_EXTERNO')
    expect(await gasto()).toBe(100)
    m.estado.responder = () => ({ atraso_ms: 4_000 })
    expect(await codigo(consultar('2'))).toBe('INDISPONIVEL')
    expect(await gasto()).toBe(100)
  })

  it('ritmo: a terceira na mesma janela espera, com a hora certa', async () => {
    const r = () => a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'ritmada', entrada: {} })
    // A janela de um minuto começa na primeira: a hora certa cai entre o antes e o depois dela.
    const antes = a.relogio.agora().getTime()
    await r()
    const depois = a.relogio.agora().getTime()
    a.relogio.passar(20)
    await r()
    const e = (await r().catch((x) => x)) as ErroConector
    expect(e).toMatchObject({ codigo: 'LIMITE_EXTERNO', codigo_externo: 'RITMO' })
    const quando = e.tentar_de_novo_em!.getTime()
    expect(quando).toBeGreaterThanOrEqual(antes + 60_000)
    expect(quando).toBeLessThanOrEqual(depois + 60_000)
    a.relogio.passar(41)
    await r()
    expect(m.pedidos()).toHaveLength(3)
  })

  it('entrada errada, conector ou capacidade que não existe, conexão pausada: código fixo, sem chamar', async () => {
    expect(await codigo(consultar(''))).toBe('ENTRADA_INVALIDA')
    expect(await codigo(a.c.chamar({ escritorio_id: s.esc, conector: 'x', capacidade: 'y', entrada: {} }))).toBe('CONECTOR_DESCONHECIDO')
    expect(await codigo(a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'toString', entrada: {} }))).toBe('CONECTOR_DESCONHECIDO')
    expect(await codigo(a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'recebidas', entrada: {} }))).toBe('ENTRADA_INVALIDA')
    await a.c.mudarSituacao(admin, { conector: 'pago', acao: 'pausar' })
    expect(await codigo(consultar('1'))).toBe('CONEXAO_INATIVA')
    expect(m.pedidos()).toHaveLength(0)
  })

  it('o conector não alcança endereço fora da lista dele', async () => {
    for (const url of ['https://evil.teste/', 'http://orgao.gov.teste/', 'https://orgao.gov.teste:444/', 'https://u:s@orgao.gov.teste/', 'https://169.254.169.254/', 'nada'])
      expect(await codigo(a.c.chamar({ escritorio_id: s.esc, conector: 'orgao', capacidade: 'espiar', entrada: { url } }))).toBe('ENTRADA_INVALIDA')
    expect(m.pedidos()).toHaveLength(0)
  })
})

/** Fornecedor com memória: guarda o que chegou, como um de verdade. */
function caixa() {
  const recebidos = new Map<string, number>()
  let cair: 'antes' | 'depois' | null = null
  m.estado.responder = (p) => {
    const id = p.caminho.split('/').pop()!
    if (p.metodo === 'GET') return recebidos.has(id) ? respostaJson({ recibo: `r-${id}`, protocolo: `p-${id}` }) : { status: 404 }
    if (cair === 'antes') return { status: 422 }
    recebidos.set(id, (recebidos.get(id) ?? 0) + 1)
    if (cair === 'depois') return { derrubar: true }
    return respostaJson({ recibo: `r-${id}`, protocolo: `p-${id}` }, { atraso_ms: 30 })
  }
  return { recebidos, cair: (x: typeof cair) => void (cair = x) }
}
const enviar = (id: string, capacidade = 'enviar', o: Partial<PedidoChamada> = {}) => a.c.chamar<{ recibo: string }>({ escritorio_id: s.esc, conector: 'pago', capacidade, entrada: { id }, ...o }, admin)
const linha = async (chave: string) => (await a.sql`select * from conexao_execucao where escritorio_id = ${s.esc} and chave = ${chave}`)[0]!

describe('envio: a mesma chave nunca sai duas vezes', () => {
  it('repetido devolve a resposta que já veio, também ao mesmo tempo', async () => {
    const f = caixa()
    expect(await enviar('m1')).toMatchObject({ dados: { recibo: 'r-m1' }, repetido: false })
    expect(await enviar('m1')).toMatchObject({ dados: { recibo: 'r-m1' }, repetido: true })
    const r = await Promise.all(Array.from({ length: 5 }, () => enviar('m2').then(() => 'ok', (e: ErroConector) => e.codigo_externo)))
    expect(r.filter((x) => x === 'ok').length).toBeGreaterThanOrEqual(1)
    expect(r.every((x) => x === 'ok' || x === 'EM_ANDAMENTO')).toBe(true)
    expect([...f.recebidos.values()]).toEqual([1, 1])
  })

  it('caiu depois de sair: pergunta antes de repetir e não duplica', async () => {
    const f = caixa()
    f.cair('depois')
    expect(await codigo(enviar('m1'))).toBe('INDISPONIVEL')
    expect(await linha('m1')).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    f.cair(null)
    expect(await enviar('m1')).toMatchObject({ dados: { recibo: 'r-m1' }, repetido: true })
    expect(f.recebidos.get('m1')).toBe(1)
  })

  it('sem como perguntar, fica em dúvida e só uma pessoa libera', async () => {
    const f = caixa()
    f.cair('depois')
    expect(await codigo(enviar('m1', 'enviar_cego'))).toBe('INDISPONIVEL')
    f.cair(null)
    expect(await codigo(enviar('m1', 'enviar_cego'))).toBe('EM_DUVIDA')
    expect(f.recebidos.get('m1')).toBe(1)
    const [p] = await a.c.parados(admin)
    expect(p).toMatchObject({ tipo: 'envio', codigo: 'EM_DUVIDA' })
    await expect(a.c.reprocessar(admin, { id: p!.id })).rejects.toMatchObject({ codigo: 'EM_DUVIDA' })
    await a.c.reprocessar(admin, { id: p!.id, confirmo_que_nao_saiu: true })
    expect(await a.c.pedido({ escritorio_id: s.esc, execucao_id: p!.id.split(':')[1]! })).toBe('ok')
  })

  it('recusado pelo fornecedor não fica em dúvida e pode ser corrigido e reenviado', async () => {
    const f = caixa()
    f.cair('antes')
    expect(await codigo(enviar('m1'))).toBe('RECUSADO')
    expect(await linha('m1')).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    f.cair(null)
    expect((await enviar('m1')).repetido).toBe(false)
  })

  it('a dúvida não some no reenvio que falhou nem vira "parou": só a resposta do órgão resolve', async () => {
    const f = caixa()
    f.cair('depois')
    expect(await codigo(enviar('m1'))).toBe('INDISPONIVEL')
    const bom = m.estado.responder
    // A consulta está fora do ar e o prazo das tentativas acaba: continua em dúvida, à vista.
    m.estado.responder = () => ({ status: 503 })
    const id = (await linha('m1')).id as string
    await a.c.reprocessar(admin, { id: `envio:${id}`, confirmo_que_nao_saiu: true })
    for (let i = 0; i < 8 && (await linha('m1')).situacao === 'na_fila'; i++) {
      await a.c.pedido({ escritorio_id: s.esc, execucao_id: id })
      expect(await linha('m1')).toMatchObject({ pode_ter_saido: true })
      a.relogio.passar(13 * 3600)
    }
    expect(await linha('m1')).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    expect((await a.c.parados(admin))[0]).toMatchObject({ codigo: 'EM_DUVIDA' })
    // A pessoa diz que não saiu, mas saiu: a pergunta vem antes de repetir, e nada sai duas vezes.
    m.estado.responder = bom
    f.cair(null)
    await a.c.reprocessar(admin, { id: `envio:${id}`, confirmo_que_nao_saiu: true })
    expect(await a.c.pedido({ escritorio_id: s.esc, execucao_id: id })).toBe('ok')
    expect(f.recebidos.get('m1')).toBe(1)
  })

  it('pedido na fila que não é o que diz ser para antes do certificado: tipo trocado, entrada ou chave de outro', async () => {
    const f = caixa()
    const por = async (tipo: string, chave: string | null, entrada: object) => (await a.sql`
      insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, situacao, chave, entrada, versao_adaptador, proxima_em)
      values (${s.esc}, ${conexao}, 'pago', 'enviar', ${tipo}, 'na_fila', ${chave}, ${a.sql.json(entrada as never)}, '1', now() - interval '1 minute') returning id`)[0]!.id as string
    for (const [tipo, chave, entrada] of [['consulta', null, { id: 'm1' }], ['envio', 'm2', { id: 'm1' }], ['envio', 'm3', { id: 'm3', outro: 1 }]] as const) {
      const id = await por(tipo, chave, entrada)
      expect(await a.c.pedido({ escritorio_id: s.esc, execucao_id: id }), `${tipo} ${chave}`).toBe('falhou')
      expect((await a.sql`select erro_codigo from conexao_execucao where id = ${id}`)[0]).toEqual({ erro_codigo: 'ENTRADA_INVALIDA' })
    }
    expect(m.pedidos()).toHaveLength(0)
    expect(f.recebidos.size).toBe(0)
  })

  it('o processo morreu no meio: vencido o prazo, a varredura confere e fecha', async () => {
    const f = caixa()
    f.recebidos.set('m1', 1)
    await enviar('m0')
    await a.sql`update conexao_execucao set chave = 'm1', entrada = '{"id":"m1"}', situacao = 'em_andamento', pode_ter_saido = true, resposta = null, em_execucao_ate = now() + interval '1 minute' where escritorio_id = ${s.esc} and chave = 'm0'`
    const { id } = await linha('m1')
    expect(await codigo(enviar('m1'))).toBe('INDISPONIVEL')
    expect(await a.c.pedido({ escritorio_id: s.esc, execucao_id: id })).toBe('fora_da_vez')
    a.relogio.passar(120)
    expect((await a.c.agendar()).pedidos).toBeGreaterThanOrEqual(1)
    expect(await a.c.pedido({ escritorio_id: s.esc, execucao_id: id })).toBe('ok')
    expect(f.recebidos.get('m1')).toBe(1)
  })

  it('o "não chegou" de antes do reenvio não serve depois dele, nem se o processo morrer com o reenvio na rua', async () => {
    const f = caixa()
    const perguntas = () => m.pedidos().filter((p) => p.metodo === 'GET').length
    const porta = () => a.c.paraOMotor('pago').consultar!('enviar', 'm1', { escritorio_id: s.esc })
    f.cair('depois')
    expect(await codigo(enviar('m1'))).toBe('INDISPONIVEL')
    f.recebidos.delete('m1')
    f.cair(null)
    expect([await porta(), await porta(), perguntas()]).toEqual([null, null, 1])
    // O reenvio aproveita a resposta. Com ele na rua, a linha é copiada: é como fica se o processo morrer ali.
    const responder = m.estado.responder
    let naRua: Promise<Record<string, unknown>> | null = null
    m.estado.responder = (p) => {
      if (p.metodo !== 'GET') naRua = linha('m1')
      const r = responder(p)
      return p.metodo === 'GET' ? r : { ...r, segurar: naRua! }
    }
    await enviar('m1')
    expect(perguntas()).toBe(1)
    const l = (await naRua!) as { id: string; situacao: string; pode_ter_saido: boolean; em_execucao_ate: Date; ultima_resposta: unknown }
    expect(l).toMatchObject({ situacao: 'em_andamento', pode_ter_saido: true, ultima_resposta: null })
    await a.sql`update conexao_execucao set situacao = l.situacao, pode_ter_saido = l.pode_ter_saido, em_execucao_ate = l.em_execucao_ate, ultima_resposta = null, resposta = null, terminado_em = null from (select ${l.situacao}::text as situacao, ${l.pode_ter_saido}::boolean as pode_ter_saido, ${l.em_execucao_ate}::timestamptz as em_execucao_ate) l where id = ${l.id}`
    a.relogio.passar(120)
    expect(await porta()).toMatchObject({ recibo: 'r-m1' })
    expect([perguntas(), f.recebidos.get('m1')]).toEqual([2, 1])
  })

  it('sem declarar que repetir é seguro, o "não aparece" não vira envio: só pergunta, por qualquer caminho, até uma pessoa dizer que não saiu', async () => {
    const f = caixa()
    const cap = a.c.d.conectores.get('pago')!.capacidades.enviar as Envio
    expect(a.c.paraOMotor('pago').repetir_e_seguro).toEqual(['enviar'])
    onTestFinished(() => void (cap.repetir_e_seguro = true))
    delete cap.repetir_e_seguro
    expect(a.c.paraOMotor('pago').repetir_e_seguro).toEqual([])
    const mandar = () => codigo(enviar('sd-1'))
    const posts = () => m.pedidos().filter((p) => p.metodo === 'POST').length
    f.cair('depois')
    expect([await mandar(), posts()]).toEqual(['INDISPONIVEL', 1])
    // Chegou, e o órgão ainda não mostra.
    f.recebidos.delete('sd-1')
    f.cair(null)
    a.relogio.passar(3600)
    expect([await mandar(), posts(), (await linha('sd-1')).situacao]).toEqual(['EM_DUVIDA', 1, 'em_duvida'])
    const { id } = await linha('sd-1')
    await a.sql`update conexao_execucao set situacao = 'na_fila', proxima_em = now() - interval '1 minute' where id = ${id}`
    a.relogio.passar(3600)
    expect([await a.c.pedido({ escritorio_id: s.esc, execucao_id: id }), posts()]).toEqual(['em_duvida', 1])
    await a.c.reprocessar(admin, { id: `envio:${id}`, confirmo_que_nao_saiu: true })
    expect([await a.c.pedido({ escritorio_id: s.esc, execucao_id: id }), posts()]).toEqual(['ok', 2])
  })

  it('irreversível só com o cartão certo: aprovado, deste escritório, desta ferramenta e com estes dados', async () => {
    const f = caixa()
    const ferramenta = 'teste.transmitir'
    const argumentos = { id: 't1' }
    const outro = await semear(a.sql)
    const ruins = [
      null,
      await cartao(a.sql, s.esc, { ferramenta, argumentos, status: 'pendente' }),
      await cartao(a.sql, outro.esc, { ferramenta, argumentos }),
      await cartao(a.sql, s.esc, { ferramenta: 'x', argumentos }),
      await cartao(a.sql, s.esc, { ferramenta, argumentos: { id: 't2' } }),
      await cartao(a.sql, s.esc, { ferramenta, argumentos: {} }),
    ]
    for (const cartao_id of ruins) expect(await codigo(enviar('t1', 'transmitir', { cartao_id }))).toBe('DA_CIENCIA')
    expect(f.recebidos.size).toBe(0)
    expect((await enviar('t1', 'transmitir', { cartao_id: await cartao(a.sql, s.esc, { ferramenta, argumentos }) })).repetido).toBe(false)
  })

  it('na forma do motor: erro definitivo não repete, passageiro repete, repetido não duplica', async () => {
    const f = caixa()
    const c = a.c.paraOMotor('pago')
    const o = async (chave: string) => ({ chave, escritorio_id: s.esc, execucao_id: await reservar(chave) })
    const m1 = await o('m1')
    expect(await c.executar('enviar', { id: 'm1' }, m1)).toMatchObject({ recibo: 'r-m1', repetido: false })
    expect(await c.executar('enviar', { id: 'm1' }, m1)).toMatchObject({ repetido: true })
    await expect(c.executar('transmitir', { id: 't' }, await o('t'))).rejects.toBeInstanceOf(ErroRegra)
    f.cair('depois')
    await expect(c.executar('enviar', { id: 'm3' }, await o('m3'))).rejects.toMatchObject({ name: 'ErroConector', codigo: 'INDISPONIVEL' })
  })

  it('na forma do motor, só sai o que ainda está reservado para esta execução, com a chave deste envio', async () => {
    const f = caixa()
    const c = a.c.paraOMotor('pago')
    const enviarComo = (id: string, chave: string, execucao_id: string) => c.executar('enviar', { id }, { chave, escritorio_id: s.esc, execucao_id }).then(() => 'saiu', (e: { codigo: string }) => e.codigo)
    const dona = await reservar('r1')
    // Reservado para outra, com a chave de outro envio, ou sem reserva nenhuma.
    expect(await enviarComo('r1', 'r1', 'outra')).toBe('ENTRADA_INVALIDA')
    expect(await enviarComo('r2', 'r1', dona)).toBe('ENTRADA_INVALIDA')
    expect(await enviarComo('r3', 'r3', dona)).toBe('ENTRADA_INVALIDA')
    // Alguém desistiu: o worker que voltou não manda.
    await a.sql`update efeito_externo set estado = 'falhou' where escritorio_id = ${s.esc} and chave = 'r1'`
    expect(await enviarComo('r1', 'r1', dona)).toBe('ENTRADA_INVALIDA')
    expect(f.recebidos.size).toBe(0)
    expect(await a.sql`select 1 from conexao_execucao where escritorio_id = ${s.esc} and tipo = 'envio' and pode_ter_saido`).toHaveLength(0)
  })

  it('desistir e enviar ao mesmo tempo: quem prende a reserva primeiro ganha, e o outro vê', async () => {
    const f = caixa()
    const c = a.c.paraOMotor('pago')
    const execucao_id = await reservar('d1')
    let soltar!: () => void
    const segurar = new Promise<void>((r) => (soltar = r))
    let presa!: () => void
    const pronta = new Promise<void>((r) => (presa = r))
    const desistencia = comEscritorio(a.sql, s.esc, async (tx) => {
      await tx`select 1 from efeito_externo where chave = 'd1' and estado = 'reservado' for update`
      presa()
      await segurar
      await tx`update efeito_externo set estado = 'falhou' where chave = 'd1'`
    })
    await pronta
    let acabou = false
    const worker = c.executar('enviar', { id: 'd1' }, { chave: 'd1', escritorio_id: s.esc, execucao_id }).then(() => 'saiu', (e: { codigo: string }) => e.codigo).finally(() => (acabou = true))
    await new Promise((r) => setTimeout(r, 300))
    expect(acabou).toBe(false)
    soltar()
    await desistencia
    expect(await worker).toBe('ENTRADA_INVALIDA')
    expect(f.recebidos.size).toBe(0)
  })

  /** Um ato aprovado cuja execução parou com o envio na fila morta, sem ter saído. */
  async function paradoNaFilaMorta(id: string) {
    const f = caixa()
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'teste.transmitir', argumentos: { id }, execucao: 'falhou' })
    const execucao_id = (await a.sql`select execucao_id from cartao_aprovacao where id = ${cartao_id}`)[0]!.execucao_id as string
    await a.sql`insert into efeito_externo (escritorio_id, chave, execucao_id, ferramenta, argumentos_hash, estado, cartao_id) values (${s.esc}, ${id}, ${execucao_id}, 'teste.transmitir', 'x', 'reservado', ${cartao_id})`
    const [l] = await a.sql`insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, situacao, chave, entrada, versao_adaptador, cartao_id, pode_ter_saido)
      values (${s.esc}, ${conexao}, 'pago', 'transmitir', 'envio', 'morta', ${id}, ${a.sql.json({ id })}, '1', ${cartao_id}, false) returning id`
    const desistir = (antes?: () => Promise<void>) => comEscritorio(a.sql, s.esc, async (tx) => {
      const r = await desistirDaExecucaoParada(tx, new PortaEventos(a.boss), admin, { execucao_id, motivo: 'pediu errado' })
      await antes?.()
      return r
    }).then(() => 'desistiu', (e: { codigo?: string }) => e.codigo ?? String(e))
    const pedido = { escritorio_id: s.esc, execucao_id: l!.id as string }
    return { f, desistir, pedido, reprocessar: () => codigo(a.c.reprocessar(admin, { id: `envio:${pedido.execucao_id}` })) }
  }

  it('desistir e mandar repetir da fila morta, a desistência primeiro: o reprocessar espera, não acha e nada sai', async () => {
    const x = await paradoNaFilaMorta('q1')
    let soltar!: () => void
    const segurar = new Promise<void>((r) => (soltar = r))
    let feita!: () => void
    const pronta = new Promise<void>((r) => (feita = r))
    const desistencia = x.desistir(() => (feita(), segurar))
    await pronta
    let acabou = false
    const repetir = x.reprocessar().finally(() => (acabou = true))
    await new Promise((r) => setTimeout(r, 300))
    expect(acabou).toBe(false)
    soltar()
    expect(await desistencia).toBe('desistiu')
    expect(await repetir).toBe('NAO_ENCONTRADO')
    expect(await a.c.pedido(x.pedido)).toBe('fora_da_vez')
    expect(x.f.recebidos.size).toBe(0)
  })

  it('desistir e mandar repetir da fila morta, o reprocessar primeiro: na fila, saindo ou já saído, a desistência é recusada', async () => {
    const x = await paradoNaFilaMorta('q2')
    expect(await x.reprocessar()).toBe('passou')
    expect(await x.desistir()).toBe('PODE_TER_SAIDO')
    // O worker da fila com a linha presa, antes de gravar a marca: quem desiste espera por ela.
    const saindo = a.c.pedido(x.pedido)
    const desistencia = x.desistir()
    expect(await saindo).toBe('ok')
    expect(await desistencia).toBe('PODE_TER_SAIDO')
    expect(await x.desistir()).toBe('PODE_TER_SAIDO')
    expect(x.f.recebidos.get('q2')).toBe(1)
    expect((await a.sql`select estado from efeito_externo where escritorio_id = ${s.esc}`)[0]).toEqual({ estado: 'reservado' })
  })

  it('a consulta do motor só pergunta: diz que nada saiu só quando sabe, nulo quando o órgão não mostra, e erro quando não sabe', async () => {
    const c = a.c.paraOMotor('pago')
    const perguntar = (metodo: string, chave: string) => c.consultar!(metodo, chave, { escritorio_id: s.esc })
    const f = caixa()
    const o = { chave: 'm9', escritorio_id: s.esc, execucao_id: await reservar('m9') }
    // Nada saiu: não há o que perguntar, tenha ou não como.
    expect([await perguntar('enviar', 'm9'), await perguntar('enviar_cego', 'm9'), await perguntar('consultar', 'm9')]).toEqual([NAO_SAIU, NAO_SAIU, NAO_SAIU])
    f.cair('depois')
    await expect(c.executar('enviar', { id: 'm9' }, o)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    f.cair(null)
    f.recebidos.clear()
    // Perguntou, e lá não aparece: nada sai, e a dúvida continua.
    expect(await perguntar('enviar', 'm9')).toBeNull()
    expect(f.recebidos.size).toBe(0)
    expect(await linha('m9')).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    f.cair('depois')
    await expect(c.executar('enviar', { id: 'm9' }, o)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    f.cair(null)
    expect(await perguntar('enviar', 'm9')).toMatchObject({ repetido: true })
    // Quem não identifica o envio não diz de quem ele é.
    expect(await c.executar('enviar', { id: 'm9' }, o)).not.toHaveProperty('envio')
    expect(f.recebidos.get('m9')).toBe(1)
    // Sem ter como perguntar, o que pode ter saído é dúvida, e não "não chegou".
    f.cair('depois')
    await expect(c.executar('enviar_cego', { id: 'm10' }, { ...o, chave: 'm10', execucao_id: await reservar('m10') })).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    f.cair(null)
    const cego = await perguntar('enviar_cego', 'm10').then(() => null, (e: unknown) => e)
    // Para o motor, isto não é recusa do órgão: a chave continua presa.
    expect(cego).toBeInstanceOf(ErroEnvioEmDuvida)
    expect(cego).toMatchObject({ codigo: 'EM_DUVIDA' })
  })

  it('a porta do motor recusa: nada sai, o erro não conta contra o órgão e não vira dúvida', async () => {
    const f = caixa()
    const c = a.c.paraOMotor('pago')
    const saude = async () => (await a.sql`select situacao, falhas_seguidas from conexao where id = ${conexao}`)[0]
    const antes = await saude()
    for (const [id, recusa] of [['p1', new ErroRegra('CARTAO_DESATUALIZADO', 'Mudou.')], ['p2', new ErroForaDaVez()]] as const) {
      const o = { chave: id, escritorio_id: s.esc, execucao_id: await reservar(id), ao_sair: () => Promise.reject(recusa) }
      const erro = await c.executar('enviar', { id }, o).then(() => null, (e: unknown) => e)
      expect(erro).toBeInstanceOf(ErroRegra)
      expect(erro).not.toBeInstanceOf(ErroEnvioEmDuvida)
      expect(await linha(id)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    }
    expect(f.recebidos.size).toBe(0)
    expect(await saude()).toEqual(antes)
  })

  it('o que sai pela fila (`rotina.reprocessar`) passa pela mesma conferência do motor: antes de tomar a vez e logo antes de mandar', async () => {
    const vistos: boolean[] = []
    let recusar: boolean | null = null
    a.ato.conferir = async (_tx, c) => {
      vistos.push(c.revalidar)
      if (c.revalidar === recusar) throw new ErroRegra('CARTAO_DESATUALIZADO', 'Há competência aberta no exercício.')
    }
    try {
      for (const quando of [false, true, null]) {
        const x = await paradoNaFilaMorta(`z-${String(quando)}`)
        expect(await x.reprocessar()).toBe('passou')
        recusar = quando
        vistos.length = 0
        await a.c.pedido(x.pedido)
        recusar = null
        expect(x.f.recebidos.size, String(quando)).toBe(quando === null ? 1 : 0)
        expect(vistos, String(quando)).toEqual(quando === false ? [false] : [false, true])
        if (quando !== null) expect((await linha(`z-${String(quando)}`)).pode_ter_saido, String(quando)).toBe(false)
      }
    } finally {
      delete a.ato.conferir
    }
  })

  it('avisa o motor quando o envio começa a sair: antes de mandar, e nunca quando acha o anterior', async () => {
    const c = a.c.paraOMotor('pago')
    const f = caixa()
    const vistos: (number | undefined)[] = []
    const o = { chave: 'm8', escritorio_id: s.esc, execucao_id: await reservar('m8'), ao_sair: async () => void vistos.push(f.recebidos.get('m8')) }
    f.cair('depois')
    await expect(c.executar('enviar', { id: 'm8' }, o)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(vistos).toEqual([undefined])
    f.cair(null)
    // Em dúvida, ele pergunta e acha; já concluído, devolve o que tem. Nos dois, nada sai.
    for (let i = 0; i < 2; i++) expect(await c.executar('enviar', { id: 'm8' }, o)).toMatchObject({ repetido: true })
    expect(vistos).toHaveLength(1)
  })
})

describe('pedido na fila, feito por um processamento', () => {
  it('espera crescente, confere antes de repetir e não duplica', async () => {
    await comA1(a, s, admin)
    const { alvoDe } = await import('./ambiente.ts')
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => respostaJson({ docs: [{ n: 7, corpo: 'pede' }], ultimo: 7, ha_mais: false })
    await a.c.capturar(k)
    await a.c.processar(k)
    const l = await linha('7')
    expect(l).toMatchObject({ situacao: 'na_fila', capacidade: 'ciencia', cliente_id: s.cliente })
    const j = { escritorio_id: s.esc, execucao_id: l.id }
    const f = caixa()
    f.cair('depois')
    expect(await a.c.pedido(j)).toBe('na_fila')
    expect(await a.c.pedido(j)).toBe('fora_da_vez')
    f.cair(null)
    a.relogio.passar(61)
    expect(await a.c.pedido(j)).toBe('ok')
    expect(f.recebidos.get('7')).toBe(1)
  })

  it('o outro lado diz que não existe: acaba ali, sem repetir e sem fila morta', async () => {
    await comA1(a, s, admin)
    const { alvoDe } = await import('./ambiente.ts')
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => respostaJson({ docs: [{ n: 8, corpo: 'pede' }], ultimo: 8, ha_mais: false })
    await a.c.capturar(k)
    await a.c.processar(k)
    const j = { escritorio_id: s.esc, execucao_id: (await linha('8')).id }
    m.estado.responder = () => ({ status: 404 })
    expect(await a.c.pedido(j)).toBe('falhou')
    a.relogio.passar(90_000)
    expect(await a.c.pedido(j)).toBe('fora_da_vez')
    expect(await linha('8')).toMatchObject({ erro_codigo: 'NAO_ENCONTRADO', pode_ter_saido: false })
    expect(await a.c.parados(admin)).toEqual([])
  })
})

describe('webhook', () => {
  it('entra na mesma fila, uma vez por id, só com assinatura certa e chave certa', async () => {
    const { assinar } = await import('./ambiente.ts')
    const [x] = await a.sql`select webhook_chave from conexao where id = ${conexao}`
    const corpo = JSON.stringify([{ id: 'w1' }, { id: 'w2' }])
    const pedir = (chave: string, assinatura: string, texto = corpo) => a.c.webhook('pago', chave, { cabecalhos: { 'x-assinatura': assinatura }, corpo: Buffer.from(texto), recebido_em: new Date() })
    expect(await pedir(x!.webhook_chave, assinar(corpo))).toEqual({ status: 200, novos: 2 })
    expect(await pedir(x!.webhook_chave, assinar(corpo))).toEqual({ status: 200, novos: 0 })
    expect(await pedir(x!.webhook_chave, assinar('outro'))).toEqual({ status: 401, novos: 0 })
    expect(await pedir(x!.webhook_chave, '')).toEqual({ status: 401, novos: 0 })
    expect(await pedir('chave-que-nao-existe-123', assinar(corpo))).toEqual({ status: 404, novos: 0 })
    expect(await a.c.webhook('orgao', x!.webhook_chave, { cabecalhos: {}, corpo: new Uint8Array(), recebido_em: new Date() })).toEqual({ status: 404, novos: 0 })
    expect(await a.c.processar({ escritorio_id: s.esc, conexao_id: conexao, capacidade: 'recebidas', alvo: '' })).toMatchObject({ novos: 2 })
  })

  it('aviso copiado não serve depois de 5 minutos, nem com a assinatura certa', async () => {
    const { assinar } = await import('./ambiente.ts')
    const [x] = await a.sql`select webhook_chave from conexao where id = ${conexao}`
    const pedir = (em: number) => {
      const corpo = JSON.stringify([{ id: `w-${em}`, em }])
      return a.c.webhook('pago', x!.webhook_chave, { cabecalhos: { 'x-assinatura': assinar(corpo) }, corpo: Buffer.from(corpo), recebido_em: new Date() })
    }
    expect((await pedir(Date.now() - 4 * 60_000)).status).toBe(200)
    expect((await pedir(Date.now() - 6 * 60_000)).status).toBe(401)
    expect((await pedir(Date.now() + 6 * 60_000)).status).toBe(401)
  })
})

describe('entre escritórios', () => {
  it('cache, custo, envio e credencial de um não servem ao outro', async () => {
    const outro = await semear(a.sql)
    const admin2 = await pessoa(a.sql, outro.esc, 'u-admin', 'tela')
    await consultar('1')
    expect(await codigo(consultar('1', { escritorio_id: outro.esc }))).toBe('CONEXAO_INATIVA')
    expect(await codigo(consultar('1', { escritorio_id: outro.esc, conexao_id: conexao }))).toBe('CONEXAO_INATIVA')
    await comPago(a, outro, admin2)
    expect(await consultar('1', { escritorio_id: outro.esc })).toMatchObject({ cache: false })
    expect(m.pedidos().map((p) => p.cabecalhos.authorization)).toEqual([`Bearer tok-${s.esc}`, `Bearer tok-${outro.esc}`])
    const f = caixa()
    await enviar('m1')
    expect((await enviar('m1', 'enviar', { escritorio_id: outro.esc })).repetido).toBe(false)
    expect(f.recebidos.get('m1')).toBe(2)
  })
})

describe('resposta de negócio', () => {
  it('não existe e ainda não publicado: a fonte respondeu, então conta como sucesso, custa e não derruba a conexão', async () => {
    for (const [status, cod] of [[404, 'NAO_ENCONTRADO'], [425, 'DADO_NAO_PUBLICADO']] as const) {
      m.estado.responder = () => ({ status })
      for (let i = 0; i < 4; i++) expect(await codigo(consultar(`x${i}`))).toBe(cod)
    }
    expect(m.pedidos()).toHaveLength(8)
    expect(await gasto()).toBe(800)
    expect((await a.sql`select falhas_seguidas, situacao, ultima_falha_codigo from conexao where id = ${conexao}`)[0]).toEqual({ falhas_seguidas: 0, situacao: 'ativa', ultima_falha_codigo: null })
    expect((await a.sql`select distinct situacao, erro_codigo from conexao_execucao where escritorio_id = ${s.esc} order by 2`).map((l) => ({ ...l }))).toEqual([{ situacao: 'ok', erro_codigo: 'DADO_NAO_PUBLICADO' }, { situacao: 'ok', erro_codigo: 'NAO_ENCONTRADO' }])
    // No motor, é erro definitivo: o passo decide, ninguém repete.
    await expect(a.c.paraOMotor('pago').executar('consultar', { doc: 'y' }, { escritorio_id: s.esc, chave: 'k' } as never)).rejects.toMatchObject({ codigo: 'DADO_NAO_PUBLICADO' })
  })
})

describe('fonte pública (conector global)', () => {
  let outro: Semente
  let codigoDaSerie: string
  const pedir = (capacidade = 'serie', o: Partial<PedidoChamada> = {}) => a.c.chamar<{ valor: string }>({ escritorio_id: s.esc, conector: 'fonte', capacidade, entrada: { codigo: codigoDaSerie }, ...o }, admin)
  const registro = (esc: string) => a.sql`select conexao_id, cliente_id, situacao, do_cache, custo_centavos::float as custo, pedido_por from conexao_execucao where escritorio_id = ${esc} and conector_id = 'fonte' order by criado_em, do_cache`
  beforeEach(async () => {
    outro = await semear(a.sql)
    // O que se guarda é de todos: cada teste usa a sua chave.
    codigoDaSerie = `s-${s.esc}`
    await a.sql`delete from conector_ritmo_global`
    m.estado.responder = (p) => respostaJson(p.caminho.startsWith('/c/') ? { nome: p.caminho } : { valor: '10,5' })
  })

  it('sem conexão nem credencial: um escritório pergunta, o outro aproveita, e cada um registra só o que pediu', async () => {
    const r1 = await pedir('serie', { cliente_id: s.cliente })
    expect(r1).toMatchObject({ dados: { valor: '10,5' }, cache: false, vencido: null })
    const r2 = await pedir('serie', { escritorio_id: outro.esc })
    expect(r2).toMatchObject({ dados: { valor: '10,5' }, cache: true, vencido: null, custo_centavos: 0 })
    expect(m.pedidos()).toHaveLength(1)
    expect(m.pedidos()[0]!.cabecalhos.authorization).toBeUndefined()
    // O id da execução de um não aparece para o outro, nem fica na guarda comum.
    expect(r2.execucao_id).not.toBe(r1.execucao_id)
    const guardado = JSON.stringify(await a.sql`select * from conector_cache_global where conector_id = 'fonte'`)
    for (const x of [r1.execucao_id, s.esc, outro.esc]) expect(guardado.replaceAll(codigoDaSerie, '')).not.toContain(x)
    expect(await registro(s.esc)).toEqual([expect.objectContaining({ conexao_id: null, cliente_id: s.cliente, situacao: 'ok', do_cache: false })])
    expect(await registro(outro.esc)).toEqual([expect.objectContaining({ conexao_id: null, do_cache: true })])
    expect(await a.sql`select 1 from conexao where conector_id = 'fonte'`).toHaveLength(0)
    expect(await codigo(pedir('serie', { cliente_id: 'c-que-nao-existe', forcar: { motivo: 'conferir' } }))).toBe('ENTRADA_INVALIDA')
  })

  it('dois escritórios ao mesmo tempo: uma chamada só, e o custo é de quem foi à fonte', async () => {
    m.estado.responder = () => respostaJson({ valor: '1' }, { atraso_ms: 300 })
    const r = await Promise.all([pedir('paga'), pedir('paga', { escritorio_id: outro.esc })])
    expect(r.map((x) => x.dados.valor)).toEqual(['1', '1'])
    expect(m.pedidos()).toHaveLength(1)
    expect(r.map((x) => x.custo_centavos).sort()).toEqual([0, 100])
    expect(Number((await a.sql`select sum(centavos) as n from conexao_consumo where escritorio_id in (${s.esc}, ${outro.esc})`)[0]!.n)).toBe(100)
  })

  it('o teto é por escritório, e o gasto aparece em Conectores', async () => {
    for (const n of ['a', 'b']) await pedir('paga', { entrada: { codigo: `${codigoDaSerie}-${n}` } })
    expect(await codigo(pedir('paga', { entrada: { codigo: `${codigoDaSerie}-c` } }))).toBe('TETO_CUSTO')
    expect((await pedir('paga', { escritorio_id: outro.esc, entrada: { codigo: `${codigoDaSerie}-c` } })).custo_centavos).toBe(100)
    const v = await a.c.ver(admin, { conector: 'fonte' })
    expect(v).toMatchObject({ gasto_do_escritorio_centavos: 200, conectores: [{ id: 'fonte', escopo: 'global', custo_no_mes_centavos: 200, conexoes: [] }] })
  })

  it('o ritmo da fonte soma todos os escritórios', async () => {
    await pedir('ritmada', { entrada: { codigo: `${codigoDaSerie}-1` } })
    await pedir('ritmada', { escritorio_id: outro.esc, entrada: { codigo: `${codigoDaSerie}-2` } })
    expect(await codigo(pedir('ritmada'))).toBe('LIMITE_EXTERNO')
    a.relogio.passar(61)
    expect((await pedir('ritmada')).cache).toBe(false)
  })

  it('não há o que habilitar, testar ou pausar', async () => {
    for (const f of [() => a.c.habilitar(admin, { conector: 'fonte', aceita_termo: true }), () => a.c.testar(admin, { conector: 'fonte' }), () => a.c.mudarSituacao(admin, { conector: 'fonte', acao: 'pausar' }), () => a.c.mudarTeto(admin, { conector: 'fonte', teto_centavos: 1 })]) expect(await codigo(f())).toBe('FONTE_PUBLICA')
  })

  it('fonte fora do ar: a resposta vencida só sai marcada, para quem aceita e na consulta que deixa', async () => {
    const boa = await pedir()
    await pedir('do_dia')
    a.relogio.passar(3601)
    m.estado.responder = () => ({ status: 503 })
    // Padrão (cálculo, captura, motor): erro, nunca o número velho.
    expect(await codigo(pedir())).toBe('INDISPONIVEL')
    const r = await pedir('serie', { aceita_vencido: true, escritorio_id: outro.esc })
    expect(r).toMatchObject({ dados: { valor: '10,5' }, cache: true, vencido: { motivo: 'INDISPONIVEL' } })
    expect(r.obtido_em).toEqual(boa.obtido_em)
    expect(r.vencido!.desde.getTime()).toBe(boa.obtido_em.getTime() + 3_600_000)
    // A consulta que não declara `dado_vencido` nunca serve, nem a quem aceita.
    expect(await codigo(pedir('do_dia', { aceita_vencido: true }))).toBe('INDISPONIVEL')
    // Quem forçou quer o de agora.
    expect(await codigo(pedir('serie', { aceita_vencido: true, forcar: { motivo: 'conferir' } }))).toBe('INDISPONIVEL')
    // "Não existe" é resposta, não queda.
    m.estado.responder = () => ({ status: 404 })
    expect(await codigo(pedir('serie', { aceita_vencido: true }))).toBe('NAO_ENCONTRADO')
    // Dentro do prazo a faxina não leva; passado o prazo, acabou.
    m.estado.responder = () => ({ status: 503 })
    await a.c.ronda()
    expect((await pedir('serie', { aceita_vencido: true })).vencido).not.toBeNull()
    a.relogio.passar(86_400)
    expect(await codigo(pedir('serie', { aceita_vencido: true }))).toBe('INDISPONIVEL')
  })

  it('ritmo esgotado também serve a vencida a quem aceita, com o motivo certo', async () => {
    await pedir('ritmada')
    a.relogio.passar(3601)
    for (const n of [1, 2]) await pedir('ritmada', { entrada: { codigo: `${codigoDaSerie}-${n}` } })
    expect(await pedir('ritmada', { aceita_vencido: true })).toMatchObject({ cache: true, vencido: { motivo: 'LIMITE_EXTERNO' } })
    expect(m.pedidos()).toHaveLength(3)
  })

  it('no conector de escritório, a vencida continua só dele', async () => {
    const x = await montar(m, { conectores: [{ ...pago, capacidades: { ...pago.capacidades, consultar: { ...pago.capacidades.consultar!, dado_vencido: { ate_segundos: 86_400 } } as never } }] })
    try {
      const [um, dois] = [await semear(a.sql), await semear(a.sql)]
      for (const e of [um, dois]) await comPago(x, e, await pessoa(a.sql, e.esc, 'u-admin', 'tela'))
      const chamar = (esc: string) => x.c.chamar({ escritorio_id: esc, conector: 'pago', capacidade: 'consultar', entrada: { doc: 'v' }, aceita_vencido: true })
      await chamar(um.esc)
      x.relogio.passar(86_401)
      m.estado.responder = () => ({ status: 503 })
      expect(await chamar(um.esc)).toMatchObject({ dados: { nome: '/c/v' }, custo_centavos: 0, vencido: { motivo: 'INDISPONIVEL' } })
      expect(await codigo(chamar(dois.esc))).toBe('INDISPONIVEL')
    } finally {
      await x.parar()
    }
  })
})

describe('contrato', () => {
  it('recusa na definição o que quebraria uma regra', () => {
    const base = { ...pago, id: 'novo', webhook: undefined, capacidades: {} }
    const c = pago.capacidades.consultar!
    expect(() => definirConector({ ...base, hosts: ['*.exemplo.com'] })).toThrow(/host/)
    expect(() => definirConector({ ...base, capacidades: { outra: c } })).toThrow(/nome/)
    expect(() => definirConector({ ...base, capacidades: { consultar: { ...c, custo: undefined } as never } })).toThrow(/custo/)
    expect(() => definirConector({ ...base, capacidades: { x: { ...orgao.capacidades.documentos!, nome: 'x', credencial: null, da_ciencia: true } as never } })).toThrow(/ciência/)
    expect(() => definirConector({ ...base, capacidades: { x: envio({ nome: 'x', nivel: 'A', descricao: '', servico: 'captura', credencial: null, entrada: z.object({}), saida: z.unknown(), chave: () => 'k', executar: () => Promise.resolve(1) }) } })).toThrow(/strict/)
    expect(() => definirConector({ ...base, capacidades: { x: consulta({ nome: 'x', nivel: 'A', descricao: '', servico: 'captura', credencial: ['a1_cliente'], entrada: z.object({}).strict(), saida: z.unknown(), executar: () => Promise.resolve(1) }) } })).toThrow(/credenciais_aceitas/)
    // Ato com cartão e com quem perguntar: diz qual pedido só pergunta. O que dá ciência nunca é só pergunta.
    const ato = { ...pago.capacidades.transmitir!, consultar: () => Promise.resolve(null) }
    const [pedido] = ato.pedidos!
    const comPedidos = (...pedidos: object[]) => () => definirConector({ ...base, capacidades: { transmitir: { ...ato, pedidos } } } as never)
    const pergunta = { ...pedido, url: 'https://api.pago.teste/p/{id}', so_pergunta: { elemento: 'id', campo: 'id' } }
    expect(comPedidos(pedido!)).toThrow(/só perguntam/)
    expect(comPedidos(pedido!, pergunta)).not.toThrow()
    expect(() => definirConector({ ...base, capacidades: { transmitir: { ...ato, da_ciencia: true, pedidos: [pedido, pergunta] } } } as never)).toThrow(/dá ciência não é só pergunta/)
    // Conector global: só consulta, sem credencial, e com o ritmo dele.
    expect(() => definirConector({ ...fonte, capacidades: { documentos: { ...orgao.capacidades.documentos!, credencial: null } as never } })).toThrow(/só tem consulta/)
    expect(() => definirConector({ ...fonte, credenciais_aceitas: ['token_api'] })).toThrow(/global não tem credencial/)
    expect(() => definirConector({ ...fonte, capacidades: { serie: { ...fonte.capacidades.serie!, ritmo: [{ escopo: 'conexao', maximo: 1, janela_segundos: 1 }] } } })).toThrow(/ritmo por conexao/)
    expect(() => definirConector({ ...base, capacidades: { consultar: { ...c, ritmo: [{ escopo: 'fonte', maximo: 1, janela_segundos: 1 }] } } })).toThrow(/ritmo por fonte/)
    expect(() => definirConector({ ...fonte, capacidades: { serie: { ...fonte.capacidades.serie!, cache_segundos: undefined } as never } })).toThrow(/dado_vencido/)
    expect(Object.values(FILAS_CONECTORES)).toHaveLength(6)
  })
})
