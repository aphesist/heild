import { createHash } from 'node:crypto'
import type { UrlAssinada } from '../armazenamento/contrato.ts'
import { escritorioDaChave, ObjetoGrande, type ArmazenamentoObjetos, type ObjetoGuardado, type PedidoGet, type PedidoPut } from './contrato.ts'
import { corsEmXml } from './cors.ts'
import { assinarCabecalhos, assinarUrl, codificarCaminho, sha256, type Credenciais } from './sigv4.ts'

export interface OpcoesS3 {
  bucket: string
  regiao: string
  credenciais: () => Promise<Credenciais>
  /** Só para armazenamento compatível (o local, o MinIO): endereço com o bucket no caminho. */
  endereco?: string
  /**
   * Chave do KMS por escritório: o alias com `{escritorio}` no lugar do id
   * (`alias/heild-documentos-{escritorio}`). Sem ela, o bucket usa a criptografia padrão dele.
   */
  kms_alias?: string
  tempo_ms?: number
}

/** S3 da AWS, ou qualquer armazenamento que fale a mesma API. */
export function armazenamentoS3(o: OpcoesS3): ArmazenamentoObjetos {
  const base = o.endereco ? `${o.endereco.replace(/\/$/, '')}/${o.bucket}` : `https://${o.bucket}.s3.${o.regiao}.amazonaws.com`
  const endereco = (chave: string) => new URL(`${base}/${codificarCaminho(chave)}`)
  const cripto = (chave: string): Record<string, string> => {
    if (!o.kms_alias) return {}
    const esc = escritorioDaChave(chave)
    if (!esc) throw new Error('Chave de objeto sem escritório: não dá para escolher a chave do KMS.')
    return { 'x-amz-server-side-encryption': 'aws:kms', 'x-amz-server-side-encryption-aws-kms-key-id': o.kms_alias.replace('{escritorio}', esc) }
  }
  const comum = async () => ({ regiao: o.regiao, servico: 's3', credenciais: await o.credenciais() })

  async function chamar(metodo: string, chave: string, corpo?: Uint8Array, cabecalhos: Record<string, string> = {}): Promise<Response> {
    return enviar(metodo, endereco(chave), corpo, cabecalhos)
  }
  async function enviar(metodo: string, url: URL, corpo: Uint8Array | undefined, cabecalhos: Record<string, string>): Promise<Response> {
    const h = assinarCabecalhos({ metodo, url, cabecalhos, hash_corpo: sha256(corpo ?? ''), ...(await comum()) })
    return fetch(url, { method: metodo, headers: h, body: corpo as BodyInit | undefined, signal: AbortSignal.timeout(o.tempo_ms ?? 60_000) })
  }
  const recusar = async (r: Response, metodo: string): Promise<never> => {
    const codigo = /<Code>([^<]+)<\/Code>/.exec(await r.text().catch(() => ''))?.[1]
    throw new Error(`O armazenamento de objetos recusou ${metodo} (${r.status}${codigo ? ` ${codigo}` : ''}).`)
  }

  return {
    async assinarPut(p: PedidoPut): Promise<UrlAssinada> {
      const cabecalhos: Record<string, string> = {
        'content-type': p.tipo_conteudo,
        ...(p.tamanho !== undefined ? { 'content-length': String(p.tamanho) } : {}),
        ...(p.sha256 ? { 'x-amz-checksum-sha256': Buffer.from(p.sha256, 'hex').toString('base64') } : {}),
        ...(p.uma_vez ? { 'if-none-match': '*' } : {}),
        ...cripto(p.chave),
      }
      const agora = new Date()
      const url = assinarUrl({ metodo: 'PUT', url: endereco(p.chave), cabecalhos, validade_s: p.validade_s, agora, ...(await comum()) })
      return { metodo: 'PUT', url, cabecalhos, expira_em: new Date(agora.getTime() + p.validade_s * 1000).toISOString() }
    },
    async assinarGet(p: PedidoGet): Promise<UrlAssinada> {
      const url = endereco(p.chave)
      if (p.tipo_conteudo) url.searchParams.set('response-content-type', p.tipo_conteudo)
      const nome = (p.nome_arquivo ?? 'arquivo').replace(/[\r\n"\\/]/g, '_')
      url.searchParams.set('response-content-disposition', `${p.disposicao ?? 'attachment'}; filename="${nome.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(nome)}`)
      const agora = new Date()
      return { metodo: 'GET', url: assinarUrl({ metodo: 'GET', url, validade_s: p.validade_s, agora, ...(await comum()) }), cabecalhos: {}, expira_em: new Date(agora.getTime() + p.validade_s * 1000).toISOString() }
    },
    async cabecalho(chave): Promise<ObjetoGuardado | null> {
      const r = await chamar('HEAD', chave)
      if (r.status === 404) return null
      if (!r.ok) return recusar(r, 'HEAD')
      return { tamanho: Number(r.headers.get('content-length')), tipo_conteudo: r.headers.get('content-type') ?? 'application/octet-stream' }
    },
    async ler(chave, maximo) {
      const r = await chamar('GET', chave)
      if (r.status === 404) return null
      if (!r.ok) return recusar(r, 'GET')
      return lerComTeto(r, maximo)
    },
    async gravar(chave, bytes, tipo) {
      const r = await chamar('PUT', chave, bytes, { 'content-type': tipo, ...cripto(chave) })
      if (!r.ok) return recusar(r, 'PUT')
      await r.arrayBuffer()
    },
    async apagar(chave) {
      const r = await chamar('DELETE', chave)
      if (!r.ok && r.status !== 404) return recusar(r, 'DELETE')
      await r.arrayBuffer()
    },
    async definirCors(regras) {
      const corpo = Buffer.from(corsEmXml(regras))
      const r = await enviar('PUT', new URL(`${base}${o.endereco ? '' : '/'}?cors=`), corpo, { 'content-type': 'application/xml', 'content-md5': createHash('md5').update(corpo).digest('base64') })
      if (!r.ok) return recusar(r, 'PUT ?cors')
      await r.arrayBuffer()
    },
  }
}

/** Lê o corpo contando os bytes de verdade: o cabeçalho de tamanho pode faltar ou mentir. */
export async function lerComTeto(r: Response, maximo: number): Promise<Uint8Array> {
  const partes: Uint8Array[] = []
  let n = 0
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
    n += p.byteLength
    if (n > maximo) {
      await r.body?.cancel().catch(() => {})
      throw new ObjetoGrande(`Passou do teto de ${maximo} bytes.`)
    }
    partes.push(p)
  }
  return Buffer.concat(partes, n)
}
