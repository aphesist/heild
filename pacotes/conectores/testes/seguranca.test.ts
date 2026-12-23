import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, comPapel, PAPEL_ESCRITA, type ContextoExec } from '@heild/processos'
import { rondaDoEscritorio } from '../src/ronda.ts'
import { captura, definirConector, politicaDe, type ErroConector } from '../src/index.ts'
import type { PedidoRecebido, RespostaSimulada } from '../../cofre/testes/a1.ts'
import { alvoDe, cartao, comA1, comPago, cursor, fila_unica, incerto, montar, mundo, orgao, pago, pessoa, respostaJson, semear, type Ambiente, type Mundo, type Semente } from './ambiente.ts'

/** Os achados da revisão de segurança que moram na estrutura de conectores (tabela em BE-E4A.md). */
let m: Mundo
let a: Ambiente
let s: Semente
let admin: ContextoExec

beforeAll(async () => {
  m = await mundo()
  a = await montar(m, { conectores: [fila_unica, orgao, pago] })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  s = await semear(a.sql)
  admin = await pessoa(a.sql, s.esc, 'u-admin', 'tela')
  a.relogio.adiantado = 0
  m.limpar()
})
const codigo = (p: Promise<unknown>) => p.then(() => 'passou', (e) => (e as ErroConector).codigo)

/** A fila do órgão: uma só por CNPJ, anda para quem pedir, e recusa quem vier com número velho. */
function orgaoComFila(total: number, o: { guardados?: (n: number) => boolean } = {}) {
  let entregue = 0
  const f = {
    por: 10,
    /** Outro sistema leu até aqui. */
    outroLeu: (n: number) => void (entregue = n),
    total: (n: number) => void (total = n),
    interferir: null as ((p: PedidoRecebido) => RespostaSimulada | null) | null,
  }
  m.estado.responder = (p) => {
    const r = f.interferir?.(p)
    if (r) return r
    const u = new URL(p.caminho, 'https://x')
    if (u.pathname.startsWith('/numero/')) {
      const n = Number(u.pathname.split('/')[2])
      return n <= total && (o.guardados?.(n) ?? true) ? {} : { status: 404 }
    }
    const de = Number(u.searchParams.get('de'))
    if (de < entregue) return respostaJson({ docs: [], ultimo: entregue }, { status: 429 })
    const docs = Array.from({ length: Math.min(f.por, total - de) }, (_, i) => de + i + 1)
    entregue = de + docs.length
    return respostaJson({ docs, ultimo: entregue })
  }
  return f
}
const numeros = async () => (await a.sql`select id_externo::int as n from conexao_item where escritorio_id = ${s.esc} order by 1`).map((l) => l.n as number)
const ate = (n: number, de = 1) => Array.from({ length: n - de + 1 }, (_, i) => de + i)
const lacunas = () => a.sql`select id, de::int as de, ate::int as ate, proximo::int as proximo, motivo, situacao, achados, em_dia_ate from conexao_lacuna where escritorio_id = ${s.esc} order by criado_em`
/** Roda as lacunas abertas até fecharem, adiantando o relógio como as horas passariam. */
async function preencherTudo(rodadas = 40) {
  for (let i = 0; i < rodadas; i++) {
    const abertas = (await lacunas()).filter((l) => l.situacao === 'aberta')
    if (!abertas.length) return
    for (const l of abertas) await a.c.lacuna({ escritorio_id: s.esc, lacuna_id: l.id })
    a.relogio.passar(3601)
  }
  throw new Error('A lacuna não fechou.')
}

