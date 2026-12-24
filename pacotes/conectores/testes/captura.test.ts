import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, type ContextoExec } from '@heild/processos'
import { alvoDe, comA1, cursor, montar, mundo, pessoa, respostaJson, semear, type Ambiente, type Mundo, type Semente } from './ambiente.ts'

let m: Mundo
let a: Ambiente
let s: Semente
let admin: ContextoExec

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
  m.limpar()
})

/** Um órgão com `total` documentos, `por` por página. */
const fila = (total: number, por = 2, corpo: (n: number) => string = (n) => `doc ${n}`) => (p: { caminho: string }) => {
  const de = Number(new URL(p.caminho, 'https://x').searchParams.get('de'))
  const docs = Array.from({ length: Math.min(por, Math.max(total - de, 0)) }, (_, i) => ({ n: de + i + 1, corpo: corpo(de + i + 1) }))
  const ultimo = de + docs.length
  return respostaJson({ docs, ultimo, ha_mais: ultimo < total, ...(ultimo >= total ? { espera: 3600 } : {}) })
}
const itens = (esc = s.esc) => a.sql`select id_externo, situacao, ref, tentativas, erro_codigo from conexao_item where escritorio_id = ${esc} order by ordem`

describe('cursor', () => {
  it('lê páginas, grava bruto e cursor juntos, e a rodada seguinte retoma de onde parou', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = fila(9)
    // Teto de 3 páginas por rodada: continua um minuto depois.
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', paginas: 3, novos: 6, repetidos: 0 })
    expect((await cursor(a.sql, k)).cursor).toEqual({ n: 6 })
    expect((await cursor(a.sql, k)).nao_antes_de).toBeNull()
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', paginas: 2, novos: 3 })
    expect((await itens()).map((i) => i.id_externo)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    expect(m.pedidos().map((p) => new URL(p.caminho, 'https://x').searchParams.get('de'))).toEqual(['0', '2', '4', '6', '8'])
    expect(m.pedidos()[0]!.certificado).toContain(s.cnpj)
  })

  it('cai no meio: a página gravada fica, a que falhou é pedida de novo, nada se perde nem duplica', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    const boa = fila(5)
    m.estado.responder = (p) => (p.caminho.includes('de=2') ? { derrubar: true } : boa(p))
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'falhou', paginas: 1, novos: 2, codigo: 'INDISPONIVEL' })
    expect((await cursor(a.sql, k)).cursor).toEqual({ n: 2 })
    m.estado.responder = boa
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', novos: 3, repetidos: 0 })
    expect(await itens()).toHaveLength(5)
  })

  it('lote vazio e documento repetido não criam nada', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => respostaJson({ docs: [], ultimo: 0, ha_mais: false })
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'ok', novos: 0, repetidos: 0 })
    m.estado.responder = () => respostaJson({ docs: [{ n: 1, corpo: 'a' }, { n: 1, corpo: 'a' }], ultimo: 1, ha_mais: false })
    expect(await a.c.capturar(k)).toMatchObject({ novos: 1, repetidos: 1 })
    expect(await a.c.capturar(k)).toMatchObject({ novos: 0, repetidos: 2 })
    expect(await itens()).toHaveLength(1)
  })

  it('a fonte diz que ainda não publicou: rodada boa e vazia, cursor parado, sem retentativa nem alerta', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => ({ status: 425 })
    for (let i = 0; i < 7; i++) {
      const r = await a.c.capturar(k)
      expect(r).toMatchObject({ situacao: 'ok', novos: 0, codigo: 'DADO_NAO_PUBLICADO' })
      // A frequência da captura, e não a espera crescente de falha.
      expect(Math.round((r.proxima_em!.getTime() - a.relogio.agora().getTime()) / 60_000)).toBe(60)
      a.relogio.passar(3601)
    }
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', tentativas: 0, cursor: { n: 0 }, ultima_falha_codigo: null })
    expect(await a.sql`select 1 from notificacao where escritorio_id = ${s.esc} and categoria = 'conectores'`).toHaveLength(0)
    m.estado.responder = fila(1)
    expect(await a.c.capturar(k)).toMatchObject({ novos: 1 })
  })

  it('duas rodadas ao mesmo tempo: uma chama, a outra sai', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    // O órgão só responde à que chamou depois que as outras duas saírem.
    let sairam = 0
    let responder!: () => void
    const segurar = new Promise<void>((ok) => (responder = ok))
    m.estado.responder = (p) => ({ ...fila(1)(p), segurar })
    const rodada = () => a.c.capturar(k).finally(() => ++sairam === 2 && responder())
    const r = await Promise.all([rodada(), rodada(), rodada()])
    expect(r.map((x) => x.situacao).sort()).toEqual(['ocupada', 'ocupada', 'ok'])
    expect(m.pedidos()).toHaveLength(1)
  })

  it('quem perdeu a posse não grava o que leu', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    // Com o pedido já no órgão, e antes de ele responder, outro fica com a posse.
    m.estado.responder = (p) => ({ ...fila(1)(p), segurar: a.sql`update conexao_cursor set execucao_id = 'outra' where escritorio_id = ${s.esc}`.execute() })
    const lenta = a.c.capturar(k)
    expect((await lenta).situacao).toBe('ocupada')
    expect(await itens()).toHaveLength(0)
    expect((await cursor(a.sql, k)).execucao_id).toBe('outra')
  })
})

