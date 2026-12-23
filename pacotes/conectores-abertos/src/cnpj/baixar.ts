import { createWriteStream, existsSync, readFileSync, renameSync, statSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'

/**
 * Download do mês no compartilhamento público da Receita (Nextcloud). Retoma de onde parou
 * (`Range` com `If-Range`, para não emendar arquivos de publicações diferentes).
 * O endereço já mudou uma vez: é configurável (HEILD_CNPJ_BASE).
 */
export const BASE_CNPJ = process.env.HEILD_CNPJ_BASE ?? 'https://arquivos.receitafederal.gov.br/public.php/dav/files/YggdBLfdninEJX9'

export interface ArquivoRemoto {
  nome: string
  bytes: number
  etag: string
}

export async function listarMes(mes: string, f: typeof fetch = fetch): Promise<ArquivoRemoto[]> {
  const r = await f(`${BASE_CNPJ}/${mes}/`, { method: 'PROPFIND', headers: { depth: '1', 'user-agent': 'cliente-http/1.0' }, signal: AbortSignal.timeout(60_000) })
  if (r.status !== 207) throw new Error(`A Receita respondeu ${r.status} à listagem de ${mes}.`)
  return lerListagem(await r.text())
}

export function lerListagem(xml: string): ArquivoRemoto[] {
  return [...xml.matchAll(/<d:response>([\s\S]*?)<\/d:response>/g)].flatMap(([, r]) => {
    const nome = /<d:href>[^<]*\/([A-Za-z]+\d?\.zip)<\/d:href>/.exec(r!)?.[1]
    const bytes = /<d:getcontentlength>(\d+)</.exec(r!)?.[1]
    const etag = /<d:getetag>(?:&quot;|")?([^<&"]+)/.exec(r!)?.[1]
    return nome && bytes ? [{ nome, bytes: Number(bytes), etag: etag ?? '' }] : []
  })
}

export async function baixar(mes: string, a: ArquivoRemoto, pasta: string, f: typeof fetch = fetch): Promise<string> {
  const destino = path.join(pasta, a.nome)
  // Só reaproveita o arquivo pronto se for a mesma publicação: o mesmo tamanho não basta.
  const marca = `${destino}.etag`
  if (existsSync(destino) && statSync(destino).size === a.bytes && existsSync(marca) && readFileSync(marca, 'utf8') === a.etag) return destino
  const parcial = `${destino}.${a.etag || 'sem-etag'}.parcial`
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const ja = existsSync(parcial) ? statSync(parcial).size : 0
    if (ja === a.bytes) break
    if (ja > a.bytes) rmSync(parcial)
    try {
      const r = await f(`${BASE_CNPJ}/${mes}/${a.nome}`, { headers: { 'user-agent': 'cliente-http/1.0', ...(ja && ja < a.bytes ? { range: `bytes=${ja}-`, ...(a.etag ? { 'if-range': `"${a.etag}"` } : {}) } : {}) } })
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`)
      await pipeline(Readable.fromWeb(r.body as never), createWriteStream(parcial, { flags: r.status === 206 ? 'a' : 'w' }))
    } catch (e) {
      if (tentativa === 4) throw e
      await new Promise((ok) => setTimeout(ok, 2_000 * 2 ** tentativa))
    }
  }
  if (statSync(parcial).size !== a.bytes) throw new Error(`${a.nome}: tamanho diferente do publicado.`)
  renameSync(parcial, destino)
  writeFileSync(marca, a.etag)
  return destino
}