describe('4. nada do que passou pela fila do órgão se perde', () => {
  it('uma página nossa que caiu no caminho vira lacuna e é buscada número por número, sem parar a captura', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    const f = orgaoComFila(30)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', novos: 10 })
    // O órgão entregou a página e a conexão caiu antes de ela chegar.
    f.interferir = (p) => (p.caminho.startsWith('/fila') ? (f.outroLeu(20), (f.interferir = null), { derrubar: true }) : null)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'falhou' })
    a.relogio.passar(61)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    expect(await lacunas()).toMatchObject([{ de: 11, ate: 20, motivo: 'pagina_perdida', situacao: 'aberta', em_dia_ate: expect.any(Date) }])
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', cursor: { n: 20 }, pagina_em_voo: false })
    // A captura do dia segue pela frente enquanto a lacuna é preenchida por trás.
    a.relogio.passar(3601)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', novos: 10 })
    expect((await a.c.agendar()).lacunas).toBeGreaterThanOrEqual(1)
    await preencherTudo()
    expect(await numeros()).toEqual(ate(30))
    expect(await lacunas()).toMatchObject([{ situacao: 'fechada', achados: 10 }])
    expect((await a.sql`select nome from evento where escritorio_id = ${s.esc} and nome like 'conector.lacuna.%' order by seq`).map((e) => e.nome)).toEqual(['conector.lacuna.abrir', 'conector.lacuna.fechar'])
  })

  it('o worker que perdeu a posse com a página na mão, seguido do 656, também não perde nada', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    const f = orgaoComFila(20)
    await a.c.capturar(k)
    f.interferir = () => ((f.interferir = null), f.outroLeu(20), respostaJson({ docs: ate(20, 11), ultimo: 20 }, { atraso_ms: 400 }))
    const lenta = a.c.capturar(k)
    await new Promise((r) => setTimeout(r, 200))
    // O prazo dela venceu e a varredura entregou o cursor a outro worker.
    await a.sql`update conexao_cursor set execucao_id = null, em_execucao_ate = null where escritorio_id = ${s.esc}`
    const outra = a.c.capturar(k)
    expect((await lenta).situacao).toBe('ocupada')
    expect(await outra).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    expect(await numeros()).toEqual(ate(10))
    expect(await lacunas()).toMatchObject([{ de: 11, ate: 20, motivo: 'pagina_perdida' }])
    await preencherTudo()
    expect(await numeros()).toEqual(ate(20))
  })

  it('sem página nossa no ar é outro sistema: para, abre a pendência e não pula nada até alguém escolher', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    const f = orgaoComFila(30)
    await a.c.capturar(k)
    f.outroLeu(25)
    a.relogio.passar(3601)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'pausada' })
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'pausado', motivo: 'outro_sistema', cursor: { n: 10 }, cursor_do_orgao: { cursor: { n: 25 }, de: 11, ate: 25 } })
    expect(await lacunas()).toHaveLength(0)
    expect(await a.sql`select titulo from notificacao where escritorio_id = ${s.esc} and id like '%captura-parada:%'`).toHaveLength(1)
    // Trocar o certificado não responde a pergunta.
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    expect((await cursor(a.sql, k)).situacao).toBe('pausado')
    const ligar = (outro_sistema?: 'nao' | 'convive') => comEscritorio(a.sql, s.esc, (tx) => a.c.definirCaptura(tx, { escritorio_id: s.esc, cliente_id: s.cliente, conector: 'fila', capacidade: 'leitura', ativa: true, ...(outro_sistema ? { outro_sistema } : {}) }))
    expect(await codigo(ligar())).toBe('OUTRO_SISTEMA')
    expect(await ligar('convive')).toBe(true)
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', convivencia: 'compartilhada', cursor: { n: 25 }, cursor_do_orgao: null })
    a.relogio.passar(3601)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', novos: 5 })
    // Daqui em diante, o que o outro levar vira lacuna sem parar de novo.
    f.total(40)
    f.outroLeu(38)
    a.relogio.passar(3601)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'esperando' })
    a.relogio.passar(3601)
    await a.c.capturar(k)
    await preencherTudo()
    expect(await numeros()).toEqual(ate(40))
    expect((await lacunas()).map((l) => [l.de, l.ate, l.motivo])).toEqual([[11, 25, 'outro_sistema'], [31, 38, 'outro_sistema']])
  })

  it('a lacuna respeita o limite do órgão, espera quando ele recusa e segura a captura junto', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    const f = orgaoComFila(60)
    f.por = 1
    await a.c.capturar(k)
    f.outroLeu(50)
    a.relogio.passar(3601)
    await a.c.capturar(k)
    await comEscritorio(a.sql, s.esc, (tx) => a.c.definirCaptura(tx, { escritorio_id: s.esc, cliente_id: s.cliente, conector: 'fila', capacidade: 'leitura', ativa: true, outro_sistema: 'convive' }))
    a.relogio.passar(3601)
    const [l] = await lacunas()
    const j = { escritorio_id: s.esc, lacuna_id: l!.id as string }
    m.limpar()
    // 18 por hora, nunca mais, do mais novo para o mais velho.
    expect(await a.c.lacuna(j)).toMatchObject({ situacao: 'aberta', consultados: 18, codigo: 'LIMITE_EXTERNO' })
    expect(await a.c.lacuna(j)).toMatchObject({ consultados: 0, codigo: 'LIMITE_EXTERNO' })
    expect(m.pedidos().map((p) => Number(p.caminho.split('/').pop()))).toEqual(ate(50, 33).reverse())
    // O nosso próprio limite não segura a captura do dia.
    expect((await cursor(a.sql, k)).nao_antes_de.getTime()).toBeLessThan(a.relogio.agora().getTime())
    // O 656 na lacuna é bloqueio do CNPJ: a captura também espera a hora passar.
    a.relogio.passar(3601)
    f.interferir = () => respostaJson({}, { status: 429 })
    const r = await a.c.lacuna(j)
    expect(r).toMatchObject({ situacao: 'aberta', consultados: 0, codigo: 'LIMITE_EXTERNO' })
    expect((await cursor(a.sql, k)).nao_antes_de).toEqual(r.proxima_em)
    m.limpar()
    expect((await a.c.capturar(k)).situacao).toBe('esperando')
    expect(m.pedidos()).toHaveLength(0)
    // Fora do ar: espera e volta ao mesmo número.
    a.relogio.passar(3601)
    f.interferir = () => ({ status: 503 })
    expect(await a.c.lacuna(j)).toMatchObject({ situacao: 'aberta', codigo: 'INDISPONIVEL' })
    f.interferir = null
    expect((await lacunas())[0]!.proximo).toBe(32)
  })

  it('o 656 que a captura leva no meio da lacuna para a lacuna na hora, sem gastar outra consulta', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    const f = orgaoComFila(60)
    await a.c.capturar(k)
    await a.sql`insert into conexao_lacuna (escritorio_id, conexao_id, capacidade, alvo, cliente_id, de, ate, proximo, motivo, situacao, proxima_em, em_dia_ate) values (${s.esc}, ${k.conexao_id}, ${k.capacidade}, ${k.alvo}, ${s.cliente}, 20, 40, 40, 'outro_sistema', 'aberta', ${a.relogio.agora()}, ${a.relogio.agora()})`
    const [l] = await lacunas()
    const bloqueado = new Date(a.relogio.agora().getTime() + 3_600_000)
    m.limpar()
    // Na terceira consulta da lacuna, a captura do dia recebe o bloqueio em outro processo.
    let n = 0
    let bloqueando: Promise<unknown> = Promise.resolve()
    f.interferir = () => {
      if (++n === 3) bloqueando = a.sql`update conexao_cursor set bloqueado_ate = ${bloqueado}, nao_antes_de = ${bloqueado} where escritorio_id = ${s.esc} and capacidade = 'leitura'`.execute()
      return n === 3 ? { status: 404, atraso_ms: 300 } : null
    }
    expect(await a.c.lacuna({ escritorio_id: s.esc, lacuna_id: l!.id as string })).toMatchObject({ situacao: 'aberta', consultados: 3, codigo: 'LIMITE_EXTERNO', proxima_em: bloqueado })
    await bloqueando
    expect(m.pedidos()).toHaveLength(3)
  })

  it('o que já saiu do prazo do órgão encerra a busca, e o que já temos não é pedido', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    orgaoComFila(5_000, { guardados: (n) => n > 4_990 })
    await a.sql`insert into conexao_lacuna (escritorio_id, conexao_id, capacidade, alvo, cliente_id, de, ate, proximo, motivo, proxima_em) values (${s.esc}, ${k.conexao_id}, 'leitura', ${s.cliente}, ${s.cliente}, 1, 5000, 5000, 'outro_sistema', now())`
    await a.sql`insert into conexao_item (escritorio_id, id, conexao_id, capacidade, alvo, cliente_id, id_externo, tipo, conteudo_gz, hash_sha256, metadados, recebido_em, proxima_em)
      select ${s.esc}, ${s.esc} || n, ${k.conexao_id}, 'leitura', ${s.cliente}, ${s.cliente}, n::text, 'doc', '', 'x', '{}', now(), now() from generate_series(4995, 4999) n`
    await preencherTudo()
    expect(await lacunas()).toMatchObject([{ situacao: 'expirada', achados: 5 }])
    // 5000, 4994 a 4991 e os 50 vazios que provam o fim do prazo.
    expect(m.pedidos()).toHaveLength(55)
    expect(await numeros()).toEqual(ate(5_000, 4_991))
  })
})

