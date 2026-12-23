import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ContextoExec, Envelope } from '@heild/processos'
import { cartao } from '../../cofre/testes/ambiente.ts'
import { comA1, esperar, montar, notas, rodar, semearNotas, type Ambiente, type Semente } from './ambiente.ts'
import { FORNECEDOR, procEventoNFe, procNFe } from './documentos.ts'
import { simulador, type Simulador } from './simulador.ts'

/** A manifestação que saiu e ficou sem resposta: como a dúvida acaba, e de quem é o recibo. */
let m: Simulador
let a: Ambiente
let s: Semente & { admin: ContextoExec }

beforeAll(async () => {
  m = await simulador()
  a = await montar(m, { workers: true })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  m.limpar()
  a.relogio.adiantado = 0
  s = await semearNotas(a)
})

type Evento = 'confirmada' | 'desconhecida' | 'nao_realizada'
const TEXTO = { velho: 'Mercadoria recusada na entrega', novo: 'Pedido cancelado antes do embarque' }
const DIA = 86_400
const ha = (dias: number) => `${new Date(Date.now() - dias * DIA * 1000).toISOString().slice(0, 11)}10:00:00-03:00`
const chamar = (nome: string, e: object) => a.registro.chamar(s.admin, nome, e)
const dados = async (p: Promise<Envelope>) => {
  const r = await p
  if (r.resultado !== 'ok') throw new Error(JSON.stringify(r))
  return r.dados as any
}
const compra = { get destinatario() { return s.cnpj }, numero: 1, em: ha(2), valor: 70_000 }
const eConsulta = (p: { caminho: string }) => /nfeconsulta/i.test(p.caminho)
const eEnvio = (p: { caminho: string }) => p.caminho.includes('RecepcaoEvento')
const perguntas = () => m.pedidos('nfe').filter(eConsulta).length
const envios = () => m.pedidos('nfe').filter(eEnvio)
const linha = async (evento: Evento = 'confirmada') => (await a.sql`select * from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' and chave like ${`%:${evento}`}`)[0]!
const avisos = async (prefixo: string) => a.sql`select titulo, corpo, prioridade from notificacao where escritorio_id = ${s.esc} and id like ${`${prefixo}%`}`
const manifestacao = async () => (await notas(a, s.esc))[0]!.manifestacao as string

const comNota = async () => {
  m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra))
  await comA1(a, s)
  await rodar(a, s.esc)
  await esperar(async () => (await notas(a, s.esc)).length === 1)
  const [n] = await notas(a, s.esc)
  return { id: n!.id as string, chave: n!.chave as string }
}
const aprovado = async (n: { id: string; chave: string }, evento: Evento, justificativa: string | null = null) => {
  const entrada = { nota_id: n.id, chave: n.chave, evento, justificativa }
  const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
  return { cartao_id, enviar: () => a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin) }
}
/** Sai, a resposta se perde e a SEFAZ não mostra. `chegou`: ela registrou assim mesmo. */
const emDuvida = async (n: { id: string; chave: string }, o: { chegou: boolean; evento?: Evento; justificativa?: string | null }) => {
  const c = await aprovado(n, o.evento ?? 'confirmada', o.justificativa ?? null)
  m.estado.derrubar_evento = o.chegou
  m.estado.antes = (p) => (!o.chegou && eEnvio(p) ? { derrubar: true } : null)
  await expect(c.enviar()).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
  m.estado.derrubar_evento = false
  m.estado.antes = () => null
  expect(await linha(o.evento)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, cartao_id: c.cartao_id })
  return c
}
/** A aprovação deixa de valer: a execução do cartão foi cancelada. O conector e o cofre conferem cada um. */
const naoValeMais = (cartao_id: string) => a.sql`update execucao set estado = 'cancelada' where escritorio_id = ${s.esc} and id = (select execucao_id from cartao_aprovacao where escritorio_id = ${s.esc} and id = ${cartao_id})`
const reprocessar = async (e: object = {}) => dados(chamar('rotina.reprocessar', { id: `envio:${(await linha()).id as string}`, ...e }))
/** Espera a pergunta que foi para a fila terminar. */
const perguntada = async (antes: number, evento?: Evento) => {
  await esperar(async () => perguntas() > antes && !['na_fila', 'em_andamento'].includes((await linha(evento)).situacao as string))
  return linha(evento)
}
const execucao = async (evento: Evento, e: object = {}) => {
  const [n] = await notas(a, s.esc)
  const { execucao_id: id } = (await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n!.id, evento, ...e })) as unknown as { execucao_id: string }
  const ver = async () => (await a.sql`select estado, erro from execucao where id = ${id}`)[0]!
  return { ver, em: (estado: string) => esperar(async () => (await ver()).estado === estado) }
}
const porta = (chave: string) => a.c.paraOMotor('nfe_distribuicao').consultar!('nfe.manifestar', chave, { escritorio_id: s.esc })