describe('esperas e fila morta', () => {
  it('erro passageiro espera 1 min, 5 min, 30 min, 2 h e 12 h; depois para, avisa uma vez, sonda por dia e volta sozinho', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => ({ status: 503 })
    const esperas: number[] = []
    for (let i = 0; i < 7; i++) {
      const antes = a.relogio.agora().getTime()
      const r = await a.c.capturar(k)
      esperas.push(Math.round((r.proxima_em!.getTime() - antes) / 60_000))
      expect(r.situacao).toBe(i < 5 ? 'falhou' : 'morta')
      a.relogio.adiantado += r.proxima_em!.getTime() - antes
    }
    expect(esperas).toEqual([1, 5, 30, 120, 720, 1440, 1440])
    const avisos = await a.sql`select id from notificacao where escritorio_id = ${s.esc} and categoria = 'conectores'`
    expect(avisos.filter((x) => x.id.startsWith('fila-morta'))).toHaveLength(1)
    expect(avisos.filter((x) => x.id.startsWith('conector-falhou'))).toHaveLength(1)
    expect((await a.c.parados(admin))[0]).toMatchObject({ tipo: 'captura', cliente_id: s.cliente, codigo: 'INDISPONIVEL' })
    const conexao = async () => (await a.sql`select situacao, falhas_seguidas from conexao where escritorio_id = ${s.esc}`)[0]
    expect(await conexao()).toMatchObject({ situacao: 'erro_fornecedor', falhas_seguidas: 7 })
    m.estado.responder = fila(1)
    expect((await a.c.capturar(k)).situacao).toBe('ok')
    expect(await conexao()).toMatchObject({ situacao: 'ativa', falhas_seguidas: 0 })
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'ativo', tentativas: 0 })
    expect(await a.c.parados(admin)).toEqual([])
  })

  it('limite do órgão espera sem gastar tentativa, e nem o pedido da pessoa consulta antes', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => ({ status: 429 })
    const r = await a.c.capturar(k)
    expect(r).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    expect((await cursor(a.sql, k)).tentativas).toBe(0)
    m.estado.responder = fila(1)
    a.relogio.passar(3000)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO', proxima_em: r.proxima_em })
    expect(m.pedidos()).toHaveLength(1)
    a.relogio.passar(700)
    expect((await a.c.capturar(k)).situacao).toBe('ok')
    // O "nada novo" também pede para esperar.
    expect((await a.c.capturar(k)).situacao).toBe('esperando')
    expect(m.pedidos()).toHaveLength(2)
  })

  it('resposta fora do formato não repete: para na hora e avisa', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = () => respostaJson({ documentos: [] })
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'morta', codigo: 'ESQUEMA_EXTERNO' })
    m.estado.responder = () => ({ corpo: '<html>manutenção</html>' })
    a.relogio.passar(90_000)
    expect(await a.c.capturar(k)).toMatchObject({ situacao: 'morta', codigo: 'ESQUEMA_EXTERNO' })
  })
})

describe('credencial', () => {
  it('vencida ou recusada para só aquele cliente; a nova religa do mesmo ponto', async () => {
    await a.sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Dois', 'ativo', '2024-01-01', 'simples')`
    await comA1(a, s, admin, { ate: new Date(Date.now() + 10 * 86_400_000) })
    await comA1(a, s, admin, { cliente_id: 'c-2', cnpj: '11222333000181' })
    const [k1, k2] = [await alvoDe(a.sql, s), await alvoDe(a.sql, s, 'c-2')]
    m.estado.responder = fila(2)
    await a.c.capturar(k1)
    a.relogio.passar(11 * 86_400)
    expect(await a.c.capturar(k1)).toMatchObject({ situacao: 'pausada', codigo: 'CREDENCIAL' })
    expect((await a.c.capturar(k2)).situacao).toBe('ok')
    expect(await cursor(a.sql, k1)).toMatchObject({ situacao: 'pausado', motivo: 'credencial', cursor: { n: 2 } })
    expect((await a.sql`select situacao from conexao where escritorio_id = ${s.esc}`)[0]!.situacao).toBe('ativa')
    await comA1(a, s, admin)
    expect(await cursor(a.sql, k1)).toMatchObject({ situacao: 'ativo', motivo: null, cursor: { n: 2 } })
    m.estado.responder = fila(3)
    expect(await a.c.capturar(k1)).toMatchObject({ situacao: 'ok', novos: 1 })
    m.estado.responder = () => ({ status: 401 })
    a.relogio.passar(4000)
    expect((await a.c.capturar(k2)).situacao).toBe('pausada')
  })

  it('termo sem o serviço de captura não liga nada', async () => {
    const c = await comA1(a, s, admin, { ligar: false })
    await a.c.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['emissao'], termo_versao: 'v1' })
    expect(await a.c.ligarPelaCredencial(s.esc, c.id)).toBe(0)
    expect(await a.sql`select 1 from conexao_cursor where escritorio_id = ${s.esc}`).toHaveLength(0)
  })

  it('o que a pessoa desligou continua desligado quando o certificado é trocado', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    await comEscritorio(a.sql, s.esc, (tx) => a.c.definirCaptura(tx, { escritorio_id: s.esc, cliente_id: s.cliente, conector: 'orgao', capacidade: 'documentos', ativa: false }))
    await comA1(a, s, admin)
    expect(await cursor(a.sql, k)).toMatchObject({ situacao: 'pausado', motivo: 'escritorio' })
    expect((await a.c.capturar(k)).situacao).toBe('pausada')
    expect(m.pedidos()).toHaveLength(0)
  })
})