describe('4. a pergunta sobre outro sistema', () => {
  it('só o "não" liga; "sim", "não sei" e o silêncio deixam parada com a explicação, e a pessoa resolve', async () => {
    for (const outro_sistema of ['sim', 'nao_sei', undefined] as const) {
      const e = await semear(a.sql)
      const adm = await pessoa(a.sql, e.esc, 'u-admin', 'tela')
      await comA1(a, e, adm, { outro_sistema })
      const k = await alvoDe(a.sql, e, e.cliente, 'leitura')
      expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'pausado', motivo: 'outro_sistema', convivencia: null })
      // O conector que não tem fila única liga do mesmo jeito.
      expect((await cursor(a.sql, await alvoDe(a.sql, e))).situacao).toBe('ativo')
      expect(await a.c.capturar(k)).toMatchObject({ situacao: 'pausada' })
      expect(m.pedidos()).toHaveLength(0)
      expect(await a.sql`select 1 from notificacao where escritorio_id = ${e.esc} and id like '%outro-sistema:%'`).toHaveLength(1)
      await comEscritorio(a.sql, e.esc, (tx) => a.c.definirCaptura(tx, { escritorio_id: e.esc, cliente_id: e.cliente, conector: 'fila', capacidade: 'leitura', ativa: true, outro_sistema: 'nao' }))
      expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', convivencia: 'exclusiva' })
    }
  })

  it('a resposta "não" que chega depois, no certificado novo, também liga', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    expect((await cursor(a.sql, k)).situacao).toBe('pausado')
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', convivencia: 'exclusiva' })
  })
})

