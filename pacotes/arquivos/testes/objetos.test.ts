import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chaveDoObjeto, escritorioDaChave, exigirChaveDoEscritorio, ObjetoGrande } from '../src/objetos/contrato.ts'
import { CABECALHOS_DO_ENVIO, corsDoXml, corsEmXml, regrasDeCors } from '../src/objetos/cors.ts'
import { iniciarObjetosLocais, type ObjetosLocais } from '../src/objetos/local.ts'
import { armazenamentoS3 } from '../src/objetos/s3.ts'
import { assinarCabecalhos, assinarUrl, sha256 } from '../src/objetos/sigv4.ts'

let pasta: string
let l: ObjetosLocais
beforeAll(async () => {
  pasta = await mkdtemp(path.join(tmpdir(), 'heild-objetos-'))
  l = await iniciarObjetosLocais({ pasta })
})
afterAll(async () => {
  await l.parar()
  await rm(pasta, { recursive: true, force: true })
})

const corpo = Buffer.from('%PDF-1.4 exemplo fictício')
const hash = createHash('sha256').update(corpo).digest('hex')
const chave = chaveDoObjeto('processamento', 'esc-a', 'arquivo 1.pdf')
const subir = (u: { url: string; cabecalhos: Record<string, string> }, b: Uint8Array = corpo, h: Record<string, string> = {}) => {
  // O fetch calcula o content-length sozinho; os outros cabeçalhos são os devolvidos com a URL.
  const { 'content-length': _n, ...resto } = u.cabecalhos
  void _n
  return fetch(u.url, { method: 'PUT', body: b as BodyInit, headers: { ...resto, ...h } })
}
const codigo = async (r: Response) => /<Code>([^<]+)/.exec(await r.text())?.[1]

describe('assinatura V4', () => {
  // Exemplos publicados pela AWS para o S3 (bucket examplebucket, 24/05/2013).
  const cred = { chave: 'AKIAIOSFODNN7EXAMPLE', segredo: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }
  const agora = new Date('2013-05-24T00:00:00Z')
  it('URL pré-assinada do exemplo da AWS', () => {
    const u = assinarUrl({ metodo: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), validade_s: 86400, regiao: 'us-east-1', servico: 's3', credenciais: cred, agora })
    expect(new URL(u).searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
  })
  it('cabeçalho Authorization do exemplo da AWS', () => {
    const h = assinarCabecalhos({ metodo: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), cabecalhos: { range: 'bytes=0-9' }, hash_corpo: sha256(''), regiao: 'us-east-1', servico: 's3', credenciais: cred, agora })
    expect(h.authorization).toContain('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
  })
})