describe('processamento', () => {
  it('um item que falha não leva os outros; espera, para na fila morta e volta pela mão de uma pessoa', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    let mau = 'quebra'
    m.estado.responder = fila(3, 3, (n) => (n === 2 ? mau : `doc ${n}`))
    await a.c.capturar(k)
    expect(await a.c.processar(k)).toMatchObject({ processados: 2, novos: 2, falhas: 1, mortas: 0 })
    expect((await itens()).map((i) => i.situacao)).toEqual(['processado', 'recebido', 'processado'])
    // Antes da hora, nada a fazer.
    expect(await a.c.processar(k)).toMatchObject({ processados: 0, falhas: 0 })
    for (let i = 0; i < 5; i++) {
      a.relogio.passar(13 * 3600)
      await a.c.processar(k)
    }
    expect((await itens())[1]).toMatchObject({ situacao: 'morta', tentativas: 6 })
    const [p] = await a.c.parados(admin)
    expect(p).toMatchObject({ tipo: 'documento' })
    await a.c.reprocessar(admin, { id: p!.id })
    expect((await itens())[1]).toMatchObject({ situacao: 'recebido', tentativas: 0 })
    expect(await a.sql`select 1 from evento where escritorio_id = ${s.esc} and nome = 'teste.documento'`).toHaveLength(2)
    mau = 'x'
  })

  it('documento fora do formato vai direto à fila morta, e rodar de novo não duplica evento', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = fila(3, 3, (n) => ['bom', 'invalido', 'igual'][n - 1]!)
    await a.c.capturar(k)
    expect(await a.c.processar(k)).toMatchObject({ novos: 1, duplicados: 1, falhas: 1, mortas: 1 })
    await a.c.processar(k)
    expect(await a.sql`select 1 from evento where escritorio_id = ${s.esc} and nome = 'teste.documento'`).toHaveLength(2)
    expect((await a.sql`select texto from evento where escritorio_id = ${s.esc} and nome = 'teste.lote'`).map((e) => e.texto)).toEqual(['2 documentos'])
  })

  it('lotes: processa em pedaços e avisa que resta', async () => {
    await comA1(a, s, admin)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = fila(12, 5)
    await a.c.capturar(k)
    expect(await a.c.processar(k, { limite: 5 })).toMatchObject({ processados: 5, resta: true })
    const dois = await Promise.all([a.c.processar(k, { limite: 5 }), a.c.processar(k, { limite: 5 })])
    await a.c.processar(k)
    expect(dois.reduce((n, r) => n + r.processados, 0)).toBeGreaterThan(0)
    expect((await itens()).every((i) => i.situacao === 'processado' && i.tentativas === 1)).toBe(true)
  })
})

describe('entre escritórios', () => {
  it('cada um só alcança o seu cursor, seus itens e sua fila morta', async () => {
    const outro = await semear(a.sql)
    const admin2 = await pessoa(a.sql, outro.esc, 'u-admin', 'tela')
    await comA1(a, s, admin)
    await comA1(a, outro, admin2)
    const k = await alvoDe(a.sql, s)
    m.estado.responder = fila(2)
    expect((await a.c.capturar({ ...k, escritorio_id: outro.esc })).situacao).toBe('ocupada')
    await a.c.capturar(k)
    expect(await a.c.processar({ ...k, escritorio_id: outro.esc })).toMatchObject({ processados: 0 })
    expect(await itens(outro.esc)).toHaveLength(0)
    await a.sql`update conexao_item set situacao = 'morta', erro_codigo = 'X', erro_texto = 'x' where escritorio_id = ${s.esc}`
    expect(await a.c.parados(admin2)).toEqual([])
    const [p] = await a.c.parados(admin)
    await expect(a.c.reprocessar(admin2, { id: p!.id })).rejects.toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    expect(JSON.stringify(await a.c.ver(admin2))).not.toContain(k.conexao_id)
    await expect(a.c.configurar(admin2, { conector: 'orgao', conexao_id: k.conexao_id, configuracao: {} })).rejects.toMatchObject({ codigo: 'NAO_ENCONTRADO' })
  })
})
