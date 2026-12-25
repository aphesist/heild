import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { conferirAssinatura, type Credenciais } from './sigv4.ts'
import { armazenamentoS3 } from './s3.ts'
import type { ArmazenamentoObjetos } from './contrato.ts'
import { corsDoXml, regraQueServe, VALIDADE_PREFLIGHT_S, type RegraCors } from './cors.ts'

/**
 * O armazenamento de objetos do desenvolvimento e dos testes: um servidor pequeno que fala a parte
 * da API do S3 que a Heild usa (PUT, GET, HEAD e DELETE de objeto) e confere o que o S3 confere:
 * assinatura, validade, tamanho, tipo e checksum. O cliente é o MESMO adaptador da produção,
 * apontado para cá, então a URL pré-assinada exercita o código que vai para a AWS.
 *
 * Só escuta na própria máquina e só existe fora da produção.
 */
export interface ObjetosLocais {
  objetos: ArmazenamentoObjetos
  url: string
  /** Troca o relógio do servidor (testes de validade). */
  definirAgora(f: (() => Date) | null): void
  parar(): Promise<void>
}

const BUCKET = 'heild-local'
const REGIAO = 'sa-east-1'
const TETO = 200 * 1024 * 1024

export async function iniciarObjetosLocais(o: { pasta: string; porta?: number; credenciais?: Credenciais; cors?: RegraCors[]; kms_alias?: string }): Promise<ObjetosLocais> {
  const credenciais = o.credenciais ?? { chave: 'heild-local', segredo: 'segredo-local-dos-objetos' }
  let agora: (() => Date) | null = null
  let cors = o.cors ?? []
  await mkdir(o.pasta, { recursive: true })
  // O nome no disco é o hash da chave: nenhum caminho vem de fora.
  const arquivo = (chave: string) => path.join(o.pasta, createHash('sha256').update(chave).digest('hex'))

  const responder = (res: ServerResponse, status: number, codigo?: string) => {
    res.statusCode = status
    if (codigo) res.setHeader('content-type', 'application/xml')
    res.end(codigo ? `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${codigo}</Code></Error>` : undefined)
  }

  async function atender(req: IncomingMessage, res: ServerResponse) {
    const origem = req.headers.origin
    const preflight = req.method === 'OPTIONS'
    const pedidos = String(req.headers['access-control-request-headers'] ?? '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean)
    const regra = origem ? regraQueServe(cors, origem, String(preflight ? req.headers['access-control-request-method'] : req.method), preflight ? pedidos : []) : undefined
    if (regra) {
      res.setHeader('access-control-allow-origin', origem!)
      res.setHeader('access-control-allow-methods', regra.metodos.join(', '))
      res.setHeader('vary', 'Origin, Access-Control-Request-Headers, Access-Control-Request-Method')
      if (preflight) {
        res.setHeader('access-control-allow-headers', pedidos.join(', '))
        res.setHeader('access-control-max-age', VALIDADE_PREFLIGHT_S)
      }
    }
    if (preflight) return regra ? responder(res, 200) : responder(res, 403, 'AccessForbidden')
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    const metodo = req.method ?? 'GET'
    const c = conferirAssinatura({ metodo, url, cabecalhos: req.headers as Record<string, string>, credenciais, regiao: REGIAO, servico: 's3', ...(agora ? { agora: agora() } : {}) })
    if (!c.ok) return responder(res, 403, c.codigo)
    if (url.pathname === `/${BUCKET}` && metodo === 'PUT' && url.searchParams.has('cors')) {
      const partes: Buffer[] = []
      for await (const p of req) partes.push(p as Buffer)
      const xml = Buffer.concat(partes)
      if (req.headers['content-md5'] !== createHash('md5').update(xml).digest('base64')) return responder(res, 400, 'BadDigest')
      cors = corsDoXml(xml.toString())
      return responder(res, 200)
    }
    if (!url.pathname.startsWith(`/${BUCKET}/`)) return responder(res, 404, 'NoSuchBucket')
    const destino = arquivo(decodeURIComponent(url.pathname.slice(BUCKET.length + 2)))

    if (metodo === 'PUT') {
      const pedido = Number(req.headers['content-length'] ?? NaN)
      if (Number.isNaN(pedido)) return responder(res, 411, 'MissingContentLength')
      if (pedido > TETO) return responder(res, 400, 'EntityTooLarge')
      const temporario = `${destino}.${randomUUID()}`
      const h = createHash('sha256')
      let n = 0
      const saida = createWriteStream(temporario, { flags: 'wx' })
      try {
        for await (const p of req) {
          n += (p as Buffer).length
          h.update(p as Buffer)
          if (!saida.write(p)) await new Promise<void>((r) => saida.once('drain', () => r()))
        }
      } finally {
        await new Promise<void>((r) => saida.end(() => r()))
      }
      const recusar = async (codigo: string) => (await rm(temporario, { force: true }), responder(res, 400, codigo))
      const d = h.digest()
      if (n !== pedido) return recusar('IncompleteBody')
      const soma = req.headers['x-amz-checksum-sha256']
      if (soma !== undefined && soma !== d.toString('base64')) return recusar('BadDigest')
      if (c.hash_corpo !== 'UNSIGNED-PAYLOAD' && c.hash_corpo !== d.toString('hex')) return recusar('XAmzContentSHA256Mismatch')
      if (req.headers['if-none-match'] === '*') {
        // `link` falha se já existe: dois envios ao mesmo tempo, um só entra.
        const entrou = await link(temporario, destino).then(() => true, () => false)
        if (!entrou) return (await rm(temporario, { force: true }), responder(res, 412, 'PreconditionFailed'))
      }
      await writeFile(`${destino}.json`, JSON.stringify({ tipo: req.headers['content-type'] ?? 'application/octet-stream', kms: req.headers['x-amz-server-side-encryption-aws-kms-key-id'] ?? null }))
      await rename(temporario, destino)
      return responder(res, 200)
    }
    if (metodo === 'DELETE') {
      await Promise.all([rm(destino, { force: true }), rm(`${destino}.json`, { force: true })])
      return responder(res, 204)
    }
    if (metodo !== 'GET' && metodo !== 'HEAD') return responder(res, 405, 'MethodNotAllowed')
    const info = await stat(destino).catch(() => null)
    if (!info) return responder(res, 404, 'NoSuchKey')
    const meta = JSON.parse(await readFile(`${destino}.json`, 'utf8')) as { tipo: string }
    res.setHeader('content-type', url.searchParams.get('response-content-type') ?? meta.tipo)
    res.setHeader('content-length', info.size)
    res.setHeader('x-content-type-options', 'nosniff')
    const disposicao = url.searchParams.get('response-content-disposition')
    if (disposicao) res.setHeader('content-disposition', disposicao)
    if (metodo === 'HEAD') return void res.end()
    createReadStream(destino).pipe(res)
  }

  const servidor = createServer((req, res) => {
    atender(req, res).catch(() => {
      if (!res.headersSent) responder(res, 500, 'InternalError')
      else res.destroy()
    })
  })
  await new Promise<void>((ok, falhou) => servidor.once('error', falhou).listen(o.porta ?? 0, '127.0.0.1', ok))
  const url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`
  return {
    objetos: armazenamentoS3({ bucket: BUCKET, regiao: REGIAO, endereco: url, credenciais: async () => credenciais, kms_alias: o.kms_alias }),
    url,
    definirAgora: (f) => void (agora = f),
    parar: () => new Promise((r) => (servidor.close(() => r()), servidor.closeAllConnections())),
  }
}