describe('URL pré-assinada no armazenamento local', () => {
  it('sobe e baixa sem passar pela API, com o nome do arquivo', async () => {
    const put = await l.objetos.assinarPut({ chave, tipo_conteudo: 'application/pdf', tamanho: corpo.length, sha256: hash, validade_s: 300 })
    expect((await subir(put)).status).toBe(200)
    expect(await l.objetos.cabecalho(chave)).toEqual({ tamanho: corpo.length, tipo_conteudo: 'application/pdf' })
    const get = await l.objetos.assinarGet({ chave, validade_s: 300, nome_arquivo: 'Guia março.pdf', tipo_conteudo: 'application/pdf' })
    const r = await fetch(get.url)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-disposition')).toContain("filename*=UTF-8''Guia%20mar%C3%A7o.pdf")
    expect(Buffer.from(await r.arrayBuffer()).equals(corpo)).toBe(true)
  })

  it('recusa outro tamanho, outro tipo e outro conteúdo', async () => {
    const put = await l.objetos.assinarPut({ chave: chaveDoObjeto('processamento', 'esc-a', 'x'), tipo_conteudo: 'application/pdf', tamanho: corpo.length, sha256: hash, validade_s: 300 })
    expect(await codigo(await subir(put, Buffer.concat([corpo, corpo])))).toBe('SignatureDoesNotMatch')
    expect(await codigo(await subir(put, corpo, { 'content-type': 'text/html' }))).toBe('SignatureDoesNotMatch')
    const trocado = Buffer.from(corpo)
    trocado[0] = 0
    expect(await codigo(await subir(put, trocado))).toBe('BadDigest')
    expect(await l.objetos.cabecalho(chaveDoObjeto('processamento', 'esc-a', 'x'))).toBeNull()
  })

  it('URL vencida não serve, nem trocando a chave ou o método', async () => {
    const get = await l.objetos.assinarGet({ chave, validade_s: 300 })
    const put = await l.objetos.assinarPut({ chave, tipo_conteudo: 'application/pdf', validade_s: 300 })
    expect(await codigo(await fetch(get.url.replace('esc-a', 'esc-b')))).toBe('SignatureDoesNotMatch')
    expect(await codigo(await fetch(get.url, { method: 'DELETE' }))).toBe('SignatureDoesNotMatch')
    expect(await codigo(await fetch(get.url.replace('X-Amz-Expires=300', 'X-Amz-Expires=9000')))).toBe('SignatureDoesNotMatch')
    expect(await codigo(await fetch(get.url.split('?')[0]!))).toBe('AccessDenied')
    l.definirAgora(() => new Date(Date.now() + 301_000))
    try {
      expect(await codigo(await fetch(get.url))).toBe('AccessDenied')
      expect(await codigo(await subir(put))).toBe('AccessDenied')
    } finally {
      l.definirAgora(null)
    }
    expect((await fetch(get.url)).status).toBe(200)
  })
})

describe('chamadas do servidor', () => {
  it('grava, lê com teto e apaga; apagar de novo não é erro', async () => {
    const c = chaveDoObjeto('texto', 'esc-a', 'd1.txt')
    await l.objetos.gravar(c, Buffer.from('olá, ação'), 'text/plain; charset=utf-8')
    expect(Buffer.from((await l.objetos.ler(c, 100))!).toString()).toBe('olá, ação')
    await expect(l.objetos.ler(c, 3)).rejects.toBeInstanceOf(ObjetoGrande)
    await l.objetos.apagar(c)
    await l.objetos.apagar(c)
    expect(await l.objetos.ler(c, 100)).toBeNull()
  })

  it('a chave carrega o escritório e outra chave é barrada', () => {
    expect(escritorioDaChave(chave)).toBe('esc-a')
    expect(escritorioDaChave('qualquer/coisa')).toBeNull()
    expect(() => exigirChaveDoEscritorio(chave, 'esc-b')).toThrow('outro escritório')
    expect(escritorioDaChave(chaveDoObjeto('texto', 'a/../b', 'x'))).toBe('a/../b')
  })

  it('com o KMS ligado, a URL exige a chave do escritório', async () => {
    const s3 = armazenamentoS3({ bucket: 'heild-documentos', regiao: 'sa-east-1', credenciais: async () => ({ chave: 'x', segredo: 'y' }), kms_alias: 'alias/heild-documentos-{escritorio}' })
    const u = await s3.assinarPut({ chave, tipo_conteudo: 'application/pdf', validade_s: 300 })
    expect(new URL(u.url).host).toBe('heild-documentos.s3.sa-east-1.amazonaws.com')
    expect(u.cabecalhos).toMatchObject({ 'x-amz-server-side-encryption': 'aws:kms', 'x-amz-server-side-encryption-aws-kms-key-id': 'alias/heild-documentos-esc-a' })
    expect(new URL(u.url).searchParams.get('X-Amz-SignedHeaders')).toContain('x-amz-server-side-encryption-aws-kms-key-id')
  })
})

