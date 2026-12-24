import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { KMSClient } from '@aws-sdk/client-kms'
import forge from 'node-forge'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SignedXml } from 'xml-crypto'
import { chavesDoSelo, colunasDaDecisao, comEscritorio, comPapel, exigirChavesDoSelo, hashDe, PAPEL_COFRE, PAPEL_DEPOSITO, PAPEL_ESCRITA, PAPEL_WORKER, seloConfere, seloDaApi, type ChavesDoSelo, type ContextoExec, type DecisaoDoCartao, type Sql } from '@heild/processos'
import { atenderUso, avisarNaCarencia, chamadorDoToken, CHAMADORES, Cofre, cofreDoAmbiente, CofreRemoto, conferirTokens, errosDaPolitica, GuardaMemoria, GuardaPasta, KmsAws, KmsLocal, AdministracaoAws, redeDoAmbiente, type ErroCofre, type EventoNfe, type PedidoUso } from '../src/index.ts'
import { cifrar, decifrar } from '../src/envelope.ts'
import { examinarPfx } from '../src/pfx-exame.ts'
import { abrirPfx } from '../src/pfx.ts'
import { gerarA1, servidorHttps } from './a1.ts'
import { adulterarCartao, cartao, conectarTeste, doCliente, montarCofre, pessoa, POLITICAS, semear, URL_COFRE, type Semente } from './ambiente.ts'

/** Cada `describe` é um achado da revisão de segurança (tabela em docs/backend/entregas/BE-E4A.md). */
const sql = conectarTeste()
let s: Semente
let admin: ContextoExec
let sefaz: Awaited<ReturnType<typeof servidorHttps>>
let asaas: Awaited<ReturnType<typeof servidorHttps>>
const CHAVE = `3525${'0'.repeat(38)}12`

beforeAll(async () => {
  sefaz = await servidorHttps(['www1.nfe.fazenda.gov.br', 'hom1.nfe.fazenda.gov.br'], (p) => (p.caminho.startsWith('/item/502/') ? { status: 502 } : p.caminho.startsWith('/item/derruba/') ? { derrubar: true } : { corpo: 'ok' }), { mtls: true })
  asaas = await servidorHttps(['api.asaas.com', 'auth.asaas.com'], (p) => (p.caminho === '/token-recusado' ? { status: 401, corpo: '{}' } : { corpo: 'ok' }))
})
afterAll(async () => {
  await Promise.all([sefaz.fechar(), asaas.fechar()])
  await sql.end()
})
beforeEach(async () => {
  s = await semear(sql)
  admin = await pessoa(sql, s.esc, 'u-admin', 'tela')
})

const daquiA = (dias: number) => new Date(Date.now() + dias * 86_400_000)
const rede = { resolver: (h: string) => sefaz.resolver(h) ?? asaas.resolver(h) }
const montar = (o: Parameters<typeof montarCofre>[1] = {}, banco: Sql = sql) => montarCofre(banco, { rede, ...o })
type Montado = ReturnType<typeof montar>
const TODOS = ['captura', 'manifestacao_ciencia', 'manifestacao_conclusiva'] as const
async function a1Ativo(m: Montado, o: Parameters<typeof gerarA1>[0] = { cnpj: s.cnpj }) {
  const a1 = gerarA1(o)
  const c = await m.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })
  await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: [...TODOS], termo_versao: 'v1' })
  return c.id
}
async function tokenAtivo(m: Montado, destino = 'asaas') {
  const c = await m.cofre.depositar(admin, { tipo: 'token_api', destino, campos: { token: 'chave-muito-secreta-123', client_id: 'cid', client_secret: 'segredo-do-cliente', refresh_token: 'antigo-abcdefgh' } })
  await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['cobranca'], termo_versao: 'v1' })
  return c.id
}
const naSefaz = (credencial_id: string, o: Partial<PedidoUso> = {}, url = 'https://www1.nfe.fazenda.gov.br/ws'): PedidoUso => ({ escritorio_id: s.esc, credencial_id, conector: 'dfe', capacidade: 'nfe.distribuir', conexao_id: `cx-${o.conector ?? 'dfe'}`, cliente_id: s.cliente, uso: { tipo: 'https', pedido: { metodo: 'GET', url } }, ...o })
const noAsaas = (credencial_id: string, capacidade = 'bearer', o: Partial<PedidoUso> = {}): PedidoUso => ({ escritorio_id: s.esc, credencial_id, conector: 'asaas', capacidade, conexao_id: `cx-${o.conector ?? 'asaas'}`, cliente_id: null, uso: { tipo: 'https', pedido: { metodo: 'POST', url: 'https://api.asaas.com/eco' } }, ...o })
const assinar = (credencial_id: string, capacidade: string, evento: Partial<EventoNfe>, o: Partial<PedidoUso> = {}): PedidoUso => ({ escritorio_id: s.esc, credencial_id, conector: 'dfe', capacidade, conexao_id: 'cx-dfe', cliente_id: s.cliente, uso: { tipo: 'assinar_evento_nfe', evento: { nome: 'ciencia', chave: CHAVE, justificativa: null, ...evento } }, ...o })
const uso = (credencial_id: string, o: { capacidade?: string; cartao_id?: string } = {}) => ({ escritorio_id: s.esc, credencial_id, conector: 'dfe', capacidade: 'nfe.distribuir', ...o })
const codigo = (p: Promise<unknown>) => p.then(() => 'passou', (e) => (e as ErroCofre).codigo)
const usosDe = (credencial_id: string) => comEscritorio(sql, s.esc, (tx) => tx`select situacao, codigo, host, metodo, status_http, chamador, capacidade, cartao_id from credencial_uso where credencial_id = ${credencial_id} order by ordem`)