describe('formato sem fonte oficial', () => {
  it('nasce desligado e responde o que falta; a confirmação na configuração solta o que esperava', async () => {
    const antes = await montar(m, { conectores: [incerto], confirmados: [] })
    const depois = await montar(m, { conectores: [incerto], confirmados: ['incerto'] })
    try {
      await comA1(antes, s, admin)
      const k = await alvoDe(a.sql, s)
      expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'pausado', motivo: 'ensaio' })
      expect(await antes.c.capturar(k)).toMatchObject({ situacao: 'pausada', codigo: 'AGUARDANDO_ENSAIO' })
      expect(await codigo(antes.c.chamar({ escritorio_id: s.esc, conector: 'incerto', capacidade: 'espiar', entrada: { url: 'https://orgao.gov.teste/docs' } }))).toBe('AGUARDANDO_ENSAIO')
      expect(await codigo(comEscritorio(a.sql, s.esc, (tx) => antes.c.definirCaptura(tx, { escritorio_id: s.esc, cliente_id: s.cliente, conector: 'incerto', capacidade: 'documentos', ativa: true })))).toBe('AGUARDANDO_ENSAIO')
      expect(m.pedidos()).toHaveLength(0)
      // Ativo no banco não basta: a porta é conferida na hora de falar com o órgão.
      await a.sql`update conexao_cursor set situacao = 'ativo', motivo = null where escritorio_id = ${s.esc}`
      expect(await antes.c.capturar(k)).toMatchObject({ situacao: 'pausada', codigo: 'AGUARDANDO_ENSAIO' })
      await antes.c.religarEnsaiadas()
      expect((await cursor(a.sql, k)).situacao).toBe('pausado')
      await depois.c.religarEnsaiadas()
      expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', motivo: null })
      // Cada um destes dois tem o seu cofre de memória.
      await comA1(depois, s, admin)
      m.estado.responder = () => respostaJson({ docs: [], ultimo: 0, ha_mais: false })
      expect((await depois.c.capturar(k)).situacao).toBe('ok')
    } finally {
      await Promise.all([antes.parar(), depois.parar()])
    }
  })
})

describe('1 e 8. o que o conector declara é o que o cofre aceita', () => {
  it('pedido fora do declarado não sai, nem do próprio conector', async () => {
    const torto = definirConector({ ...pago, capacidades: { ...pago.capacidades, consultar: { ...pago.capacidades.consultar!, pedidos: [{ metodo: 'GET', url: 'https://api.pago.teste/outra', autenticacao: [{ forma: 'bearer' }] }] } as never } })
    const x = await montar(m, { conectores: [torto] })
    try {
      await comPago(x, s, admin)
      m.limpar()
      expect(await codigo(x.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'consultar', entrada: { doc: '1' } }))).toBe('ENTRADA_INVALIDA')
      expect(m.pedidos()).toHaveLength(0)
    } finally {
      await x.parar()
    }
  })

  it('o que não tem volta ou dá ciência não se define sem cartão', () => {
    const { cartao: _, ...sem } = pago.capacidades.transmitir!
    expect(() => definirConector({ ...pago, capacidades: { ...pago.capacidades, transmitir: sem as never } })).toThrow(/cartão|cartao/)
    expect(politicaDe(pago).capacidades.transmitir).toMatchObject({ servico: 'transmissao', cartao: { ferramenta: 'teste.transmitir' } })
    expect(() => definirConector({ ...orgao, capacidades: { documentos: captura({ ...orgao.capacidades.documentos, pedidos: [{ metodo: 'GET', url: 'https://fora.exemplo/', autenticacao: [{ forma: 'mtls' }] }] } as never) } })).toThrow(/hosts/)
  })

  it('o cartão usado fica na execução e na trilha da credencial', async () => {
    const { id } = await comPago(a, s, admin)
    m.estado.responder = () => respostaJson({ recibo: 'r' })
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'teste.transmitir', argumentos: { id: 't9' } })
    await a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'transmitir', entrada: { id: 't9' }, cartao_id })
    expect(await a.sql`select cartao_id from credencial_uso where escritorio_id = ${s.esc} and conector_id = 'pago' and capacidade = 'transmitir'`).toEqual([expect.objectContaining({ cartao_id })])
    expect(id).toBeTruthy()
  })
})