describe('a dúvida pergunta à SEFAZ sem cartão que valha', () => {
  it('chegou: tentar de novo conclui, sem enviar, e o cartão do envio fica gasto', async () => {
    const n = await comNota()
    const { cartao_id, enviar } = await emDuvida(n, { chegou: true })
    await naoValeMais(cartao_id)
    const antes = [perguntas(), envios().length] as const
    await reprocessar()
    expect(await perguntada(antes[0])).toMatchObject({ situacao: 'ok', pode_ter_saido: false, cartao_id })
    expect([perguntas(), envios().length]).toEqual([antes[0] + 1, antes[1]])
    expect(await manifestacao()).toBe('confirmada')
    const [uso] = await a.sql`select cartao_id, uso, situacao, aceito_em is not null as aceito from credencial_uso where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' order by ordem desc limit 1`
    expect(uso).toEqual({ cartao_id, uso: 'https', situacao: 'ok', aceito: true })
    expect(await enviar()).toMatchObject({ repetido: true, envio: { cartao_id } })
  })

  it('não aparece: para e diz, sem enviar; com a pessoa dizendo que não saiu, a dúvida acaba e o pedido novo entra', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    await naoValeMais(cartao_id)
    let antes = perguntas()
    await reprocessar()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, erro_codigo: 'EM_DUVIDA', resolucao: null, erro_texto: expect.stringMatching(/não mostra este envio\. Nada foi enviado\. A aprovação deste envio não vale mais/) })
    antes = perguntas()
    await reprocessar({ confirmo_que_nao_saiu: true, motivo: 'conferi no portal' })
    expect(await perguntada(antes)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false, duvida_encerrada: { por: expect.any(String) } })
    expect(envios()).toHaveLength(1)
    const x = await execucao('confirmada')
    await x.em('aguardando_cartao')
  })

  it('não aparece e ainda cabe: segue com a aprovação que tem', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    await reprocessar()
    await esperar(async () => (await linha()).situacao === 'ok')
    expect([envios().length, m.eventos.size, await manifestacao()]).toEqual([2, 1, 'confirmada'])
  })

  it('não aparece e o prazo passou: para e diz; se a pessoa diz que não saiu, acaba', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    await a.sql`update nota set conclusiva_ate = now() - interval '1 day' where id = ${n.id}`
    let antes = perguntas()
    await reprocessar()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, erro_codigo: 'PRAZO_ENCERRADO', erro_texto: expect.stringMatching(/não mostra o envio anterior, e não cabe mais repetir\. O prazo de 90 dias/) })
    antes = perguntas()
    await reprocessar({ confirmo_que_nao_saiu: true })
    expect(await perguntada(antes)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    expect(envios()).toHaveLength(1)
  })

  it('pedir de novo pergunta, e só pergunta: nem o mesmo ato nem o contrário fazem o primeiro sair outra vez', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    const desde = (await linha()).terminado_em
    a.relogio.passar(700)
    let antes = perguntas()
    const x = await execucao('desconhecida')
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA', mensagem: expect.stringContaining('pergunta à SEFAZ de novo') })
    // A aprovação ainda vale, e mesmo assim nada sai. A espera continua contada do envio.
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', terminado_em: desde, resolucao: null })
    expect(envios()).toHaveLength(1)
    // Logo em seguida não pergunta outra vez: a SEFAZ conta como consumo indevido.
    antes = perguntas()
    await (await execucao('confirmada')).em('falhou')
    await esperar(async () => !(await a.sql`select 1 from pgboss.job where name = 'evento.despachar' and state < 'completed' and data ->> 'escritorio_id' = ${s.esc}`).length)
    expect([perguntas(), (await linha()).situacao]).toEqual([antes, 'em_duvida'])
    // Apareceu lá: o pedido seguinte faz a nota se resolver.
    m.registrar(n.chave, eventoEnviado(0))
    a.relogio.passar(700)
    await (await execucao('confirmada')).em('falhou')
    await esperar(async () => (await manifestacao()) === 'confirmada')
    expect(envios()).toHaveLength(1)
  })

  it('a ronda pergunta todo dia; com a SEFAZ fora, volta à lista na hora e o aviso de um dia sai do mesmo jeito', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    a.relogio.passar(25 * 3600)
    m.estado.antes = (p) => (eConsulta(p) ? { status: 503 } : null)
    let antes = perguntas()
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', erro_codigo: 'INDISPONIVEL', resolucao: null })
    expect(await avisos('em-duvida:')).toHaveLength(1)
    m.estado.antes = () => null
    m.registrar(n.chave, eventoEnviado(0))
    a.relogio.passar(DIA)
    antes = perguntas()
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'ok', cartao_id })
    expect(envios()).toHaveLength(1)
  })

  it('a pergunta na fila não some da lista nem tira a resposta de ninguém; durante a pergunta, pede para esperar', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    const { id } = await linha()
    const parados = async () => (await a.c.parados(s.admin)).map((p) => p.id)
    const por = (situacao: string) => a.sql`update conexao_execucao set situacao = ${situacao}, resolucao = '{"so_perguntar": true}', em_execucao_ate = ${situacao === 'em_andamento' ? new Date(Date.now() + 60_000) : null}, proxima_em = ${situacao === 'na_fila' ? new Date(Date.now() + 3_600_000) : null} where id = ${id as string}`
    await por('em_andamento')
    expect(await parados()).toEqual([`envio:${id as string}`])
    expect(await chamar('rotina.reprocessar', { id: `envio:${id as string}`, saiu: { protocolo: '891260000012345' } })).toMatchObject({ codigo: 'PERGUNTANDO' })
    await por('na_fila')
    expect(await parados()).toEqual([`envio:${id as string}`])
    // A resposta da pessoa vale por cima da pergunta: aprovação boa, segue.
    await reprocessar()
    await esperar(async () => (await linha()).situacao === 'ok')
    expect(envios()).toHaveLength(2)
  })

  it('a porta do motor só pergunta: nulo sem envio e sem resposta de lá, erro quando não consegue perguntar', async () => {
    const n = await comNota()
    const chave = `${n.chave}:confirmada`
    expect(await porta(chave)).toBeNull()
    expect(perguntas()).toBe(0)
    const { cartao_id } = await emDuvida(n, { chegou: false })
    await naoValeMais(cartao_id)
    expect(await porta(chave)).toBeNull()
    expect(await linha()).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    m.estado.antes = (p) => (eConsulta(p) ? { status: 503 } : null)
    await expect(porta(chave)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.antes = () => null
    m.registrar(n.chave, eventoEnviado(0))
    expect(await porta(chave)).toMatchObject({ repetido: true, envio: { cartao_id } })
    // Já concluído, responde do banco.
    const antes = perguntas()
    expect(await porta(chave)).toMatchObject({ repetido: true, envio: { cartao_id } })
    expect([perguntas(), envios().length]).toEqual([antes, 1])
  })
})