describe('1. quem tem o token não usa o certificado como quer', () => {
  it('monta e assina só o evento que a capacidade declara, com o CNPJ do cadastro e o relógio do cofre', async () => {
    const agora = new Date()
    const m = montar({ agora: () => agora })
    const id = await a1Ativo(m)
    const emBrasilia = `${new Date(agora.getTime() - 3 * 3_600_000).toISOString().slice(0, 19)}-03:00`
    const { xml } = (await m.usar(assinar(id, 'nfe.ciencia', {}))) as unknown as { xml: string }
    expect(xml).toContain(`<infEvento Id="ID210210${CHAVE}01"><cOrgao>91</cOrgao><tpAmb>1</tpAmb><CNPJ>${s.cnpj}</CNPJ><chNFe>${CHAVE}</chNFe><dhEvento>${emBrasilia}</dhEvento><tpEvento>210210</tpEvento>`)
    const cert = /<X509Certificate>([^<]+)</.exec(xml)![1]!
    const conferir = new SignedXml({ publicCert: `-----BEGIN CERTIFICATE-----\n${cert.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----` })
    conferir.loadSignature(/<Signature.*<\/Signature>/s.exec(xml)![0])
    expect(conferir.checkSignature(xml)).toBe(true)
    // A capacidade da ciência não assina conclusiva; a de captura não assina nada; e nada fora do leiaute passa.
    expect(await codigo(m.usar(assinar(id, 'nfe.ciencia', { nome: 'confirmada' })))).toBe('SERVICO_NAO_AUTORIZADO')
    expect(await codigo(m.usar(assinar(id, 'nfe.distribuir', {})))).toBe('SERVICO_NAO_AUTORIZADO')
    expect(await codigo(m.usar(assinar(id, 'nfe.ciencia', { chave: `${CHAVE.slice(0, 43)}<` })))).toBe('CREDENCIAL_INCOMPATIVEL')
  })

  it('conclusiva só com o cartão certo, conferido no banco: ferramenta, dados, pessoa e escritório', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const entrada = { nota_id: 'n-1', chave: CHAVE, evento: 'nao_realizada', justificativa: 'Mercadoria <não> entregue & devolvida' }
    const argumentos = { cliente_id: s.cliente, ...entrada }
    const ferramenta = 'notas.manifestar'
    const pedir = (cartao_id: string | null, o: { evento?: Partial<EventoNfe>; entrada?: Record<string, unknown> } = {}) =>
      m.usar(assinar(id, 'nfe.manifestar', { nome: 'nao_realizada', justificativa: entrada.justificativa, ...o.evento }, { cartao_id, entrada: o.entrada ?? entrada })) as Promise<unknown>
    const outro = await semear(sql)
    const bom = await cartao(sql, s.esc, { ferramenta, argumentos })
    const ruins = [
      null,
      await cartao(sql, s.esc, { ferramenta, argumentos, status: 'pendente' }),
      await cartao(sql, s.esc, { ferramenta: 'outra.coisa', argumentos }),
      await cartao(sql, s.esc, { ferramenta, argumentos: { ...argumentos, chave: CHAVE.replace('3525', '3526') } }),
      await cartao(sql, s.esc, { ferramenta, argumentos, decidido_por: 'i-contabil' }),
      await cartao(sql, outro.esc, { ferramenta, argumentos }),
    ]
    for (const c of ruins) expect(await codigo(pedir(c))).toBe('SEM_CARTAO')
    // Com o cartão bom na mão, assinar outra nota, outro evento ou outra justificativa também não.
    expect(await codigo(pedir(bom, { evento: { chave: CHAVE.replace('3525', '3526') } }))).toBe('SEM_CARTAO')
    expect(await codigo(pedir(bom, { evento: { nome: 'confirmada' } }))).toBe('SEM_CARTAO')
    expect(await codigo(pedir(bom, { evento: { justificativa: 'Outra justificativa qualquer' } }))).toBe('SEM_CARTAO')
    expect(await codigo(pedir(bom, { entrada: { ...entrada, nota_id: 'n-2' } }))).toBe('SEM_CARTAO')
    expect(((await pedir(bom)) as { xml: string }).xml).toContain('<xJust>Mercadoria &lt;não&gt; entregue &amp; devolvida</xJust>')
    // A conexão que envia o evento também exige o cartão.
    expect(await codigo(m.usar(naSefaz(id, { capacidade: 'nfe.manifestar' })))).toBe('SEM_CARTAO')
    expect((await usosDe(id)).at(-2)).toMatchObject({ situacao: 'ok', capacidade: 'nfe.manifestar', cartao_id: bom })
  })

  it('perguntar ao órgão dispensa o cartão que vale, mas só sobre um envio deste cliente que pode ter saído; enviar e assinar seguem exigindo, e o termo também', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const entrada = { nota_id: 'n-1', chave: CHAVE, evento: 'confirmada', justificativa: null }
    const vencido = await cartao(sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada }, status: 'pendente' })
    const deOutroAto = await cartao(sql, s.esc, { ferramenta: 'outra.coisa', argumentos: { cliente_id: s.cliente, ...entrada } })
    const perguntar = (cartao_id: string | null, corpo = `<consSitNFe><chNFe>${CHAVE}</chNFe></consSitNFe>`) =>
      codigo(m.usar(naSefaz(id, { capacidade: 'nfe.manifestar', cartao_id, entrada, uso: { tipo: 'https', pedido: { metodo: 'POST', url: 'https://www1.nfe.fazenda.gov.br/consulta', corpo } } })))
    // Nada registrado: nem com o cartão se pergunta.
    expect([await perguntar(null), await perguntar(vencido)]).toEqual(['SEM_CARTAO', 'SEM_CARTAO'])
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, nome, documento, regime, estado_ciclo, estado_ciclo_desde) select escritorio_id, 'c-pergunta', tipo, 'c-pergunta', nome, '22333444000181', regime, estado_ciclo, estado_ciclo_desde from cliente where escritorio_id = ${s.esc} and id = ${s.cliente}`
    const [envio] = await sql`
      insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, situacao, chave, cliente_id, cartao_id, entrada, versao_adaptador, pode_ter_saido)
      values (${s.esc}, 'cx-dfe', 'dfe', 'nfe.manifestar', 'envio', 'em_duvida', ${`${CHAVE}:confirmada`}, 'c-pergunta', ${vencido}, ${sql.json(entrada)}, '1', true) returning id`
    // Registrado, mas de outro cliente; depois, deste cliente e já resolvido.
    expect(await perguntar(null)).toBe('SEM_CARTAO')
    await sql`update conexao_execucao set cliente_id = ${s.cliente}, pode_ter_saido = false where escritorio_id = ${s.esc} and id = ${envio!.id as string}`
    expect(await perguntar(null)).toBe('SEM_CARTAO')
    await sql`update conexao_execucao set pode_ter_saido = true where escritorio_id = ${s.esc} and id = ${envio!.id as string}`
    expect([await perguntar(null), await perguntar(vencido), await perguntar(deOutroAto)]).toEqual(['passou', 'passou', 'SEM_CARTAO'])
    // O cartão citado é o do envio, deste cliente e desta nota: senão, a resposta boa gastaria o de outro ato.
    const deOutraNota = await cartao(sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada, chave: CHAVE.replace('3525', '3526') } })
    const deOutroCliente = await cartao(sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: 'c-pergunta', ...entrada } })
    for (const c of [deOutraNota, deOutroCliente, deOutroAto]) {
      await sql`update conexao_execucao set cartao_id = ${c} where escritorio_id = ${s.esc} and id = ${envio!.id as string}`
      expect(await perguntar(c)).toBe('SEM_CARTAO')
    }
    // Outra nota no corpo, ou a mesma escrita de um jeito que esconda outra.
    const outra = CHAVE.replace('3525', '3526')
    for (const corpo of ['', '<chNFe/>', `<chNFe>${outra}</chNFe>`, `<chNFe>${CHAVE}</chNFe><chNFe>${outra}</chNFe>`, `<!--<chNFe>${CHAVE}</chNFe>--><x:chNFe>${outra}</x:chNFe>`]) expect(await perguntar(null, corpo), corpo).toBe('SEM_CARTAO')
    expect((await usosDe(id)).filter((u) => u.capacidade === 'nfe.manifestar' && u.situacao === 'ok').map((u) => u.cartao_id)).toEqual([null, vencido])
    for (const cartao_id of [null, vencido]) {
      expect(await codigo(m.usar(naSefaz(id, { capacidade: 'nfe.manifestar', cartao_id, entrada })))).toBe('SEM_CARTAO')
      expect(await codigo(m.usar(assinar(id, 'nfe.manifestar', { nome: 'confirmada' }, { cartao_id, entrada })))).toBe('SEM_CARTAO')
    }
    await sql`update credencial set servicos_autorizados = '{captura}' where escritorio_id = ${s.esc} and id = ${id}`
    expect(await perguntar(null)).toBe('SERVICO_NAO_AUTORIZADO')
  })

  it('a política não deixa a pergunta ser também o ato, nem dispensar cartão que não existe', () => {
    const pedido = { metodo: 'POST' as const, url: 'https://www1.nfe.fazenda.gov.br/ws', autenticacao: [{ forma: 'mtls' as const }] }
    const so_pergunta = { elemento: 'chNFe', campo: 'chave' }
    const erros = (pedidos: object[], comCartao = true) => errosDaPolitica('x', { hosts: ['www1.nfe.fazenda.gov.br'], capacidades: { c: { servico: 'captura', tipos: ['a1_cliente'], pedidos, ...(comCartao ? { cartao: { ferramenta: 'notas.manifestar' } } : {}) } } } as never)
    expect(erros([pedido, { ...pedido, url: `${pedido.url}2`, so_pergunta }])).toEqual([])
    expect(erros([pedido, { ...pedido, so_pergunta }])).toEqual([expect.stringContaining('como pergunta e como ato')])
    expect(erros([{ ...pedido, so_pergunta }], false)).toEqual([expect.stringContaining('dispensa o cartão')])
    for (const ruim of [{ elemento: 'ch|NFe', campo: 'chave' }, { elemento: 'chNFe', campo: '' }]) expect(erros([{ ...pedido, so_pergunta: ruim }])).toEqual([expect.stringContaining('em que elemento')])
    expect(erros([{ ...pedido, metodo: 'GET', so_pergunta }])).toEqual([expect.stringContaining('em que elemento')])
  })

  it('método, caminho e parâmetros são os declarados; o trecho variável não vira outro caminho', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const item = (url: string, metodo: 'GET' | 'POST' = 'GET') => codigo(m.usar(naSefaz(id, { capacidade: 'nfe.item', uso: { tipo: 'https', pedido: { metodo, url: `https://www1.nfe.fazenda.gov.br${url}` } } })))
    expect(await item('/item/15/xml')).toBe('passou')
    expect(await item('/item/15/xml?lote=true')).toBe('passou')
    for (const url of ['/item/15', '/item/15/xml/mais', '/item/a/b/xml', '/item/a%2Fb/xml', '/item/a%5cb/xml', '/item/../ws', '/item//xml', '/item/15/xml?lote=1&outro=2', '/ws']) expect(await item(url), url).toBe('HOST_NAO_PERMITIDO')
    expect(await item('/item/15/xml', 'POST')).toBe('HOST_NAO_PERMITIDO')
    expect(await codigo(m.usar(naSefaz(id, { uso: { tipo: 'https', pedido: { metodo: 'GET', url: 'https://www1.nfe.fazenda.gov.br/ws', cabecalhos: { Host: 'outro.exemplo' } } } })))).not.toBe('passou')
  })

  it('cada processo tem o seu token e a sua política: a API não assina nem se identifica como o cliente', async () => {
    const m = montar()
    const [a1, tk] = [await a1Ativo(m), await tokenAtivo(m)]
    const tokens = { worker: 'w'.repeat(40), api: 'a'.repeat(40) }
    expect(chamadorDoToken(`Bearer ${tokens.worker}`, tokens)).toBe(CHAMADORES.worker)
    expect(chamadorDoToken(`Bearer ${tokens.api}`, tokens)).toBe(CHAMADORES.api)
    expect(chamadorDoToken('Bearer outro', tokens)).toBeNull()
    expect(() => conferirTokens({ worker: 'curto' })).toThrow(/32/)
    expect(() => conferirTokens({})).toThrow(/32/)
    expect(() => conferirTokens({ worker: tokens.api, api: tokens.api })).toThrow(/diferentes/)
    const api = (p: PedidoUso) => codigo(m.cofre.usar(p, CHAMADORES.api))
    expect(await api(naSefaz(a1))).toBe('CHAMADOR_NAO_AUTORIZADO')
    expect(await api(assinar(a1, 'nfe.ciencia', {}))).toBe('CHAMADOR_NAO_AUTORIZADO')
    expect(await api(noAsaas(tk))).toBe('passou')
    expect((await usosDe(a1)).map((u) => [u.situacao, u.chamador])).toEqual([['negado', 'api'], ['negado', 'api']])
    // O fio não aceita mais serviço nem forma de autenticação vindos de quem pede.
    for (const extra of [{ servico: 'cobranca' }, { uso: { tipo: 'https', pedido: { metodo: 'POST', url: 'https://api.asaas.com/eco' }, autenticacao: [{ forma: 'bearer' }] } }, { uso: { tipo: 'assinar_xml', xml: '<a/>', id: 'x' } }]) expect((await atenderUso(m.cofre, { ...noAsaas(tk), ...extra }, CHAMADORES.worker)).status).toBe(400)
  })

  it('política torta não sobe', () => {
    const com = (capacidade: object, hosts = ['a.exemplo']) => () => montar({ politicas: new Map([['x', { hosts, capacidades: { y: { servico: 'captura', tipos: ['a1_cliente'], pedidos: [], ...capacidade } as never } }]]) })
    expect(com({})).not.toThrow()
    expect(com({ pedidos: [{ metodo: 'GET', url: 'https://b.exemplo/', autenticacao: [{ forma: 'mtls' }] }] })).toThrow(/hosts/)
    expect(com({ pedidos: [{ metodo: 'GET', url: 'https://a.exemplo/', autenticacao: [] }] })).toThrow(/autenticação/)
    expect(com({ tipos: ['token_api'], pedidos: [{ metodo: 'GET', url: 'https://a.exemplo/', autenticacao: [{ forma: 'oauth2_cliente', url_token: 'https://b.exemplo/t' }] }] })).toThrow(/token/)
    expect(com({ assina: { evento_nfe: ['confirmada'] } })).toThrow(/cartão/)
  })
})

describe('2. arquivo feito para travar o cofre', () => {
  const senha = 'x'.repeat(20)
  /** Troca o número de iterações de um .pfx pronto: a senha deixa de conferir, mas o custo é cobrado antes. */
  const comIteracoes = (pfx: Buffer, n: number) => {
    const andar = (no: any, antes: any = null): any => {
      if (typeof no.value === 'string') {
        if (no.type === forge.asn1.Type.INTEGER && antes?.type === forge.asn1.Type.OCTETSTRING) no.value = forge.asn1.integerToDer(n).getBytes()
        else if (no.type === forge.asn1.Type.OCTETSTRING && no.value.startsWith('\x30')) {
          try {
            no.value = forge.asn1.toDer(andar(forge.asn1.fromDer(no.value))).getBytes()
          } catch {
            // Não era outra estrutura.
          }
        }
      } else no.value.reduce((a: any, f: any) => (andar(f, a), f), null)
      return no
    }
    return Buffer.from(forge.asn1.toDer(andar(forge.asn1.fromDer(pfx.toString('binary')))).getBytes(), 'binary')
  }

  it('recusa pela estrutura, sem tentar a senha: iterações, derivações e profundidade demais', async () => {
    const bom = gerarA1({ cnpj: s.cnpj, senha })
    expect(examinarPfx(bom.pfx)).toBe('ok')
    expect(examinarPfx(gerarA1({ cnpj: s.cnpj, algoritmo: 'aes256', iteracoes: 10_000 }).pfx)).toBe('ok')
    const caro = comIteracoes(bom.pfx, 50_000_000)
    expect(examinarPfx(caro)).toBe('caro_demais')
    // A frase é a do exame, e não a de quem tentou abrir e estourou o prazo.
    await expect(montar().cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: caro, senha })).rejects.toMatchObject({ codigo: 'PFX_INVALIDO', message: expect.stringContaining('não tem a forma de um certificado A1 comum') })
    const der = (tag: number, ...f: Buffer[]) => {
      const c = Buffer.concat(f)
      return Buffer.concat([Buffer.from([tag, 0x83, c.length >> 16, (c.length >> 8) & 255, c.length & 255]), c])
    }
    const kdf = der(0x30, der(0x04, randomBytes(8)), der(0x02, Buffer.from([0x07, 0xd0])))
    expect(examinarPfx(der(0x30, ...Array.from({ length: 10 }, () => kdf)))).toBe('ok')
    expect(examinarPfx(der(0x30, ...Array.from({ length: 11 }, () => kdf)))).toBe('caro_demais')
    let fundo = der(0x02, Buffer.from([1]))
    for (let i = 0; i < 60; i++) fundo = der(0x30, fundo)
    expect(examinarPfx(fundo)).toBe('caro_demais')
    // O sal em outra marca, e o número maior do que cabe num inteiro comum.
    expect(examinarPfx(der(0x30, der(0x04, randomBytes(8)), der(0x02, Buffer.alloc(20, 0x7f))))).toBe('caro_demais')
    for (const torto of [Buffer.alloc(0), Buffer.from([0x30]), Buffer.from([0x30, 0x85, 1, 1, 1, 1, 1]), randomBytes(200), bom.pfx.subarray(0, 500)]) expect(examinarPfx(torto)).not.toBe('ok')
  })

  it('o que passar do exame ainda tem prazo, e o cofre segue atendendo enquanto isso', async () => {
    const pesado = comIteracoes(gerarA1({ cnpj: s.cnpj, senha }).pfx, 100_000)
    expect(examinarPfx(pesado)).toBe('ok')
    // Com tempo, ele chega ao fim.
    expect(await codigo(abrirPfx(pesado, senha))).toBe('SENHA_INCORRETA')
    // O prazo é um relógio deste processo: só dispara com o laço livre. Aberto aqui, e não na thread, o arquivo
    // chegaria ao fim antes dele. E 1 ms vence sempre antes de uma thread nascer, em qualquer máquina.
    await expect(abrirPfx(pesado, senha, 1)).rejects.toMatchObject({ codigo: 'PFX_INVALIDO', message: expect.stringContaining('demorou demais') })
    // A vaga volta: depois de um que estourou, o próximo abre.
    const bom = gerarA1({ cnpj: s.cnpj, senha })
    const abertos = await Promise.all(Array.from({ length: 5 }, () => abrirPfx(bom.pfx, senha)))
    expect(abertos.map(([a]) => a!.dados.titular_documento)).toEqual(Array(5).fill(s.cnpj))
  })

  it('com a fila cheia responde na hora que tente depois', async () => {
    const bom = gerarA1({ cnpj: s.cnpj, senha })
    const r = await Promise.all(Array.from({ length: 30 }, () => codigo(abrirPfx(bom.pfx, senha))))
    expect(r.filter((c) => c === 'COFRE_INDISPONIVEL')).toHaveLength(8)
    expect(r.filter((c) => c === 'passou')).toHaveLength(22)
  }, 30_000)
})