describe('11. quem trabalha por carteira só alcança os clientes dela', () => {
  it('credencial, fila morta e consumo de outro cliente não aparecem nem se mexem', async () => {
    const l = await semear(a.sql, { carteira_ligada: true })
    await a.sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${l.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Dois', 'ativo', '2024-01-01', 'simples')`
    await a.sql`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${l.esc}, 'u-ana', 'c-1')`
    const chefe = await pessoa(a.sql, l.esc, 'u-admin', 'tela')
    await comA1(a, l, chefe)
    const deles = await comA1(a, l, chefe, { cliente_id: 'c-2', cnpj: '11222333000181' })
    await a.sql`update conexao_cursor set situacao = 'morta', motivo = null, ultima_falha_codigo = 'INDISPONIVEL', ultima_falha_texto = 'x' where escritorio_id = ${l.esc} and capacidade = 'documentos'`
    await a.sql`insert into conexao_consumo (escritorio_id, conexao_id, conector_id, cliente_id, mes, chamadas, centavos) select ${l.esc}, x.id, 'orgao', c, to_char(now(), 'YYYY-MM'), 1, 5 from conexao x, unnest(array['c-1', 'c-2']) c where x.escritorio_id = ${l.esc} and x.conector_id = 'orgao'`
    const ana = await pessoa(a.sql, l.esc, 'u-ana', 'tela')
    ;(ana.ator as { perfil: { excecoes: object[] } }).perfil.excecoes.push({ tela: 'config.conectores', efeito: 'liberar', nivel_max: 'executar' })
    const chamar = (ctx: ContextoExec, nome: string, e: object) => a.registro.chamar(ctx, nome, e) as Promise<{ resultado: string; codigo?: string; dados?: any }>
    expect((await a.c.parados(chefe)).map((p) => p.cliente_id).sort()).toEqual(['c-1', 'c-2'])
    expect((await a.c.parados(ana)).map((p) => p.cliente_id)).toEqual(['c-1'])
    const alheia = (await a.c.parados(chefe)).find((p) => p.cliente_id === 'c-2')!
    expect(await codigo(a.c.reprocessar(ana, { id: alheia.id }))).toBe('NAO_ENCONTRADO')
    expect((await cursor(a.sql, await alvoDe(a.sql, l, 'c-2'))).situacao).toBe('morta')
    for (const [nome, e] of [['credencial.vincular', { servicos_autorizados: ['captura'], termo_versao: 'v1' }], ['credencial.revogar', { motivo: 'teste' }]] as const) expect(await chamar(ana, nome, { credencial_id: deles.id, ...e })).toMatchObject({ resultado: 'erro', codigo: 'NAO_ENCONTRADO' })
    expect((await chamar(ana, 'credencial.listar', {})).dados.itens.map((c: any) => c.cliente_id)).toEqual(['c-1'])
    expect((await chamar(ana, 'consumo.por_cliente', {})).dados.linhas.map((c: any) => c.cliente_id)).toEqual(['c-1'])
    expect((await chamar(chefe, 'consumo.por_cliente', {})).dados.linhas).toHaveLength(2)
  })
})

describe('segunda revisão: bloqueio do órgão sem dizer onde a fila está', () => {
  const ligar = (outro_sistema?: 'nao' | 'convive') => comEscritorio(a.sql, s.esc, (tx) => a.c.definirCaptura(tx, { escritorio_id: s.esc, cliente_id: s.cliente, conector: 'fila', capacidade: 'leitura', ativa: true, ...(outro_sistema ? { outro_sistema } : {}) }))
  /** 656 que não anda: o número que ele devolve é o mesmo que mandamos. */
  const bloqueio = (p: PedidoRecebido) => respostaJson({ docs: [], ultimo: Number(new URL(p.caminho, 'https://x').searchParams.get('de') ?? 0) }, { status: 429 })

  it('o primeiro espera; o segundo seguido para e pergunta; uma consulta boa no meio zera a conta', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    const f = orgaoComFila(0)
    f.interferir = bloqueio
    const r = await a.c.capturar(k)
    expect(r).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', bloqueios_seguidos: 1, bloqueado_ate: r.proxima_em })
    a.relogio.passar(3601)
    f.interferir = null
    expect((await a.c.capturar(k)).situacao).toBe('ok')
    expect((await cursor(a.sql, k)).bloqueios_seguidos).toBe(0)
    f.interferir = bloqueio
    for (const situacao of ['esperando', 'pausada']) {
      a.relogio.passar(3601)
      expect((await a.c.capturar(k)).situacao).toBe(situacao)
    }
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'pausado', motivo: 'outro_sistema', cursor_do_orgao: null, ultima_falha_texto: expect.stringContaining('duas vezes seguidas') })
    expect(await a.sql`select 1 from notificacao where escritorio_id = ${s.esc} and id like '%captura-parada:%'`).toHaveLength(1)
    // Parada, nem ligar sem responder nem a varredura consultam de novo.
    a.relogio.passar(3601)
    m.limpar()
    expect(await codigo(ligar())).toBe('OUTRO_SISTEMA')
    expect((await a.c.capturar(k)).situacao).toBe('pausada')
    expect(m.pedidos()).toHaveLength(0)
    expect(await ligar('nao')).toBe(true)
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', convivencia: 'exclusiva', bloqueios_seguidos: 0 })
  })

  it('quem já disse que divide a fila é avisado, uma vez por dia, e segue tentando', async () => {
    await comA1(a, s, admin, { outro_sistema: 'sim' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    await ligar('convive')
    orgaoComFila(0).interferir = bloqueio
    for (let i = 0; i < 3; i++) {
      expect((await a.c.capturar(k)).situacao).toBe('esperando')
      a.relogio.passar(3601)
    }
    expect((await cursor(a.sql, k)).situacao).toBe('ativo')
    expect((await a.sql`select 1 from notificacao where escritorio_id = ${s.esc} and id like '%captura-bloqueada:%'`).length).toBeGreaterThanOrEqual(1)
  })

  it('a lacuna que nasce no bloqueio espera ele acabar: não consulta antes, nem se a chamarem', async () => {
    await comA1(a, s, admin, { outro_sistema: 'sim' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    await ligar('convive')
    const f = orgaoComFila(30)
    await a.c.capturar(k)
    f.outroLeu(25)
    a.relogio.passar(3601)
    const r = await a.c.capturar(k)
    expect(r).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    const [l] = await lacunas()
    m.limpar()
    const j = { escritorio_id: s.esc, lacuna_id: l!.id as string }
    expect(await a.c.lacuna(j)).toMatchObject({ consultados: 0, codigo: 'LIMITE_EXTERNO', proxima_em: r.proxima_em })
    a.relogio.passar(3000)
    expect(await a.c.lacuna(j)).toMatchObject({ consultados: 0, proxima_em: r.proxima_em })
    expect(m.pedidos()).toHaveLength(0)
    a.relogio.passar(700)
    expect(await a.c.lacuna(j)).toMatchObject({ consultados: 15 })
  })

  it('certificado novo com "sim" onde era exclusiva: para e pergunta de novo; o evento repetido não desfaz a resposta', async () => {
    await comA1(a, s, admin, { outro_sistema: 'nao' })
    const k = await alvoDe(a.sql, s, s.cliente, 'leitura')
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', convivencia: 'exclusiva' })
    const novo = await comA1(a, s, admin, { outro_sistema: 'sim' })
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'pausado', motivo: 'outro_sistema', convivencia: null })
    expect(await a.sql`select 1 from notificacao where escritorio_id = ${s.esc} and id like '%outro-sistema:%'`).toHaveLength(1)
    await ligar('nao')
    await a.c.ligarPelaCredencial(s.esc, novo.id)
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', convivencia: 'exclusiva' })
  })
})