describe('CORS por lista de origens', () => {
  const APP = 'https://app.exemplo.com.br'
  const CHROME = `chrome-extension://${'a'.repeat(32)}`
  const EDGE = `chrome-extension://${'b'.repeat(32)}`
  const env = { HEILD_DEMONSTRACAO: '0', HEILD_ORIGENS: APP, HEILD_ORIGENS_EXTENSAO: `${CHROME}, ${EDGE}` } as NodeJS.ProcessEnv
  const preflight = (url: string, origem: string, metodo: string, cabecalhos = '') =>
    fetch(url, { method: 'OPTIONS', headers: { origin: origem, 'access-control-request-method': metodo, ...(cabecalhos ? { 'access-control-request-headers': cabecalhos } : {}) } })

  it('a regra gravada pelo adaptador S3 vale no navegador: preflight e envio', async () => {
    await l.objetos.definirCors(regrasDeCors(env))
    const c = chaveDoObjeto('processamento', 'esc-a', 'cors.pdf')
    const u = await l.objetos.assinarPut({ chave: c, tipo_conteudo: 'application/pdf', tamanho: corpo.length, sha256: hash, uma_vez: true, validade_s: 300 })
    const pedidos = Object.keys(u.cabecalhos).filter((x) => x !== 'content-length').sort().join(',')
    for (const origem of [APP, CHROME, EDGE]) {
      const r = await preflight(u.url, origem, 'PUT', pedidos)
      expect(r.status).toBe(200)
      expect(r.headers.get('access-control-allow-origin')).toBe(origem)
      expect(r.headers.get('access-control-allow-headers')).toContain('x-amz-checksum-sha256')
    }
    for (const origem of ['https://outro.exemplo.com', `chrome-extension://${'c'.repeat(32)}`, 'null']) {
      const r = await preflight(u.url, origem, 'PUT', pedidos)
      expect(r.status).toBe(403)
      expect(r.headers.get('access-control-allow-origin')).toBeNull()
    }
    // A extensão só envia; e cabeçalho fora da lista não passa.
    expect((await preflight(u.url, CHROME, 'GET')).status).toBe(403)
    expect((await preflight(u.url, APP, 'GET')).status).toBe(200)
    expect((await preflight(u.url, CHROME, 'PUT', `${pedidos},x-outro`)).status).toBe(403)

    const posto = await subir(u, corpo, { origin: CHROME })
    expect([posto.status, posto.headers.get('access-control-allow-origin')]).toEqual([200, CHROME])
    // Sem permissão, a resposta não traz o cabeçalho e o navegador não a entrega à página.
    const fora = await fetch((await l.objetos.assinarGet({ chave: c, validade_s: 300 })).url, { headers: { origin: CHROME } })
    expect(fora.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('a lista cobre todo cabeçalho que a URL de envio exige, com o KMS ligado', async () => {
    const s3 = armazenamentoS3({ bucket: 'b', regiao: 'sa-east-1', credenciais: async () => ({ chave: 'x', segredo: 'y' }), kms_alias: 'alias/h-{escritorio}' })
    const u = await s3.assinarPut({ chave, tipo_conteudo: 'application/pdf', tamanho: 1, sha256: hash, uma_vez: true, validade_s: 300 })
    expect(Object.keys(u.cabecalhos).filter((x) => x !== 'content-length').sort()).toEqual([...CABECALHOS_DO_ENVIO].sort())
  })

  it('curinga, endereço com caminho, http em produção e lista ausente são recusados', () => {
    expect(corsDoXml(corsEmXml(regrasDeCors(env)))).toEqual(regrasDeCors(env))
    for (const o of ['*', 'https://*.exemplo.com', `${APP}/`, 'http://localhost:5173', 'http://app.exemplo.com.br']) expect(() => regrasDeCors({ ...env, HEILD_ORIGENS: o }), o).toThrow('HEILD_ORIGENS')
    for (const o of ['*', 'chrome-extension://*', 'chrome-extension://abc', APP]) expect(() => regrasDeCors({ ...env, HEILD_ORIGENS_EXTENSAO: o }), o).toThrow('HEILD_ORIGENS_EXTENSAO')
    expect(() => regrasDeCors({ HEILD_DEMONSTRACAO: '0' } as NodeJS.ProcessEnv)).toThrow('HEILD_ORIGENS')
    expect(regrasDeCors({} as NodeJS.ProcessEnv)).toHaveLength(1)
  })
})