describe('3. a trilha vem antes do uso', () => {
  /** Faz o banco recusar a gravação da trilha deste escritório, num dos dois momentos. */
  async function comTrilhaQuebrada<T>(tabela: 'credencial_uso' | 'evento', f: () => Promise<T>): Promise<T> {
    const nome = `quebra_${s.esc.replaceAll('-', '_')}`
    await sql.unsafe(`create function ${nome}() returns trigger language plpgsql as $$ begin if new.escritorio_id = '${s.esc}' then raise exception 'disco cheio'; end if; return new; end $$; create trigger ${nome} before insert on ${tabela} for each row execute function ${nome}()`)
    try {
      return await f()
    } finally {
      await sql.unsafe(`drop trigger ${nome} on ${tabela}; drop function ${nome}()`)
    }
  }

  it('sem conseguir anotar o começo, nada sai', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const antes = sefaz.recebidos.length
    expect(await comTrilhaQuebrada('credencial_uso', () => codigo(m.usar(naSefaz(id))))).toBe('COFRE_INDISPONIVEL')
    expect(sefaz.recebidos.length).toBe(antes)
  })

  it('o desfecho que não gravou não desfaz a resposta: avisa, e a faxina fecha como "sem desfecho"', async () => {
    let agora = new Date()
    const perdidos: object[] = []
    const m = montar({ agora: () => agora, aoPerderTrilha: (d) => void perdidos.push(d) })
    const id = await a1Ativo(m)
    expect(await comTrilhaQuebrada('evento', () => codigo(m.usar(naSefaz(id))))).toBe('passou')
    expect(perdidos).toEqual([{ escritorio_id: s.esc, credencial_id: id, conector: 'dfe' }])
    expect(await usosDe(id)).toMatchObject([{ situacao: 'iniciado', host: 'www1.nfe.fazenda.gov.br', metodo: 'GET' }])
    await m.cofre.fecharPendentes()
    expect(await usosDe(id)).toMatchObject([{ situacao: 'iniciado' }])
    agora = new Date(Date.now() + 11 * 60_000)
    expect(await m.cofre.fecharPendentes()).toBeGreaterThanOrEqual(1)
    expect(await usosDe(id)).toMatchObject([{ situacao: 'sem_desfecho', codigo: 'SEM_DESFECHO' }])
    const [ev] = await comEscritorio(sql, s.esc, (tx) => tx`select texto, resultado, argumentos_resumo from evento where nome = 'credencial.usar'`)
    expect(ev).toMatchObject({ resultado: 'erro', argumentos_resumo: { codigo: 'SEM_DESFECHO', host: 'www1.nfe.fazenda.gov.br', por: 'worker' } })
    // Fechado, ninguém reescreve, nem a API.
    // Nem a API nem o worker mudam o registro de uso.
    for (const papel of [PAPEL_ESCRITA, PAPEL_WORKER]) await expect(comEscritorio(comPapel(sql, papel), s.esc, (tx) => tx`update credencial_uso set situacao = 'ok' where credencial_id = ${id} returning 1`)).rejects.toThrow(/permission denied/)
  })

  it('no erro ficam o endereço, o método e o status que o outro lado deu', async () => {
    const m = montar()
    const [a1, tk] = [await a1Ativo(m), await tokenAtivo(m)]
    const item = (n: string) => m.usar(naSefaz(a1, { capacidade: 'nfe.item' }, `https://www1.nfe.fazenda.gov.br/item/${n}/xml`))
    await item('502')
    expect(await codigo(item('derruba'))).toBe('FALHA_DE_REDE')
    expect(await codigo(m.usar(noAsaas(tk, 'renovacao_recusada')))).toBe('CREDENCIAL_RECUSADA')
    expect(await usosDe(a1)).toMatchObject([{ situacao: 'ok', status_http: 502 }, { situacao: 'erro', codigo: 'FALHA_DE_REDE', host: 'www1.nfe.fazenda.gov.br', metodo: 'GET' }])
    expect(await usosDe(tk)).toMatchObject([{ situacao: 'erro', codigo: 'CREDENCIAL_RECUSADA', status_http: 401, host: 'api.asaas.com', metodo: 'POST' }])
    const { usos } = await m.credenciais.usos(admin, a1, { limite: 1 })
    expect(usos).toMatchObject([{ resultado: 'erro', codigo: 'FALHA_DE_REDE', processo: 'worker' }])
  })
})

describe('5. a chave de um fornecedor não vai para outro', () => {
  it('nem com o mesmo host e o mesmo serviço, nem escolhida pelo id', async () => {
    const m = montar()
    const id = await tokenAtivo(m)
    expect(await codigo(m.usar(noAsaas(id, 'bearer', { conector: 'outro' })))).toBe('CREDENCIAL_INCOMPATIVEL')
    await comEscritorio(sql, s.esc, async (tx) => {
      expect(await m.credenciais.escolher(tx, { tipos: ['token_api'], cliente_id: null, credencial_id: id, destino: 'outro' })).toBeNull()
      expect((await m.credenciais.escolher(tx, { tipos: ['token_api'], cliente_id: null, credencial_id: id, destino: 'asaas' }))!.id).toBe(id)
    })
  })
})