describe('quarta revisão', () => {
  it('conector sem `a_confirmar` não se define: quem escreve tem de dizer se o formato foi conferido', () => {
    const { a_confirmar: _, ...calado } = pago
    expect(() => definirConector(calado as never)).toThrow(/a_confirmar/)
    expect(() => definirConector({ ...pago, a_confirmar: '' })).toThrow(/a_confirmar/)
    // Envio que se contradiz com outro tem de perguntar ao órgão antes de sair.
    expect(() => definirConector({ ...pago, capacidades: { ...pago.capacidades, enviar_cego: { ...pago.capacidades.enviar_cego!, excludentes: () => ['x'] } as never } })).toThrow(/perguntar ao órgão/)
  })

  it('sem dizer o ambiente, liga no de teste; produção é escolha escrita, e os dois não se misturam', async () => {
    expect(await codigo(a.c.habilitar(admin, { conector: 'pago', aceita_termo: true }))).toBe('ENTRADA_INVALIDA')
    expect(await codigo(a.c.habilitar(admin, { conector: 'pago', ambiente: 'teste', aceita_termo: true }))).toBe('ENTRADA_INVALIDA')
    const x = await montar(m, { conectores: [definirConector({ ...pago, hosts_teste: ['hom.pago.teste'], modo_teste: 'sandbox' })] })
    try {
      const d = await x.cofre.depositar(admin, { tipo: 'token_api', destino: 'pago', campos: { token: 'tok-1234567890', segredo_webhook: 'segredo-do-webhook' } })
      await x.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['consultas', 'mensagens'], termo_versao: 'v1' })
      const h = (await x.c.habilitar(admin, { conector: 'pago', aceita_termo: true })) as { id: string }
      expect(h).toMatchObject({ ambiente: 'teste' })
      await a.sql`insert into conexao_cursor (escritorio_id, conexao_id, capacidade, alvo, cursor) values (${s.esc}, ${h.id}, 'recebidas', '-', '{"n":9}') on conflict (escritorio_id, conexao_id, capacidade, alvo) do update set cursor = excluded.cursor`
      // Repetir sem dizer o ambiente não troca o que está ligado.
      expect(await x.c.habilitar(admin, { conector: 'pago', ambiente: 'producao', aceita_termo: true })).toMatchObject({ id: h.id, ambiente: 'producao' })
      expect(await a.sql`select cursor from conexao_cursor where conexao_id = ${h.id}`).toEqual([{ cursor: {} }])
      expect(await x.c.habilitar(admin, { conector: 'pago', aceita_termo: true })).toMatchObject({ ambiente: 'producao' })
      await a.sql`insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, situacao, chave, entrada, versao_adaptador) values (${s.esc}, ${h.id}, 'pago', 'enviar', 'envio', 'ok', 'k-1', '{}', '1')`
      expect(await codigo(x.c.habilitar(admin, { conector: 'pago', ambiente: 'teste', aceita_termo: true }))).toBe('AMBIENTE_EM_USO')
    } finally {
      await x.parar()
    }
  })

  it('a API só inclui documento pelo webhook que o catálogo diz existir, e do que parou só devolve à fila', async () => {
    await comA1(a, s, admin)
    const h = await comPago(a, s, admin)
    const k = await alvoDe(a.sql, s)
    const tentar = (texto: string) => comEscritorio(comPapel(a.sql, PAPEL_ESCRITA), s.esc, (tx) => tx.unsafe(texto)).then((r) => r.count, (e: { code: string }) => e.code)
    const item = (conexao_id: string, capacidade: string, id_externo: string, situacao = 'recebido') => `insert into conexao_item (escritorio_id, conexao_id, capacidade, id_externo, tipo, conteudo_gz, hash_sha256, situacao) values ('${s.esc}', '${conexao_id}', '${capacidade}', '${id_externo}', 'x', 'x', 'x', '${situacao}')`
    // Nota inventada na captura do órgão, ou em outra capacidade do fornecedor: não entra.
    expect(await tentar(item(k.conexao_id, 'documentos', 'falso'))).toBe('42501')
    expect(await tentar(item(h.id, 'consultar', 'falso'))).toBe('42501')
    expect(await tentar(item(h.id, 'recebidas', 'falso', 'processado'))).toBe('42501')
    expect(await tentar(item(h.id, 'recebidas', 'm-1'))).toBe(1)
    expect(await tentar(`update conexao_item set situacao = 'processado'`)).toBe('42501')
    expect(await tentar(`update conexao_item set erro_texto = 'x'`)).toBe('42501')
    await a.sql`update conexao_item set situacao = 'morta' where escritorio_id = ${s.esc}`
    expect(await tentar(`update conexao_item set situacao = 'processado'`)).toBe('42501')
    expect(await tentar(`update conexao_item set situacao = 'recebido', tentativas = 0`)).toBe(1)
  })

  it('reprocessar pede o setor do que parou, e não só a tela de conectores', async () => {
    await comA1(a, s, admin)
    await a.sql`update conexao_cursor set situacao = 'morta', motivo = null where escritorio_id = ${s.esc}`
    const [fiscal] = await a.sql`select conexao_id, capacidade, alvo from conexao_cursor where escritorio_id = ${s.esc} and capacidade = 'leitura'`
    const id = `captura:${fiscal!.conexao_id}:leitura:${fiscal!.alvo}`
    const com = async (usuario: string) => {
      const ctx = await pessoa(a.sql, s.esc, usuario, 'tela')
      ;(ctx.ator as { perfil: { excecoes: object[] } }).perfil.excecoes.push({ tela: 'config.conectores', efeito: 'liberar', nivel_max: 'executar' })
      return a.registro.chamar(ctx, 'rotina.reprocessar', { id })
    }
    expect(await com('u-ana')).toMatchObject({ resultado: 'negado' })
    expect((await a.sql`select situacao from conexao_cursor where escritorio_id = ${s.esc} and capacidade = 'leitura'`)[0]).toEqual({ situacao: 'morta' })
    expect(await com('u-fiscal')).toMatchObject({ resultado: 'ok' })
  })

  it('uma ou duas revogadas, abaixo do alarme da série, também aparecem para o Administrador enquanto dá para desfazer', async () => {
    const c = await comA1(a, s, admin)
    // Como faria quem tomou a API: direto no banco, sem o aviso que a ferramenta manda.
    await comEscritorio(comPapel(a.sql, PAPEL_ESCRITA), s.esc, (tx) => tx`update credencial set situacao = 'revogada', revogada_em = now() where id = ${c.id}`)
    await rondaDoEscritorio(a.c.d, s.esc)
    await rondaDoEscritorio(a.c.d, s.esc)
    expect(await a.sql`select titulo, prioridade from notificacao where escritorio_id = ${s.esc} and id like 'credencial-na-carencia:%'`).toMatchObject([{ prioridade: 'alta', titulo: expect.stringMatching(/^Certificado fora de uso, a apagar em/) }])
  })
})