/** O evento que saiu no envio `i`, como a SEFAZ o devolveria: com a assinatura que foi. */
const eventoEnviado = (i: number, protocolo = '891260000000777') => {
  const evento = /<evento[\s\S]*<\/evento>/.exec(envios()[i]!.corpo.toString())![0]
  const de = (tag: string) => new RegExp(`<${tag}>([^<]+)<`).exec(evento)![1]!
  return `<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">${evento}<retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>AN_1.4.3</verAplic><cOrgao>91</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>${de('chNFe')}</chNFe><tpEvento>${de('tpEvento')}</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${ha(0)}</dhRegEvento><nProt>${protocolo}</nProt></infEvento></retEvento></procEventoNFe>`
}

describe('o recibo é do pedido que enviou', () => {
  /** O primeiro foi dado como não enviado, o segundo saiu com outra justificativa, e nenhum teve resposta. */
  const doisEnvios = async () => {
    const n = await comNota()
    const velho = await emDuvida(n, { chegou: false, evento: 'nao_realizada', justificativa: TEXTO.velho })
    await a.sql`update conexao_execucao set situacao = 'falhou', pode_ter_saido = false where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    const novo = await emDuvida(n, { chegou: false, evento: 'nao_realizada', justificativa: TEXTO.novo })
    expect((await linha('nao_realizada')).saidas).toMatchObject([{ cartao_id: velho.cartao_id, entrada: { justificativa: TEXTO.velho } }, { cartao_id: novo.cartao_id, entrada: { justificativa: TEXTO.novo } }])
    return { n, velho, novo }
  }
  const conferir = async (cartao_id: string, texto: string) => {
    expect(await linha('nao_realizada')).toMatchObject({ situacao: 'ok', cartao_id, entrada: { justificativa: texto }, resposta: { protocolo: '891260000000777', justificativa: texto } })
    expect([envios().length, await manifestacao()]).toEqual([2, 'nao_realizada'])
  }

  it('o antigo chega depois do novo: a consulta diz que é o antigo, e quem pediu o novo é avisado', async () => {
    const { n, velho } = await doisEnvios()
    m.registrar(n.chave, eventoEnviado(0))
    expect(await porta(`${n.chave}:nao_realizada`)).toMatchObject({ envio: { cartao_id: velho.cartao_id }, justificativa: TEXTO.velho })
    await conferir(velho.cartao_id, TEXTO.velho)
    expect(await avisos('manifestacao-de-outro:')).toMatchObject([{ prioridade: 'alta', corpo: expect.stringMatching(new RegExp(`a de um pedido anterior desta nota.*"${TEXTO.velho}"`)) }])
  })

  it('chegou o novo: é dele, e ninguém é avisado', async () => {
    const { n, novo } = await doisEnvios()
    m.registrar(n.chave, eventoEnviado(1))
    expect(await porta(`${n.chave}:nao_realizada`)).toMatchObject({ envio: { cartao_id: novo.cartao_id } })
    await conferir(novo.cartao_id, TEXTO.novo)
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('quem traz é a captura: o recibo também fica com o antigo', async () => {
    const { velho } = await doisEnvios()
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', eventoEnviado(0))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => (await linha('nao_realizada')).situacao === 'ok')
    await conferir(velho.cartao_id, TEXTO.velho)
    expect(await avisos('manifestacao-de-outro:')).toMatchObject([{ prioridade: 'alta', corpo: expect.stringContaining(TEXTO.velho) }])
  })

  it('o 573 não diz qual é: ninguém leva o recibo até o evento chegar pela captura', async () => {
    const n = await comNota()
    const { cartao_id, enviar } = await emDuvida(n, { chegou: true })
    m.estado.uf_atrasada = true
    const r = await enviar()
    expect(r).toMatchObject({ dados: { marca: null, registrado_em: null, repetido: true } })
    expect(r).not.toHaveProperty('envio')
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', eventoEnviado(0))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => Boolean((await linha()).resposta.marca))
    expect(await enviar()).toMatchObject({ repetido: true, envio: { cartao_id }, dados: { protocolo: '891260000000777' } })
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('a que outro programa registrou não é de pedido nenhum', async () => {
    const n = await comNota()
    const deFora = procEventoNFe(compra, ha(1)).replaceAll('110111', '210200').replaceAll(FORNECEDOR, (d, i, t: string) => (t.slice(i - 6, i) === '<CNPJ>' ? s.cnpj : d)).replace(/^<\?xml[^>]*>/, '')
    m.registrar(n.chave, deFora)
    const c = await aprovado(n, 'confirmada')
    expect(await c.enviar()).toMatchObject({ repetido: true, envio: { cartao_id: null } })
    expect(envios()).toHaveLength(0)
    expect(await avisos('manifestacao-de-outro:')).toMatchObject([{ prioridade: 'normal', corpo: expect.stringContaining('é de fora da Heild') }])
  })
})