describe('7. enviar pede a mesma permissão que vincular', () => {
  it('colaborador sem a tela não envia; com ela, só dos clientes da carteira dele', async () => {
    const m = montar()
    const l = await semear(sql, { carteira_ligada: true })
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${l.esc}, 'c-2', 'pj', '002', ${l.cnpj.replace('0001', '0002')}, 'Outra', 'ativo', '2024-01-01', 'presumido')`
    await sql`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${l.esc}, 'u-ana', 'c-1')`
    const ana = await pessoa(sql, l.esc, 'u-ana', 'tela')
    const a1 = gerarA1({ cnpj: l.cnpj })
    const enviar = (ctx: ContextoExec, cliente_id: string) => codigo(m.cofre.depositar(ctx, { tipo: 'a1_cliente', cliente_id, pfx: a1.pfx, senha: a1.senha }))
    expect(await enviar(ana, 'c-1')).toBe('NEGADO')
    ;(ana.ator as { perfil: { excecoes: object[] } }).perfil.excecoes.push({ tela: 'config.conectores', efeito: 'liberar', nivel_max: 'executar' })
    expect(await enviar(ana, 'c-2')).toBe('NEGADO')
    expect(await enviar(ana, 'c-1')).toBe('passou')
    // Quem trabalha por carteira também só vê e só mexe nas dos clientes dele.
    const chefe = await pessoa(sql, l.esc, 'u-admin', 'tela')
    const outro = await m.cofre.depositar(chefe, { tipo: 'a1_cliente', cliente_id: 'c-2', pfx: a1.pfx, senha: a1.senha })
    expect((await m.credenciais.listar(ana, {})).itens.map((c) => c.cliente_id)).toEqual(['c-1'])
    expect(await codigo(m.credenciais.usos(ana, outro.id))).toBe('NAO_ENCONTRADO')
    expect(await codigo(m.credenciais.vincular(ana, { credencial_id: outro.id, servicos_autorizados: ['captura'], termo_versao: 'v1' }))).toBe('NAO_ENCONTRADO')
  })
})

describe('9. as travas de data não dependem do tipo que a conexão devolve', () => {
  it('com datas em texto, como na API, a vencida continua vencida', async () => {
    const texto = { to: 1184, from: [1082, 1114, 1184], serialize: (x: unknown) => (x instanceof Date ? x.toISOString() : String(x)), parse: (x: string) => x }
    const banco = postgres(URL_COFRE, { max: 2, types: { texto } }) as unknown as Sql
    try {
      let agora = new Date()
      const m = montar({ agora: () => agora }, banco)
      const id = await a1Ativo(m)
      expect(await codigo(m.usar(naSefaz(id)))).toBe('passou')
      agora = new Date(Date.now() + 400 * 86_400_000)
      expect(await codigo(m.usar(naSefaz(id)))).toBe('CREDENCIAL_VENCIDA')
      const novo = await comEscritorio(sql, s.esc, (tx) => tx`select id from credencial where id = ${id}`)
      expect(await codigo(m.credenciais.vincular(admin, { credencial_id: novo[0]!.id, servicos_autorizados: ['captura'], termo_versao: 'v2' }))).toBe('CREDENCIAL_VENCIDA')
      expect(await m.rotina.rondaDeValidade(s.esc)).toEqual({ vencidas: 1, avisos: 0 })
    } finally {
      await banco.end()
    }
  })
})

describe('11. o que o cliente aceitou é o teto', () => {
  it('a equipe restringe, não amplia, nem trocando o certificado; o cliente amplia', async () => {
    const m = montar()
    const dono = doCliente(s)
    const enviar = async (ctx: ContextoExec) => {
      const a1 = gerarA1({ cnpj: s.cnpj })
      return (await m.cofre.depositar(ctx, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })).id
    }
    const aceitar = (ctx: ContextoExec, credencial_id: string, servicos: string[], termo_versao = 'v1') => codigo(m.credenciais.vincular(ctx, { credencial_id, servicos_autorizados: servicos as never, termo_versao }))
    const id = await enviar(dono)
    expect(await aceitar(dono, id, ['captura', 'manifestacao_ciencia'])).toBe('passou')
    expect(await aceitar(admin, id, ['captura', 'emissao'])).toBe('TERMO_DO_CLIENTE')
    expect(await aceitar(admin, id, ['captura'], 'v2')).toBe('TERMO_DO_CLIENTE')
    expect(await aceitar(admin, id, ['captura'])).toBe('passou')
    // Restringiu: o teto passa a ser o que ficou, e a troca pela equipe herda.
    const novo = await enviar(admin)
    expect(await aceitar(admin, novo, ['captura', 'emissao'])).toBe('TERMO_DO_CLIENTE')
    expect(await aceitar(admin, novo, ['captura'])).toBe('passou')
    expect(await aceitar(dono, novo, ['captura', 'emissao'])).toBe('passou')
  })
})

describe('12. só certificado da ICP-Brasil, e a troca tem volta', () => {
  it('recusa o certificado feito em casa com o CNPJ certo', async () => {
    const m = montar()
    const falso = gerarA1({ cnpj: s.cnpj, impostor: true })
    const enviar = (a1: ReturnType<typeof gerarA1>, x = m) => codigo(x.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a1.pfx, senha: a1.senha }))
    expect(await enviar(falso)).toBe('CERTIFICADO_NAO_E_ICP')
    expect(m.guarda.objetos.size).toBe(0)
    expect(await enviar(gerarA1({ cnpj: s.cnpj }), montar({ autoridades: [] }))).toBe('CERTIFICADO_NAO_E_ICP')
    expect(await enviar(gerarA1({ cnpj: s.cnpj }))).toBe('passou')
  })

  it('o anterior fica guardado até o novo funcionar, e vincular de novo desfaz a troca', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const velho = await a1Ativo(m)
    const novo = await a1Ativo(m)
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(2)
    await m.credenciais.vincular(admin, { credencial_id: velho, servicos_autorizados: [...TODOS], termo_versao: 'v1' })
    expect(await codigo(m.usar(naSefaz(velho)))).toBe('passou')
    expect(await codigo(m.usar(naSefaz(novo)))).toBe('CREDENCIAL_REVOGADA')
    // HTTP 200 não prova nada: a recusa do certificado vem dentro dele. Só quem leu a resposta confirma.
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(2)
    await m.cofre.confirmar(uso(velho), CHAMADORES.worker)
    agora = daquiA(8)
    await m.cofre.faxina()
    expect([...m.guarda.objetos.keys()]).toEqual([`${s.esc}/${velho}`])
    // Já apagada, a substituída não volta.
    expect(await codigo(m.credenciais.vincular(admin, { credencial_id: novo, servicos_autorizados: [...TODOS], termo_versao: 'v1' }))).toBe('CREDENCIAL_INATIVA')
  })
})

describe('13. cofre mal configurado', () => {
  it('quem usa sobe e responde o que corrigir; a lista de autoridades ilegível é erro no cofre', async () => {
    const uso = noAsaas('x')
    const dizer = (env: object) => cofreDoAmbiente(env as never).usar(uso).then(() => '', (e: ErroCofre) => `${e.codigo}: ${e.message}`)
    expect(await dizer({})).toMatch(/COFRE_INDISPONIVEL.*HEILD_COFRE_URL/)
    expect(await dizer({ HEILD_COFRE_URL: 'http://127.0.0.1:1', HEILD_COFRE_TOKEN: 'curto' })).toMatch(/COFRE_INDISPONIVEL.*32/)
    expect(await dizer({ HEILD_COFRE_URL: 'nada', HEILD_COFRE_TOKEN: 'x'.repeat(40) })).toMatch(/COFRE_INDISPONIVEL.*HEILD_COFRE_URL/)
    expect(await dizer({ HEILD_COFRE_URL: 'http://127.0.0.1:1', HEILD_COFRE_TOKEN: 'x'.repeat(40) })).toMatch(/COFRE_INDISPONIVEL/)
    expect(() => redeDoAmbiente({ HEILD_ICP_CADEIA: '/nao/existe' } as never)).toThrow()
  })
})

describe('14. KMS e simulador', () => {
  it('liga a troca anual antes de usar a chave, zera o que recebe e não pede para apagar chave', async () => {
    const chamadas: string[] = []
    const dek = Buffer.alloc(32, 7)
    const vistos: Uint8Array[] = []
    const srv = http.createServer((req, res) => {
      let t = ''
      req.on('data', (d) => (t += d))
      req.on('end', () => {
        const alvo = String(req.headers['x-amz-target']).split('.')[1]!
        chamadas.push(alvo)
        const ok = (o: object, status = 200) => res.writeHead(status, { 'content-type': 'application/x-amz-json-1.1' }).end(JSON.stringify(o))
        const meta = { KeyMetadata: { KeyId: 'teste', Arn: 'arn:aws:kms:sa-east-1:000000000000:key/teste' } }
        if (alvo === 'DescribeKey') return chamadas.includes('CreateAlias') ? ok(meta) : ok({ __type: 'NotFoundException' }, 400)
        if (alvo === 'CreateKey') return ok(meta)
        if (alvo === 'GenerateDataKey' || alvo === 'Decrypt') return ok({ Plaintext: dek.toString('base64'), CiphertextBlob: 'YQ==' })
        return ok({})
      })
    })
    await new Promise<void>((pronto) => srv.listen(0, '127.0.0.1', pronto))
    const cliente = new KMSClient({ region: 'sa-east-1', endpoint: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, credentials: { accessKeyId: 'teste', secretAccessKey: 'teste' }, maxAttempts: 1 })
    cliente.middlewareStack.add((proximo) => async (a) => {
      const r = await proximo(a)
      const claro = (r.output as { Plaintext?: Uint8Array }).Plaintext
      if (claro) vistos.push(claro)
      return r
    }, { step: 'initialize' })
    try {
      const kms = new KmsAws({ ambiente: 'teste', cliente })
      const c = { escritorio_id: 'esc-1', credencial_id: 'c-1' }
      expect((await decifrar(kms, c, await cifrar(kms, c, Buffer.from('segredo')))).toString()).toBe('segredo')
      expect(chamadas.slice(0, 5)).toEqual(['DescribeKey', 'CreateKey', 'EnableKeyRotation', 'CreateAlias', 'GenerateDataKey'])
      expect(vistos).toHaveLength(2)
      for (const v of vistos) expect(Buffer.from(v).equals(Buffer.alloc(32))).toBe(true)
      expect('destruirChave' in kms).toBe(false)
      await new AdministracaoAws({ ambiente: 'teste', cliente }).destruirChave('esc-1')
      expect(chamadas.at(-1)).toBe('ScheduleKeyDeletion')
    } finally {
      await new Promise((pronto) => srv.close(pronto))
    }
  })

  it('no simulador, host sem endereço falha em vez de sair para a rede', async () => {
    const m = montar({ rede: { resolver: () => undefined as never } })
    expect(await codigo(m.usar(naSefaz(await a1Ativo(m))))).toBe('FALHA_DE_REDE')
  })
})

describe('o segredo não vaza pelos outros caminhos', () => {
  it('nem pelo erro do KMS, nem pela falha da trilha, nem pelo CofreRemoto', async () => {
    const material = 'chave-muito-secreta-123'
    const tudo: string[] = []
    const guardar = (p: Promise<unknown>) => p.then((r) => tudo.push(JSON.stringify(r)), (e) => tudo.push(`${e.stack} ${JSON.stringify(e)} ${JSON.stringify(e.cause ?? null)}`))
    const perdidos: object[] = []
    const bom = montar({ aoPerderTrilha: (d) => void perdidos.push(d) })
    const id = await tokenAtivo(bom)
    // Um KMS que falha citando o material, como biblioteca descuidada faria.
    const kms = new KmsLocal()
    const furado = montar({ guarda: bom.guarda, kms: { nome: 'furado', garantirChave: (e) => kms.garantirChave(e), gerarChaveDeDados: (...a) => kms.gerarChaveDeDados(...a), decifrarChaveDeDados: () => Promise.reject(new Error(`falhou com ${material}`)) } })
    await guardar(furado.usar(noAsaas(id)))
    await guardar(new Cofre({ sql: { begin: () => Promise.reject(new Error(material)) } as never, eventos: null as never, kms, guarda: bom.guarda, politicas: POLITICAS, autoridades: [], aoPerderTrilha: (d) => void perdidos.push(d) }).usar(noAsaas(id), CHAMADORES.worker))
    // Um cofre que responde torto do outro lado do fio.
    const srv = http.createServer((_req, res) => void res.writeHead(500).end(material))
    await new Promise<void>((pronto) => srv.listen(0, '127.0.0.1', pronto))
    const remoto = new CofreRemoto({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, token: material.padEnd(40, 'z') })
    await guardar(remoto.usar(noAsaas(id)))
    tudo.push(JSON.stringify(remoto), JSON.stringify(perdidos))
    await new Promise((pronto) => srv.close(pronto))
    expect(perdidos).toHaveLength(1)
    expect(tudo).toHaveLength(5)
    for (const t of tudo) expect(t).not.toContain(material)
  })
})

describe('segunda revisão: o cartão vale para um ato, uma vez, e só como foi decidido', () => {
  const ferramenta = 'notas.manifestar'
  const par = generateKeyPairSync('ed25519')
  const entrada = { nota_id: 'n-1', chave: CHAVE, evento: 'confirmada', justificativa: null }
  const argumentosDe = (cliente_id: string) => ({ cliente_id, ...entrada })
  const pedir = (m: Montado, id: string, cartao_id: string, o: Partial<PedidoUso> = {}) => codigo(m.usar(assinar(id, 'nfe.manifestar', { nome: 'confirmada' }, { cartao_id, entrada, ...o })))
  const mudar = (id: string, campos: Record<string, unknown>) => adulterarCartao(sql, s.esc, id, campos)

  it('quem decidiu tinha de poder, antes de expirar, numa execução que não foi cancelada', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const argumentos = argumentosDe(s.cliente)
    const novo = (o: Partial<Parameters<typeof cartao>[2]> = {}) => cartao(sql, s.esc, { ferramenta, argumentos, ...o })
    expect(await pedir(m, id, await novo())).toBe('passou')
    for (const o of [{ pode_aprovar: ['u-gestora'] }, { decidido_por: 'u-de-fora', pode_aprovar: ['u-de-fora'] }, { expira_em: new Date(Date.now() - 60_000) }, { execucao: 'cancelada' }, { execucao: null }, { tipo: 'nao_consegui' }, { status: 'recusado' }, { hash: hashDe({ ...argumentos, nota_id: 'n-9' }) }]) expect(await pedir(m, id, await novo(o)), JSON.stringify(o)).toBe('SEM_CARTAO')
  })

  it('o cartão de um cliente não serve ao outro, nem trocando o cliente dentro da entrada', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const doOutro = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe('c-2') })
    expect(await pedir(m, id, doOutro)).toBe('SEM_CARTAO')
    expect(await pedir(m, id, doOutro, { entrada: argumentosDe('c-2') })).toBe('SEM_CARTAO')
    expect(await pedir(m, id, doOutro, { cliente_id: 'c-2', entrada })).not.toBe('passou')
  })

  it('na lista de quem decide só valem contas', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    for (const pode_aprovar of [['administrador'], ['gestor:contabil'], []]) expect(await pedir(m, id, await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), pode_aprovar, decidido_por: 'u-admin' })), String(pode_aprovar)).toBe('SEM_CARTAO')
  })

  it('editado e aprovado autoriza a edição, e não o que tinha sido pedido', async () => {
    const m = montar({ chaves_do_selo: [par.publicKey] })
    const id = await a1Ativo(m)
    const pedido = { ...argumentosDe(s.cliente), nota_id: 'n-antes' }
    const c = await cartao(sql, s.esc, { ferramenta, argumentos: pedido, editados: argumentosDe(s.cliente), selar: par.privateKey })
    expect(await pedir(m, id, c, { entrada: { ...entrada, nota_id: 'n-antes' } })).toBe('SEM_CARTAO')
    expect(await pedir(m, id, c)).toBe('passou')
  })

  it('linha do cartão alterada depois da decisão não autoriza: sem o selo, o hash; com o selo, nem recalculando o hash', async () => {
    const mesmo = { kms: new KmsLocal(), guarda: new GuardaMemoria() }
    const [m, comSelo] = [montar(mesmo), montar({ ...mesmo, chaves_do_selo: [par.publicKey] })]
    const id = await a1Ativo(m)
    const outros = { ...argumentosDe(s.cliente), nota_id: 'n-2' }
    const daOutra = { entrada: { ...entrada, nota_id: 'n-2' } }
    const c = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), selar: par.privateKey })
    expect(await pedir(comSelo, id, c)).toBe('passou')
    await mudar(c, { argumentos: sql.json(outros) })
    expect(await pedir(m, id, c)).toBe('SEM_CARTAO')
    expect(await pedir(m, id, c, daOutra)).toBe('SEM_CARTAO')
    // Quem alcança o banco e refaz o hash passa pela conferência do banco: é o selo que fecha isto.
    await mudar(c, { argumentos_hash: hashDe(outros) })
    expect(await pedir(m, id, c, daOutra)).toBe('passou')
    expect(await pedir(comSelo, id, c, daOutra)).toBe('SEM_CARTAO')
    // Aprovado direto no banco, com a marca da decisão e tudo certo, mas sem a API: não tem selo.
    const semSelo = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente) })
    expect(await pedir(m, id, semSelo)).toBe('passou')
    expect(await pedir(comSelo, id, semSelo)).toBe('SEM_CARTAO')
    // Nem com o selo de outra chave, nem com o de outro cartão.
    expect(await pedir(comSelo, id, await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), selar: generateKeyPairSync('ed25519').privateKey }))).toBe('SEM_CARTAO')
    const [bom] = await sql`select selo_decisao from cartao_aprovacao where id = ${await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), selar: par.privateKey })}`
    await mudar(semSelo, { selo_decisao: bom!.selo_decisao })
    expect(await pedir(comSelo, id, semSelo)).toBe('SEM_CARTAO')
  })

  it('o selo cobre a decisão inteira, entra só pela decisão e não muda', async () => {
    const c = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), editados: { ...argumentosDe(s.cliente), nota_id: 'n-7' }, selar: par.privateKey })
    const [l] = (await sql`select ${colunasDaDecisao(sql as never)} from cartao_aprovacao c where c.id = ${c}`) as unknown as (DecisaoDoCartao & { selo: string })[]
    expect(seloConfere(l!, l!.selo, par.publicKey)).toBe(true)
    for (const campo of [{ decidido_por: 'u-gestora' }, { argumentos_hash: 'x' }, { argumentos: {} }, { argumentos_editados: argumentosDe(s.cliente) }, { id: 'outro' }, { escritorio_id: 'outro' }, { execucao_id: null }, { ferramenta: 'outra' }, { tipo: 'orcamento' }, { status: 'aprovado' }, { decidido_em: new Date(0) }, { expira_em: null }]) expect(seloConfere({ ...l!, ...campo }, l!.selo, par.publicKey), JSON.stringify(campo)).toBe(false)
    // O dono do banco, com os gatilhos ligados.
    await expect(sql`update cartao_aprovacao set selo_decisao = 'x' where id = ${c}`).rejects.toThrow(/não muda/)
    const sem = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente) })
    await expect(sql`update cartao_aprovacao set selo_decisao = 'x' where id = ${sem}`).rejects.toThrow(/só entra pela decisão/)
  })

  it('sem chave para conferir, não autoriza: não conferir é só com um `dispensado` escrito', async () => {
    const mesmo = { kms: new KmsLocal(), guarda: new GuardaMemoria() }
    const id = await a1Ativo(montar(mesmo))
    const c = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), selar: par.privateKey })
    for (const chaves_do_selo of [undefined, null, []]) expect(await pedir(montar({ ...mesmo, chaves_do_selo }), id, c), String(chaves_do_selo)).toBe('SEM_CARTAO')
    expect(await pedir(montar({ ...mesmo, chaves_do_selo: 'dispensado' }), id, c)).toBe('passou')
  })

  it('troca do par: enquanto a pública anterior está na lista, o cartão decidido antes segue valendo', async () => {
    const mesmo = { kms: new KmsLocal(), guarda: new GuardaMemoria() }
    const novo = generateKeyPairSync('ed25519')
    const id = await a1Ativo(montar(mesmo))
    const [antes, depois] = [await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), selar: par.privateKey }), await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente), selar: novo.privateKey })]
    const com = async (chaves_do_selo: ChavesDoSelo) => [await pedir(montar({ ...mesmo, chaves_do_selo }), id, antes), await pedir(montar({ ...mesmo, chaves_do_selo }), id, depois)]
    expect(await com([novo.publicKey, par.publicKey])).toEqual(['passou', 'passou'])
    expect(await com([novo.publicKey])).toEqual(['SEM_CARTAO', 'passou'])
  })

  it('quem confere não sobe fora do desenvolvimento declarado sem a chave pública, nem com a privada', () => {
    const [publica, outra] = [par.publicKey, generateKeyPairSync('ed25519').publicKey].map((k) => k.export({ format: 'der', type: 'spki' }).toString('base64')) as [string, string]
    const privada = par.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    const fora = { desenvolvimento: false, quem: 'cofre' }
    expect(() => exigirChavesDoSelo(fora, {})).toThrow(/Defina HEILD_CARTAO_CHAVE_PUBLICA/)
    expect(() => exigirChavesDoSelo(fora, { HEILD_CARTAO_CHAVE_PUBLICA: ' , ' })).toThrow(/Defina HEILD_CARTAO_CHAVE_PUBLICA/)
    expect(() => exigirChavesDoSelo(fora, { HEILD_CARTAO_CHAVE_PUBLICA: publica, HEILD_CARTAO_CHAVE_PRIVADA: privada })).toThrow(/Tire HEILD_CARTAO_CHAVE_PRIVADA/)
    expect(exigirChavesDoSelo(fora, { HEILD_CARTAO_CHAVE_PUBLICA: `${outra}, ${publica}` })).toHaveLength(2)
    expect(exigirChavesDoSelo({ ...fora, desenvolvimento: true }, {})).toBe('dispensado')
    // Torta, de outro tipo ou de outro par: falha fechada.
    expect(() => chavesDoSelo({ HEILD_CARTAO_CHAVE_PUBLICA: `${publica},torta` })).toThrow()
    expect(() => chavesDoSelo({ HEILD_CARTAO_CHAVE_PUBLICA: generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64') })).toThrow(/Ed25519/)
    expect(() => seloDaApi({ HEILD_CARTAO_CHAVE_PUBLICA: outra, HEILD_CARTAO_CHAVE_PRIVADA: privada })).toThrow(/mesmo par/)
    expect(seloDaApi({ HEILD_CARTAO_CHAVE_PUBLICA: `${publica},${outra}`, HEILD_CARTAO_CHAVE_PRIVADA: privada }).privada?.asymmetricKeyType).toBe('ed25519')
  })

  it('depois que o órgão aceitou, o mesmo cartão não assina nem envia de novo', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const c = await cartao(sql, s.esc, { ferramenta, argumentos: argumentosDe(s.cliente) })
    const enviar = () => codigo(m.usar(naSefaz(id, { capacidade: 'nfe.manifestar', cartao_id: c, entrada })))
    expect([await pedir(m, id, c), await enviar()]).toEqual(['passou', 'passou'])
    // Caiu antes da resposta: a repetição do mesmo ato ainda passa.
    expect([await pedir(m, id, c), await enviar()]).toEqual(['passou', 'passou'])
    await m.cofre.confirmar(uso(id, { capacidade: 'nfe.manifestar', cartao_id: c }), CHAMADORES.worker)
    expect([await pedir(m, id, c), await enviar()]).toEqual(['SEM_CARTAO', 'SEM_CARTAO'])
  })
})

describe('segunda revisão: ambiente, ensaio e conexão são conferidos no cofre', () => {
  it('conexão de produção só fala com produção, e a de teste só com teste, inclusive na assinatura', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const [producao, teste] = ['https://www1.nfe.fazenda.gov.br/ws', 'https://hom1.nfe.fazenda.gov.br/ws']
    const pedir = (url: string) => codigo(m.usar(naSefaz(id, { capacidade: 'nfe.de_teste' }, url)))
    const tpAmb = async () => /<tpAmb>(\d)</.exec(((await m.usar(assinar(id, 'nfe.ciencia', {}))) as unknown as { xml: string }).xml)![1]
    expect([await pedir(producao), await pedir(teste), await tpAmb()]).toEqual(['passou', 'HOST_NAO_PERMITIDO', '1'])
    await sql`update conexao set ambiente = 'teste' where escritorio_id = ${s.esc} and id = 'cx-dfe'`
    expect([await pedir(producao), await pedir(teste), await tpAmb()]).toEqual(['HOST_NAO_PERMITIDO', 'passou', '2'])
  })

  it('conector sem ensaio não usa a credencial até a configuração do cofre dizer', async () => {
    const kms = new KmsLocal()
    const m = montar({ kms })
    const id = await a1Ativo(m)
    const pedir = (x: Montado) => codigo(x.usar(naSefaz(id, { conector: 'sem_ensaio' })))
    expect(await pedir(m)).toBe('AGUARDANDO_ENSAIO')
    expect(await pedir(montar({ confirmados: new Set(['outro']) }))).toBe('AGUARDANDO_ENSAIO')
    expect(await pedir(montar({ kms, guarda: m.guarda, confirmados: new Set(['sem_ensaio']) }))).toBe('passou')
  })

  it('conexão desligada, inexistente, de outro conector ou de outro escritório não usa', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    expect(await codigo(m.usar(naSefaz(id, { conexao_id: 'cx-asaas' })))).toBe('CREDENCIAL_INCOMPATIVEL')
    expect(await codigo(m.usar(naSefaz(id, { conexao_id: 'nada' })))).toBe('CREDENCIAL_INCOMPATIVEL')
    await sql`update conexao set situacao = 'desligada' where escritorio_id = ${s.esc} and id = 'cx-dfe'`
    expect(await codigo(m.usar(naSefaz(id)))).toBe('CREDENCIAL_INCOMPATIVEL')
  })

  it('só confirma quem usou, o que usou, há pouco', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const id = await a1Ativo(m)
    const confirmar = (quem: 'worker' | 'api' = 'worker', o = {}) => codigo(m.cofre.confirmar(uso(id, o), CHAMADORES[quem]))
    const confirmada = async () => Boolean((await sql`select confirmada_em from credencial where escritorio_id = ${s.esc} and id = ${id}`)[0]!.confirmada_em)
    expect(await confirmar()).toBe('CREDENCIAL_INCOMPATIVEL')
    await m.usar(naSefaz(id))
    expect(await confirmada()).toBe(false)
    expect(await confirmar('api')).toBe('CREDENCIAL_INCOMPATIVEL')
    expect(await confirmar('worker', { capacidade: 'nfe.item' })).toBe('CREDENCIAL_INCOMPATIVEL')
    agora = new Date(agora.getTime() + 11 * 60_000)
    expect(await confirmar()).toBe('CREDENCIAL_INCOMPATIVEL')
    await m.usar(naSefaz(id))
    expect([await confirmar(), await confirmar(), await confirmada()]).toEqual(['passou', 'passou', true])
  })
})

describe('segunda revisão: nada fica guardado sem dono', () => {
  const situacaoDe = async (id: string) => (await sql`select situacao, cofre_ref from credencial where escritorio_id = ${s.esc} and id = ${id}`)[0]!

  it('o envio que caiu no meio deixa a linha, e a faxina apaga o que houver', async () => {
    const m = montar()
    const { criar } = m.guarda
    // Gravou lá e a resposta se perdeu: é o caso em que o cifrado ficaria sem ninguém saber dele.
    m.guarda.criar = async (ref, pacote) => (await criar.call(m.guarda, ref, pacote), Promise.reject(new Error('a rede caiu')))
    const a1 = gerarA1({ cnpj: s.cnpj })
    expect(await codigo(m.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha }))).not.toBe('passou')
    expect(m.guarda.objetos.size).toBe(1)
    const [l] = await sql`select id from credencial where escritorio_id = ${s.esc}`
    expect(await situacaoDe(l!.id)).toMatchObject({ situacao: 'revogada' })
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(0)
    expect((await situacaoDe(l!.id)).cofre_ref).toBeNull()
  })

  it('a vencida e a que ninguém aceitou em um dia também saem', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const vencida = await a1Ativo(m, { cnpj: s.cnpj, ate: new Date(Date.now() + 5 * 86_400_000) })
    const a1 = gerarA1({ cnpj: s.cnpj })
    await m.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(2)
    agora = new Date(Date.now() + 6 * 86_400_000)
    await m.rotina.rondaDeValidade(s.esc)
    expect((await situacaoDe(vencida)).situacao).toBe('vencida')
    agora = daquiA(14)
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(0)
  })
})

describe('segunda revisão: o aceite do cliente não se perde quando a credencial sai', () => {
  const aceitar = (m: Montado, ctx: ContextoExec, credencial_id: string, servicos: string[]) => codigo(m.credenciais.vincular(ctx, { credencial_id, servicos_autorizados: servicos as never, termo_versao: 'v1' }))
  const enviar = async (m: Montado, ctx: ContextoExec, ate?: Date) => {
    const a1 = gerarA1({ cnpj: s.cnpj, ate })
    return (await m.cofre.depositar(ctx, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })).id
  }

  it('vencida ou revogada pela equipe, o teto continua o do cliente', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const id = await enviar(m, doCliente(s), new Date(Date.now() + 5 * 86_400_000))
    expect(await aceitar(m, doCliente(s), id, ['captura'])).toBe('passou')
    agora = new Date(Date.now() + 6 * 86_400_000)
    await m.rotina.rondaDeValidade(s.esc)
    const novo = await enviar(m, admin)
    expect(await aceitar(m, admin, novo, ['captura', 'emissao'])).toBe('TERMO_DO_CLIENTE')
    expect(await aceitar(m, admin, novo, ['captura'])).toBe('passou')
    await m.credenciais.revogar(admin, { credencial_id: novo, motivo: 'troca' })
    const outro = await enviar(m, admin)
    expect(await aceitar(m, admin, outro, ['captura', 'emissao'])).toBe('TERMO_DO_CLIENTE')
  })

  it('o cliente que revogou leva junto o anterior, e só ele aceita de novo', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const velho = await enviar(m, doCliente(s))
    await aceitar(m, doCliente(s), velho, ['captura'])
    const novo = await enviar(m, admin)
    await aceitar(m, admin, novo, ['captura'])
    await m.credenciais.revogar(doCliente(s), { credencial_id: novo, motivo: 'não quero mais' })
    expect(await sql`select distinct situacao from credencial where escritorio_id = ${s.esc}`).toEqual([{ situacao: 'revogada' }])
    agora = daquiA(8)
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(0)
    const reenvio = await enviar(m, admin)
    expect(await aceitar(m, admin, reenvio, ['captura'])).toBe('TERMO_DO_CLIENTE')
    expect(await aceitar(m, doCliente(s), reenvio, ['captura'])).toBe('passou')
  })
})

describe('segunda revisão: cada processo grava só o que é dele', () => {
  /** O que a conexão de um processo consegue, com o papel dele, neste escritório. */
  const tentar = (papel: string, sqlTexto: string) => comEscritorio(comPapel(sql, papel), s.esc, (tx) => tx.unsafe(sqlTexto)).then((r) => r.count, (e: { code: string }) => (e.code === '42501' ? 'negado' : `${e.code} ${(e as unknown as Error).message}`))

  it('a API e o worker não criam credencial nem uso; o cofre não aceita termo, não aprova e não lê o resto', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    await m.usar(naSefaz(id))
    await cartao(sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: {}, status: 'pendente' })
    const uso_falso = `insert into credencial_uso (escritorio_id, credencial_id, conector_id, capacidade, servico, chamador, uso, situacao) values ('${s.esc}', '${id}', 'dfe', 'nfe.distribuir', 'captura', 'worker', 'https', 'ok')`
    for (const papel of [PAPEL_ESCRITA, PAPEL_WORKER, PAPEL_COFRE]) expect(await tentar(papel, `insert into credencial (escritorio_id, id, tipo, titular_tipo, titular_nome) values ('${s.esc}', 'x', 'a1_cliente', 'cliente', 'x')`), papel).toBe('negado')
    for (const papel of [PAPEL_ESCRITA, PAPEL_WORKER]) {
      expect(await tentar(papel, `insert into credencial (escritorio_id, id, tipo, titular_tipo, titular_nome) values ('${s.esc}', 'x', 'a1_cliente', 'cliente', 'x')`)).toBe('negado')
      expect(await tentar(papel, uso_falso)).toBe('negado')
      expect(await tentar(papel, `update credencial set cofre_ref = 'outro/ref'`)).toBe('negado')
      expect(await tentar(papel, `update credencial set confirmada_em = now()`)).toBe('negado')
      for (const t of ['credencial', 'credencial_uso', 'nota', 'conexao', 'conexao_execucao', 'conexao_item']) expect(await tentar(papel, `delete from ${t}`), t).toBe('negado')
    }
    expect(await tentar(PAPEL_ESCRITA, 'update nota set valor_centavos = 0')).toBe('negado')
    for (const [oque, texto] of Object.entries({
      'aceitar o termo': `update credencial set servicos_autorizados = '{emissao}'`,
      'reativar': `update credencial set situacao = 'substituida'`,
      'apagar a trilha': 'delete from credencial_uso',
      'mudar a trilha fechada': `update credencial_uso set host = 'x'`,
      'aprovar um cartão': `update cartao_aprovacao set status = 'aprovado'`,
      'ler as notas': 'select 1 from nota',
      'ler os documentos capturados': 'select 1 from conexao_item',
      'ler o cadastro inteiro do cliente': 'select * from cliente',
      'ler a entrada das execuções': 'select entrada from execucao',
      'mudar um evento': `update evento set texto = 'x'`,
    })) expect(await tentar(PAPEL_COFRE, texto), oque).toBe('negado')
    expect(await tentar(PAPEL_COFRE, 'select id, nome, documento from cliente')).toBe(1)
  })

  it('para conferir quem decidiu, o cofre lê que a conta existe, e não o papel, o vínculo nem o setor', async () => {
    expect(await tentar(PAPEL_COFRE, 'select id from usuario')).not.toBe('negado')
    for (const texto of ['select papel from usuario', 'select 1 from vinculo_setor', 'select 1 from setor']) expect(await tentar(PAPEL_COFRE, texto), texto).toBe('negado')
  })

  it('com o Timesheet: o evento do cofre marca o dia de quem agiu sem dar acesso à fila, e o mês fechado vale para o worker', async () => {
    const m = montar()
    const antes = await sql`select marcado_em from derivacao_pendente where escritorio_id = ${s.esc} and usuario_id = 'u-admin'`
    await a1Ativo(m)
    const [depois] = await sql`select marcado_em from derivacao_pendente where escritorio_id = ${s.esc} and usuario_id = 'u-admin'`
    expect(depois!.marcado_em.getTime()).toBeGreaterThan(antes[0]?.marcado_em.getTime() ?? 0)
    // A função do gatilho roda com o direito do dono: ninguém a pendura numa tabela temporária sua.
    for (const papel of [PAPEL_COFRE, PAPEL_DEPOSITO, PAPEL_ESCRITA, PAPEL_WORKER, 'anon', 'authenticated', 'service_role']) expect((await sql`select has_function_privilege(${papel}, 'public.marcar_timesheet_pendente()', 'execute') as pode`)[0], papel).toEqual({ pode: false })
    const pendurar = comEscritorio(comPapel(sql, PAPEL_COFRE), s.esc, async (tx) => {
      await tx`create temp table evento (escritorio_id text, usuario_id text) on commit drop`
      await tx`create trigger t after insert on pg_temp.evento for each row execute function public.marcar_timesheet_pendente()`
    })
    await expect(pendurar).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('marcar_timesheet_pendente') })
    for (const papel of [PAPEL_COFRE, PAPEL_DEPOSITO]) for (const texto of ['select 1 from derivacao_pendente', `insert into derivacao_pendente (escritorio_id, usuario_id, dia) values ('${s.esc}', 'x', now())`]) expect(await tentar(papel, texto)).toBe('negado')
    await sql`insert into fechamento_timesheet (escritorio_id, competencia, cliente_id, pacote, horas, custo_hora) values (${s.esc}, '2025-03', ${s.cliente}, 'contabil', 1, 50)`
    const custo = (mes: string) => `insert into custo_hora (escritorio_id, competencia, modo, horas_produtivas, valor, definido_por) values ('${s.esc}', '${mes}', 'direto', 100, 50, 'x')`
    const sessao = (dia: string) => `insert into sessao_trabalho (escritorio_id, ator_tipo, ator_id, usuario_dono_id, setor_id, rotulo, origem, inicio, fim, confianca, pacote) select '${s.esc}', 'pessoa', 'u-admin', 'u-admin', id, 'x', 'manual', '${dia}T12:00:00Z', '${dia}T13:00:00Z', 'confirmada', 'contabil' from setor where escritorio_id = '${s.esc}' order by id limit 1`
    // Postos pelo dono do banco, que a trava não alcança: é o que há para mudar no mês fechado.
    await sql.unsafe(custo('2025-03'))
    // Mês aberto anterior: a definição dele continua em vigor no fechado.
    await sql.unsafe(custo('2025-01'))
    await sql.unsafe(sessao('2025-03-10'))
    for (const [i, papel] of [PAPEL_ESCRITA, PAPEL_WORKER].entries()) {
      for (const texto of [
        `update custo_hora set valor = 60 where competencia = '2025-03'`,
        `delete from custo_hora where competencia = '2025-03'`,
        `update custo_hora set valor = 60 where competencia = '2025-01'`,
        `delete from custo_hora where competencia = '2025-01'`,
        sessao(`2025-03-1${i + 1}`),
        `update sessao_trabalho set rotulo = 'y' where inicio = '2025-03-10T12:00:00Z'`,
        `delete from sessao_trabalho where inicio = '2025-03-10T12:00:00Z'`,
      ]) expect(await tentar(papel, texto), `${papel}: ${texto}`).toMatch(/^HE001/)
      // No mês aberto os dois escrevem: a recusa acima é a do mês.
      expect(await tentar(papel, sessao(`2025-04-1${i + 1}`)), papel).toBe(1)
      // Definição nova de custo-hora passa, mesmo valendo desde um mês fechado: a fotografia do mês
      // guarda o custo-hora que usou, e relatório de mês fechado não recalcula pelo vigente.
      expect(await tentar(papel, custo('2025-03')), papel).toBe(1)
    }
  })

  it('o depósito só inclui credencial nova: não lê, não muda, não apaga e não vê nenhuma outra', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    const nova = (campos: string, valores: string) => `insert into credencial (escritorio_id, id, tipo, titular_tipo, cliente_id, titular_nome${campos}) values ('${s.esc}', gen_random_uuid()::text, 'a1_cliente', 'cliente', '${s.cliente}', 'x'${valores})`
    expect(await tentar(PAPEL_DEPOSITO, nova('', ''))).toBe(1)
    // A hora é a do banco: com uma data antiga, a faxina a trataria como esquecida e apagaria o arquivo.
    expect(await tentar(PAPEL_DEPOSITO, nova(', criado_em', `, now() - interval '30 days'`))).toBe(1)
    expect(await sql`select 1 from credencial where escritorio_id = ${s.esc} and criado_em < now() - interval '1 hour'`).toHaveLength(0)
    // A referência é a da própria linha: nem a de outra do escritório, nem a de outro escritório, nem a de ninguém.
    const [ref] = await sql`select cofre_ref from credencial where id = ${id}`
    for (const alheia of [ref!.cofre_ref as string, 'outro-escritorio/x', `${s.esc}/x`, '../x']) expect(await tentar(PAPEL_DEPOSITO, nova(', cofre_ref', `, '${alheia}'`)), alheia).toMatch(/^23505|^23514/)
    for (const [oque, texto] of Object.entries({
      'nascer com o termo aceito': nova(', situacao, servicos_autorizados', `, 'ativa', '{captura}'`),
      'nascer com data para apagar': nova(', apagar_em', ', now()'),
      'nascer revogada': nova(', situacao, revogada_em, revogada_por', `, 'revogada', now(), 'pessoa_cliente'`),
      'nascer com a revogação escrita': nova(', revogada_em', ', now()'),
      'nascer já usada': nova(', usos', ', 3'),
      'nascer com os avisos dados': nova(', avisos_enviados', `, '{"30"}'`),
      'nascer trocada por outra': nova(', substituida_por', `, '${id}'`),
      'ler credencial': 'select id from credencial',
      'ler a trilha do uso': 'select 1 from credencial_uso',
      'revogar': `update credencial set situacao = 'revogada'`,
      'trocar o arquivo de outra': `update credencial set cofre_ref = 'x'`,
      'apagar': 'delete from credencial',
      'ler as notas': 'select 1 from nota',
      'ler o cadastro inteiro do cliente': 'select * from cliente',
    })) expect(await tentar(PAPEL_DEPOSITO, texto), oque).toBe('negado')
    // Desistir só alcança o que acabou de entrar e ninguém aceitou.
    await tentar(PAPEL_DEPOSITO, `select heild_interno.desistir_do_deposito('${id}')`)
    expect((await sql`select situacao from credencial where id = ${id}`)[0]).toEqual({ situacao: 'ativa' })
    // Cada metade só escreve na trilha geral o evento que é dela.
    const evento = (nome: string) => `insert into evento (escritorio_id, nome, ferramenta, nivel, resultado, texto, ator_tipo, origem) values ('${s.esc}', '${nome}', '${nome}', 'executar', 'ok', 'x', 'sistema', 'job')`
    expect(await tentar(PAPEL_DEPOSITO, evento('credencial.vincular'))).toBe('negado')
    expect(await tentar(PAPEL_COFRE, evento('credencial.receber'))).toBe('negado')
  })

  it('o arquivo guardado não é regravado: a mesma referência duas vezes é erro', async () => {
    const pacote = await cifrar(new KmsLocal(), { escritorio_id: 'e', credencial_id: 'c' }, Buffer.from('x'))
    const pasta = mkdtempSync(path.join(tmpdir(), 'cofre-guarda-'))
    for (const guarda of [montar().guarda, new GuardaPasta(pasta)]) {
      await guarda.criar('e/c', pacote)
      await expect(guarda.criar('e/c', pacote)).rejects.toThrow()
    }
    rmSync(pasta, { recursive: true })
  })

  it('a API só devolve à fila um envio que já existe: não cria, não troca o que vai sair nem o dá como feito', async () => {
    const envio = (campos: string, valores: string) => `insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, situacao, chave, entrada, versao_adaptador${campos}) values ('${s.esc}', 'cx-dfe', 'dfe', 'nfe.manifestar', 'envio', 'na_fila', 'k-1', '{}', '1'${valores})`
    expect(await tentar(PAPEL_ESCRITA, envio('', ''))).toBe('negado')
    // Nem disfarçado de consulta: na fila, o worker assinaria com o certificado.
    const consulta = (situacao: string) => `insert into conexao_execucao (escritorio_id, id, conexao_id, conector_id, capacidade, tipo, situacao, entrada, versao_adaptador) values ('${s.esc}', 'q-${s.esc}', 'cx-dfe', 'dfe', 'nfe.ciencia', 'consulta', '${situacao}', '{}', '1')`
    expect(await tentar(PAPEL_ESCRITA, consulta('na_fila'))).toBe('negado')
    expect(await tentar(PAPEL_ESCRITA, consulta('morta'))).toBe('negado')
    expect(await tentar(PAPEL_ESCRITA, consulta('em_andamento'))).toBe(1)
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'na_fila', proxima_em = now()`)).toBe('negado')
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'falhou'`)).toBe(1)
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'na_fila', proxima_em = now()`)).toBe('negado')
    await sql`delete from conexao_execucao where escritorio_id = ${s.esc}`
    expect(await tentar(PAPEL_WORKER, envio('', ''))).toBe(1)
    await sql`update conexao_execucao set situacao = 'em_duvida' where escritorio_id = ${s.esc}`
    for (const mudanca of [`entrada = '{"a":1}'`, `situacao = 'ok'`, `situacao = 'na_fila', cartao_id = 'c'`, `situacao = 'na_fila', chave = 'k-2'`, `situacao = 'na_fila', resposta = '{}'`, `situacao = 'na_fila', pode_ter_saido = not pode_ter_saido`]) expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set ${mudanca}`), mudanca).toBe('negado')
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'na_fila', motivo = 'conferi'`)).toBe(1)
    // Já na fila, só responde à dúvida que esperava a pergunta da própria Heild. O envio de verdade, ninguém toca.
    const naFila = (resolucao: string | null) => sql`update conexao_execucao set situacao = 'na_fila', pode_ter_saido = true, resolucao = ${resolucao}::text::jsonb where escritorio_id = ${s.esc}`
    const responder = `update conexao_execucao set situacao = 'na_fila', resolucao = '{"saiu": true, "protocolo": "1"}'`
    for (const r of [null, '{}', '{"saiu": false}']) {
      await naFila(r)
      expect(await tentar(PAPEL_ESCRITA, responder), String(r)).toBe('negado')
    }
    await naFila('{"so_perguntar": true}')
    expect(await tentar(PAPEL_ESCRITA, `${responder}, cartao_id = 'c'`)).toBe('negado')
    expect(await tentar(PAPEL_ESCRITA, responder)).toBe(1)
    // Encerra só o que parou sem ter saído (é o que a desistência faz), e sem mexer em mais nada.
    const parado = (pode_ter_saido: boolean) => sql`update conexao_execucao set situacao = 'morta', pode_ter_saido = ${pode_ter_saido} where escritorio_id = ${s.esc}`
    await parado(true)
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'falhou'`)).toBe('negado')
    await parado(false)
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'falhou', cartao_id = 'c'`)).toBe('negado')
    expect(await tentar(PAPEL_ESCRITA, `update conexao_execucao set situacao = 'falhou'`)).toBe(1)
  })
})