describe('segunda revisão: o que saiu e o que não saiu', () => {
  const linha = async () => (await a.sql`select id, situacao, pode_ter_saido, erro_codigo from conexao_execucao where escritorio_id = ${s.esc} and tipo = 'envio'`)[0]!

  it('falhar antes de o pedido sair não é dúvida', async () => {
    await comPago(a, s, admin)
    m.limpar()
    const antes = definirConector({ ...pago, capacidades: { ...pago.capacidades, enviar_cego: { ...pago.capacidades.enviar_cego!, executar: () => Promise.reject(new Error('a montagem quebrou')) } as never } })
    const x = await montar(m, { conectores: [antes] })
    try {
      expect(await codigo(x.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'enviar_cego', entrada: { id: 'm1' } }))).not.toBe('passou')
      expect(await linha()).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
      expect(m.pedidos()).toHaveLength(0)
    } finally {
      await x.parar()
    }
  })

  it('em dúvida: dizer que saiu só vale onde há protocolo; esperando há mais de um dia, chama uma pessoa', async () => {
    await comPago(a, s, admin)
    m.estado.responder = () => ({ derrubar: true })
    expect(await codigo(a.c.chamar({ escritorio_id: s.esc, conector: 'pago', capacidade: 'enviar_cego', entrada: { id: 'm1' } }))).toBe('INDISPONIVEL')
    const l = await linha()
    expect(l).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    const id = `envio:${l.id as string}`
    expect(await codigo(a.c.reprocessar(admin, { id, saiu: { protocolo: '1'.repeat(15) } }))).toBe('NAO_SE_APLICA')
    expect(await codigo(a.c.reprocessar(admin, { id, saiu: { protocolo: '1'.repeat(15) }, confirmo_que_nao_saiu: true }))).toBe('ENTRADA_INVALIDA')
    const avisos = () => a.sql`select titulo from notificacao where escritorio_id = ${s.esc} and id = ${`em-duvida:${l.id as string}`}`
    await rondaDoEscritorio(a.c.d, s.esc)
    expect(await avisos()).toHaveLength(0)
    a.relogio.passar(25 * 3600)
    await rondaDoEscritorio(a.c.d, s.esc)
    await rondaDoEscritorio(a.c.d, s.esc)
    expect(await avisos()).toEqual([{ titulo: 'Envio sem confirmação há mais de um dia' }])
  })
})