describe('terceira revisão: a recusa não escreve na trilha o que quem chama inventou', () => {
  it('credencial, cliente, cartão, conector e capacidade que não existem entram como desconhecidos', async () => {
    const m = montar()
    const inventado = 'x-inventado-por-quem-chama'
    expect(await codigo(m.usar({ ...naSefaz(inventado), conector: inventado, capacidade: inventado, cliente_id: inventado, cartao_id: inventado }))).not.toBe('passou')
    const linhas = await sql`select * from credencial_uso where escritorio_id = ${s.esc}`
    expect(linhas).toHaveLength(1)
    expect(linhas[0]).toMatchObject({ situacao: 'negado', conector_id: 'desconhecido', capacidade: 'desconhecido', cartao_id: null })
    const [texto] = await sql`select (select string_agg(u::text, '') from credencial_uso u where escritorio_id = ${s.esc}) as usos, coalesce((select string_agg(e::text, '') from evento e where escritorio_id = ${s.esc}), '') as eventos`
    expect(`${texto!.usos}${texto!.eventos}`).not.toContain(inventado)
  })
})

describe('terceira revisão: revogar para na hora, apagar espera sete dias', () => {
  const avisosDe = (prefixo: string) => sql`select titulo, corpo, prioridade from notificacao where escritorio_id = ${s.esc} and id like ${`${prefixo}%`}`

  it('revogada não é usada nem um minuto a mais; dentro da carência volta igual, depois dela não', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const id = await a1Ativo(m)
    const r = await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'engano' })
    expect(await codigo(m.usar(naSefaz(id)))).toBe('CREDENCIAL_REVOGADA')
    const dias = (new Date(r.apagar_em!).getTime() - Date.now()) / 86_400_000
    expect(dias).toBeGreaterThan(6.99)
    expect(dias).toBeLessThan(7.01)
    agora = daquiA(6)
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(1)
    // Desfazer é de um Administrador (ou do cliente), e fica registrado.
    const colaborador = await pessoa(sql, s.esc, 'u-ana', 'tela')
    await expect(m.credenciais.desfazerRevogacao(colaborador, { credencial_id: id })).rejects.toThrow(/Administrador/)
    expect(await m.credenciais.desfazerRevogacao(admin, { credencial_id: id })).toMatchObject({ situacao: 'ativa', apagar_em: null, servicos_autorizados: [...TODOS] })
    expect(await codigo(m.usar(naSefaz(id)))).toBe('passou')
    expect((await sql`select texto from evento where escritorio_id = ${s.esc} and nome = 'credencial.desfazer_revogacao'`)[0]!.texto).toContain('desfez a revogação')
    await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'agora sim' })
    agora = daquiA(8)
    expect(await codigo(m.credenciais.desfazerRevogacao(admin, { credencial_id: id }))).toBe('CREDENCIAL_INATIVA')
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(0)
  })

  it('o que o cliente revogou só ele desfaz, e nenhum processo adianta a data de apagar', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    await m.credenciais.revogar(doCliente(s), { credencial_id: id, motivo: 'não quero' })
    expect(await codigo(m.credenciais.desfazerRevogacao(admin, { credencial_id: id }))).toBe('TERMO_DO_CLIENTE')
    for (const papel of [PAPEL_ESCRITA, PAPEL_WORKER]) {
      const mudar = (texto: string) => comEscritorio(comPapel(sql, papel), s.esc, (tx) => tx.unsafe(texto)).then(() => 'passou', (e: { code: string }) => e.code)
      expect(await mudar(`update credencial set apagar_em = now()`), papel).toBe('42501')
      expect(await mudar(`update credencial set situacao = 'substituida'`), papel).toBe('42501')
    }
    expect(await m.credenciais.desfazerRevogacao(doCliente(s), { credencial_id: id })).toMatchObject({ situacao: 'ativa' })
    // Ele nunca aceitou este termo, que tem a conclusiva: desfazer devolve como era, e não vale como aceite.
    expect((await sql`select termo_aceito_por from credencial where id = ${id}`)[0]).toEqual({ termo_aceito_por: 'pessoa' })
  })

  const avisosAoCliente = () => sql`select titulo, corpo, cliente_id, destinatario_ids from notificacao where escritorio_id = ${s.esc} and destinatario_tipo = 'pessoa' order by quando`

  it('o cliente revoga o que a equipe já tinha revogado: a volta passa a ser só dele', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'equipe' })
    // Repetir, da equipe, não muda nada; do cliente, muda de quem é a decisão.
    await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'de novo' })
    expect((await sql`select revogada_por, revogada_motivo from credencial where id = ${id}`)[0]).toEqual({ revogada_por: 'pessoa', revogada_motivo: 'equipe' })
    await m.credenciais.revogar(doCliente(s), { credencial_id: id, motivo: 'não quero mais' })
    expect((await sql`select revogada_por, revogada_motivo from credencial where id = ${id}`)[0]).toEqual({ revogada_por: 'pessoa_cliente', revogada_motivo: 'não quero mais' })
    for (let i = 0; i < 2; i++) expect(await codigo(m.credenciais.desfazerRevogacao(admin, { credencial_id: id }))).toBe('TERMO_DO_CLIENTE')
    expect((await sql`select situacao from credencial where id = ${id}`)[0]).toEqual({ situacao: 'revogada' })
    // A tentativa fica na trilha, e o cliente é avisado no app (uma vez por dia).
    expect(await sql`select resultado from evento where escritorio_id = ${s.esc} and nome = 'credencial.desfazer_revogacao'`).toHaveLength(2)
    expect(await avisosAoCliente()).toMatchObject([{ cliente_id: s.cliente, destinatario_ids: [], titulo: 'O escritório tentou voltar a usar o seu certificado' }])
  })

  it('o cliente revoga a de agora: a antiga, que a equipe tinha revogado antes, também não volta pela mão dela', async () => {
    const m = montar()
    const antiga = await a1Ativo(m)
    await m.credenciais.revogar(admin, { credencial_id: antiga, motivo: 'troca' })
    const nova = await a1Ativo(m)
    const doOutro = await tokenAtivo(m)
    await m.credenciais.revogar(admin, { credencial_id: doOutro, motivo: 'x' })
    await m.credenciais.revogar(doCliente(s), { credencial_id: nova, motivo: 'não quero' })
    expect(await codigo(m.credenciais.desfazerRevogacao(admin, { credencial_id: antiga }))).toBe('TERMO_DO_CLIENTE')
    // A credencial do escritório não é do cliente, e segue com o escritório.
    expect(await m.credenciais.desfazerRevogacao(admin, { credencial_id: doOutro })).toMatchObject({ situacao: 'ativa' })
  })

  const servicosDe = (m: Montado, ctx: ContextoExec, credencial_id: string, servicos: string[]) => m.credenciais.vincular(ctx, { credencial_id, servicos_autorizados: servicos as never, termo_versao: 'v1' })
  const outroA1 = async (m: Montado, ctx: ContextoExec) => {
    const a1 = gerarA1({ cnpj: s.cnpj })
    return (await m.cofre.depositar(ctx, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })).id
  }

  it('desfazer não passa do último aceite do cliente: a antiga, com mais serviços, não volta', async () => {
    const m = montar()
    const daEquipe = await outroA1(m, admin)
    await servicosDe(m, admin, daEquipe, ['captura', 'manifestacao_conclusiva'])
    const doApp = await outroA1(m, doCliente(s))
    await servicosDe(m, doCliente(s), doApp, ['captura'])
    for (const id of [daEquipe, doApp]) await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'troca' })
    expect(await codigo(m.credenciais.desfazerRevogacao(admin, { credencial_id: daEquipe }))).toBe('TERMO_DO_CLIENTE')
    expect((await sql`select situacao from credencial where id = ${daEquipe}`)[0]).toEqual({ situacao: 'revogada' })
    expect((await sql`select resultado, texto, argumentos_resumo from evento where escritorio_id = ${s.esc} and nome = 'credencial.desfazer_revogacao'`)[0]).toMatchObject({ resultado: 'negado', texto: expect.stringContaining('fora do que o cliente aceitou'), argumentos_resumo: { fora_do_aceite: 'servicos_autorizados' } })
    expect(await avisosAoCliente()).toMatchObject([{ corpo: expect.stringContaining('voltaria com mais serviços do que vale hoje pelo seu aceite') }])
    // Nem pela mão do cliente ela volta sem um aceite novo; a que ele aceitou volta para os dois.
    await expect(m.credenciais.desfazerRevogacao(doCliente(s), { credencial_id: daEquipe })).rejects.toMatchObject({ codigo: 'TERMO_DO_CLIENTE', message: expect.stringContaining('com mais serviços do que vale hoje pelo seu aceite') })
    // O aviso ao Administrador só manda desfazer a que ele pode desfazer.
    await comEscritorio(sql, s.esc, (tx) => avisarNaCarencia(tx, new Date()))
    const corpos = Object.fromEntries((await sql`select id, corpo from notificacao where escritorio_id = ${s.esc} and id like 'credencial-na-carencia:%'`).map((x) => [(x.id as string).split(':')[1], x.corpo as string]))
    expect(corpos[daEquipe]).toMatch(/esta não volta: tem mais serviços/)
    expect(corpos[daEquipe]).not.toMatch(/desfaça/)
    expect(corpos[doApp]).toMatch(/desfaça em Configurações, Conectores/)
    expect(await m.credenciais.desfazerRevogacao(admin, { credencial_id: doApp })).toMatchObject({ situacao: 'ativa', servicos_autorizados: ['captura'] })
  })

  it('o cliente que revoga por um id antigo tira tudo o que é dele, inclusive o que está em uso, e fica sabendo', async () => {
    const m = montar()
    const antiga = await outroA1(m, doCliente(s))
    await servicosDe(m, doCliente(s), antiga, ['captura'])
    expect(await m.credenciais.revogar(doCliente(s), { credencial_id: antiga, motivo: 'x' })).toMatchObject({ tambem_revogadas: [] })
    const emUso = await outroA1(m, doCliente(s))
    await servicosDe(m, doCliente(s), emUso, ['captura'])
    const esperando = await outroA1(m, admin)
    const r = await m.credenciais.revogar(doCliente(s), { credencial_id: antiga, motivo: 'não quero mais' })
    expect(r.tambem_revogadas).toEqual([{ credencial_id: emUso, situacao_anterior: 'ativa' }, { credencial_id: esperando, situacao_anterior: 'a_vincular' }])
    expect(await sql`select distinct situacao, revogada_por from credencial where escritorio_id = ${s.esc} and tipo = 'a1_cliente'`).toEqual([{ situacao: 'revogada', revogada_por: 'pessoa_cliente' }])
    expect(await codigo(m.usar(naSefaz(emUso)))).toBe('CREDENCIAL_REVOGADA')
    // Quem recebe o aviso no escritório não pode desfazer, e o texto não manda.
    const [aviso] = await sql`select corpo from notificacao where escritorio_id = ${s.esc} and id like 'credencial-revogada:%' order by criado_em desc limit 1`
    expect(aviso!.corpo).toMatch(/só ele traz de volta/)
    await comEscritorio(sql, s.esc, (tx) => avisarNaCarencia(tx, new Date()))
    const carencia = await avisosDe('credencial-na-carencia')
    expect(carencia.length).toBeGreaterThan(0)
    for (const x of carencia) expect(x.corpo).toMatch(/só ele traz de volta/)
    // De novo: não há mais nada a tirar, e nada muda.
    expect(await m.credenciais.revogar(doCliente(s), { credencial_id: antiga, motivo: 'de novo' })).toMatchObject({ tambem_revogadas: [] })
    expect((await sql`select revogada_motivo from credencial where id = ${antiga}`)[0]).toEqual({ revogada_motivo: 'x' })
  })

  for (const [fim, sair] of [
    ['venceu', async (m: Montado) => void (await m.rotina.rondaDeValidade(s.esc))],
    ['perdeu o arquivo depois que a equipe a revogou', async (m: Montado, id: string, passar: () => void) => (await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'troca' }), passar(), void (await m.cofre.faxina()))],
  ] as [string, (m: Montado, id: string, passar: () => void) => Promise<void>][])
    it(`revogar vale daqui para a frente: pelo id antigo, com a que ele aceitou depois já fora de uso (${fim})`, async () => {
      let agora = new Date()
      const m = montar({ agora: () => agora })
      const antiga = await outroA1(m, doCliente(s))
      await servicosDe(m, doCliente(s), antiga, ['captura'])
      await m.credenciais.revogar(doCliente(s), { credencial_id: antiga, motivo: 'x' })
      agora = daquiA(1)
      const a1 = gerarA1({ cnpj: s.cnpj, ate: daquiA(5) })
      const aceita = (await m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })).id
      await servicosDe(m, doCliente(s), aceita, ['captura', 'manifestacao_conclusiva'])
      if (fim === 'venceu') agora = daquiA(6)
      await sair(m, aceita, () => void (agora = daquiA(9)))
      const eventos = () => sql`select 1 from evento where escritorio_id = ${s.esc} and nome = 'credencial.revogar'`
      const antes = (await eventos()).length
      expect(await m.credenciais.revogar(doCliente(s), { credencial_id: antiga, motivo: 'não quero mais' })).toMatchObject({ situacao: 'revogada', tambem_revogadas: [] })
      expect(await eventos()).toHaveLength(antes + 1)
      expect((await sql`select revogada_em, revogada_motivo from credencial where id = ${antiga}`)[0]).toEqual({ revogada_em: agora, revogada_motivo: 'não quero mais' })
      // Repetir não grava outra vez: já não há aceite dele depois disto.
      await m.credenciais.revogar(doCliente(s), { credencial_id: antiga, motivo: 'de novo' })
      expect(await eventos()).toHaveLength(antes + 1)
      const nova = await outroA1(m, admin)
      for (const servicos of [['captura', 'manifestacao_conclusiva'], ['captura']]) expect(await codigo(servicosDe(m, admin, nova, servicos))).toBe('TERMO_DO_CLIENTE')
      // E não é um beco: ele aceita de novo quando quiser.
      expect(await codigo(servicosDe(m, doCliente(s), nova, ['captura']))).toBe('passou')
    })

  it('o cliente que nunca aceitou termo nenhum revoga e desfaz: a credencial volta como a equipe a tinha', async () => {
    const m = montar()
    const id = await outroA1(m, admin)
    await servicosDe(m, admin, id, ['captura', 'manifestacao_conclusiva'])
    const [antes] = await sql`select termo_aceito_por, termo_aceito_em from credencial where id = ${id}`
    await m.credenciais.revogar(doCliente(s), { credencial_id: id, motivo: 'engano' })
    await m.credenciais.desfazerRevogacao(doCliente(s), { credencial_id: id })
    expect((await sql`select termo_aceito_por, termo_aceito_em from credencial where id = ${id}`)[0]).toEqual(antes)
    // Quem já tinha aceitado renova o próprio aceite.
    await servicosDe(m, doCliente(s), id, ['captura'])
    await m.credenciais.revogar(doCliente(s), { credencial_id: id, motivo: 'engano' })
    await m.credenciais.desfazerRevogacao(doCliente(s), { credencial_id: id })
    expect((await sql`select termo_aceito_por, servicos_autorizados from credencial where id = ${id}`)[0]).toEqual({ termo_aceito_por: 'pessoa_cliente', servicos_autorizados: ['captura'] })
  })

  it('o aceite do cliente igual ao que a equipe vinculou passa a ser dele, com registro', async () => {
    const m = montar()
    const id = await outroA1(m, admin)
    await servicosDe(m, admin, id, ['captura'])
    await servicosDe(m, doCliente(s), id, ['captura'])
    expect((await sql`select situacao, termo_aceito_por from credencial where id = ${id}`)[0]).toEqual({ situacao: 'ativa', termo_aceito_por: 'pessoa_cliente' })
    const eventos = () => sql`select texto from evento where escritorio_id = ${s.esc} and nome = 'credencial.vincular' order by criado_em`
    expect((await eventos()).map((e) => e.texto)).toEqual([expect.stringContaining('vinculou'), expect.stringContaining('aceitou o termo para o certificado A1')])
    // E passa a valer como teto. Repetir não registra de novo.
    await servicosDe(m, doCliente(s), id, ['captura'])
    expect(await eventos()).toHaveLength(2)
    expect(await codigo(servicosDe(m, admin, id, ['captura', 'manifestacao_conclusiva']))).toBe('TERMO_DO_CLIENTE')
  })

  it('a equipe desfaz a própria revogação, e o cliente fica sabendo que o certificado voltou', async () => {
    const m = montar()
    const id = await a1Ativo(m)
    await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'engano' })
    expect(await m.credenciais.desfazerRevogacao(admin, { credencial_id: id })).toMatchObject({ situacao: 'ativa' })
    expect(await avisosAoCliente()).toMatchObject([{ cliente_id: s.cliente, titulo: 'O seu certificado voltou a ser usado', corpo: expect.stringContaining('revogue aqui no app') }])
  })

  it('a faxina só apaga o arquivo da própria credencial', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const [fica, sai] = [await a1Ativo(m), await tokenAtivo(m)]
    await m.credenciais.revogar(admin, { credencial_id: sai, motivo: 'x' })
    agora = daquiA(8)
    // Sem a trava do banco, a linha que sai aponta para o arquivo da que fica: a faxina não acredita nela.
    const [{ regra }] = (await sql`select pg_get_constraintdef(oid) as regra from pg_constraint where conname = 'credencial_ref_da_linha'`) as unknown as [{ regra: string }]
    const [{ cofre_ref }] = (await sql`select cofre_ref from credencial where id = ${sai}`) as unknown as [{ cofre_ref: string }]
    await sql.unsafe('alter table credencial drop constraint credencial_ref_da_linha; drop index credencial_ref_unica')
    try {
      await sql`update credencial set cofre_ref = (select cofre_ref from credencial where id = ${fica}) where id = ${sai}`
      await m.cofre.faxina()
    } finally {
      await sql`update credencial set cofre_ref = ${cofre_ref} where id = ${sai} and cofre_ref is not null`
      await sql.unsafe(`alter table credencial add constraint credencial_ref_da_linha ${regra}; create unique index credencial_ref_unica on credencial (cofre_ref) where cofre_ref is not null`)
    }
    expect([...m.guarda.objetos.keys()].map((k) => k.split('/')[1])).toEqual([fica])
    expect((await sql`select cofre_ref from credencial where id = ${sai}`)[0]).toEqual({ cofre_ref: null })
  })

  it('dois escritórios que dão a mesma pasta não dividem um arquivo', async () => {
    const id = `cred-${crypto.randomUUID()}`
    const base = `esc-${crypto.randomUUID()}`
    const incluir = (escritorio_id: string) => sql`insert into credencial (escritorio_id, id, titular_tipo, tipo, destino, cofre_ref) values (${escritorio_id}, ${id}, 'escritorio', 'token_api', 'pago', ${`${base}_x/${id}`})`.then(() => 'passou', (e: { code: string; constraint_name?: string }) => e.constraint_name ?? e.code)
    for (const e of [`${base}.x`, `${base}_x`]) await sql`insert into escritorio (id, escritorio_id, razao_social, nome_fantasia, cnpj) values (${e}, ${e}, 'X', 'X', ${e})`
    expect(await incluir(`${base}.x`)).toBe('passou')
    expect(await incluir(`${base}_x`)).toBe('credencial_ref_unica')
    await sql`delete from credencial where id = ${id}`
  })

  it('aceita ou devolvida entre a lista da faxina e a vez dela: o arquivo fica', async () => {
    const m = montar({ agora: () => daquiA(8) })
    const id = await a1Ativo(m)
    await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'x' })
    // A lista já está feita; a linha volta a valer enquanto a faxina espera por ela.
    let faxina: Promise<number>
    await sql.begin(async (tx) => {
      await tx`update credencial set situacao = 'ativa', revogada_em = null, revogada_por = null, revogada_motivo = null where id = ${id}`
      faxina = m.cofre.faxina()
      await new Promise((r) => setTimeout(r, 300))
    })
    await faxina!
    expect(m.guarda.objetos.size).toBe(1)
    expect((await sql`select situacao, cofre_ref is not null as guardada from credencial where id = ${id}`)[0]).toEqual({ situacao: 'ativa', guardada: true })
  })

  it('três revogadas em um dia chamam os Administradores, com a data para desfazer', async () => {
    const m = montar()
    const ids = [await a1Ativo(m), await tokenAtivo(m), await tokenAtivo(m, 'outro')]
    for (const id of ids.slice(0, 2)) await m.credenciais.revogar(admin, { credencial_id: id, motivo: 'x' })
    expect(await avisosDe('credenciais-revogadas-em-serie')).toHaveLength(0)
    await m.credenciais.revogar(admin, { credencial_id: ids[2]!, motivo: 'x' })
    expect(await avisosDe('credenciais-revogadas-em-serie')).toMatchObject([{ prioridade: 'urgente', titulo: '3 credenciais revogadas em um dia' }])
  })
})
