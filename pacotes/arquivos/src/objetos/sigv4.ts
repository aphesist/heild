import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/**
 * AWS Signature Version 4 (docs.aws.amazon.com, "Authenticating Requests: AWS Signature Version 4").
 * Uma implementação só para os três usos: a URL pré-assinada, a chamada do servidor (S3 e SES) e a
 * conferência no armazenamento local. Os testes conferem com os exemplos publicados pela AWS.
 */
export interface Credenciais {
  chave: string
  segredo: string
  token?: string
}

export interface PedidoAssinar {
  metodo: string
  /** Sem query de assinatura. O caminho já codificado (`codificarCaminho`). */
  url: URL
  /** Cabeçalhos que entram na assinatura, além do host. */
  cabecalhos?: Record<string, string>
  /** SHA-256 do corpo em hexadecimal, ou `UNSIGNED-PAYLOAD`. */
  hash_corpo: string
  regiao: string
  servico: string
  credenciais: Credenciais
  agora?: Date
}

const hex = (b: Buffer) => b.toString('hex')
const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d, 'utf8').digest()
export const sha256 = (d: string | Uint8Array) => createHash('sha256').update(d).digest('hex')

/** RFC 3986 estrito, como a AWS pede (encodeURIComponent deixa passar `!'()*`). */
export const codificar = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
export const codificarCaminho = (chave: string) => chave.split('/').map(codificar).join('/')

const carimbo = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '')

function chaveDeAssinatura(segredo: string, dia: string, regiao: string, servico: string) {
  return hmac(hmac(hmac(hmac(`AWS4${segredo}`, dia), regiao), servico), 'aws4_request')
}

function calcular(o: { metodo: string; caminho: string; query: [string, string][]; cabecalhos: Record<string, string>; hash_corpo: string; quando: string; escopo: string; segredo: string; regiao: string; servico: string }) {
  const nomes = Object.keys(o.cabecalhos).sort()
  const query = o.query
    .map(([k, v]) => [codificar(k), codificar(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const canonico = [o.metodo, o.caminho || '/', query, ...nomes.map((n) => `${n}:${o.cabecalhos[n]!.trim().replace(/\s+/g, ' ')}`), '', nomes.join(';'), o.hash_corpo].join('\n')
  const texto = ['AWS4-HMAC-SHA256', o.quando, o.escopo, sha256(canonico)].join('\n')
  return hex(hmac(chaveDeAssinatura(o.segredo, o.escopo.split('/')[0]!, o.regiao, o.servico), texto))
}

const minusculos = (c: Record<string, string>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k.toLowerCase(), v]))

/** URL pré-assinada (query). Os cabeçalhos passados ficam obrigatórios para quem usar a URL. */
export function assinarUrl(p: Omit<PedidoAssinar, 'hash_corpo'> & { validade_s: number }): string {
  const quando = carimbo(p.agora ?? new Date())
  const escopo = `${quando.slice(0, 8)}/${p.regiao}/${p.servico}/aws4_request`
  const cabecalhos = { host: p.url.host, ...minusculos(p.cabecalhos ?? {}) }
  const query: [string, string][] = [
    ...p.url.searchParams.entries(),
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${p.credenciais.chave}/${escopo}`],
    ['X-Amz-Date', quando],
    ['X-Amz-Expires', String(p.validade_s)],
    ['X-Amz-SignedHeaders', Object.keys(cabecalhos).sort().join(';')],
    ...(p.credenciais.token ? ([['X-Amz-Security-Token', p.credenciais.token]] as [string, string][]) : []),
  ]
  const assinatura = calcular({ metodo: p.metodo, caminho: p.url.pathname, query, cabecalhos, hash_corpo: 'UNSIGNED-PAYLOAD', quando, escopo, segredo: p.credenciais.segredo, regiao: p.regiao, servico: p.servico })
  const texto = [...query, ['X-Amz-Signature', assinatura] as [string, string]].map(([k, v]) => `${codificar(k)}=${codificar(v)}`).join('&')
  return `${p.url.origin}${p.url.pathname}?${texto}`
}

/** Cabeçalhos da chamada assinada (Authorization). */
export function assinarCabecalhos(p: PedidoAssinar): Record<string, string> {
  const quando = carimbo(p.agora ?? new Date())
  const escopo = `${quando.slice(0, 8)}/${p.regiao}/${p.servico}/aws4_request`
  const cabecalhos: Record<string, string> = {
    host: p.url.host,
    ...minusculos(p.cabecalhos ?? {}),
    'x-amz-date': quando,
    ...(p.servico === 's3' ? { 'x-amz-content-sha256': p.hash_corpo } : {}),
    ...(p.credenciais.token ? { 'x-amz-security-token': p.credenciais.token } : {}),
  }
  const assinatura = calcular({ metodo: p.metodo, caminho: p.url.pathname, query: [...p.url.searchParams.entries()], cabecalhos, hash_corpo: p.hash_corpo, quando, escopo, segredo: p.credenciais.segredo, regiao: p.regiao, servico: p.servico })
  const { host: _h, ...enviar } = cabecalhos
  void _h
  return { ...enviar, authorization: `AWS4-HMAC-SHA256 Credential=${p.credenciais.chave}/${escopo}, SignedHeaders=${Object.keys(cabecalhos).sort().join(';')}, Signature=${assinatura}` }
}

export type Conferencia = { ok: true; assinados: string[]; hash_corpo: string } | { ok: false; codigo: 'AccessDenied' | 'SignatureDoesNotMatch' | 'RequestTimeTooSkewed'; motivo: string }

const lerCarimbo = (s: string) => {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(s)
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : NaN
}

/** O lado do servidor: confere a assinatura e a validade de um pedido (só o armazenamento local usa). */
export function conferirAssinatura(o: { metodo: string; url: URL; cabecalhos: Record<string, string | undefined>; credenciais: Credenciais; regiao: string; servico: string; agora?: Date }): Conferencia {
  const agora = (o.agora ?? new Date()).getTime()
  const negar = (motivo: string, codigo: 'AccessDenied' | 'SignatureDoesNotMatch' | 'RequestTimeTooSkewed' = 'AccessDenied') => ({ ok: false as const, codigo, motivo })
  const q = o.url.searchParams
  const pelaUrl = q.has('X-Amz-Signature')
  let credencial: string, quando: string, assinados: string[], recebida: string, hash_corpo: string
  if (pelaUrl) {
    credencial = q.get('X-Amz-Credential') ?? ''
    quando = q.get('X-Amz-Date') ?? ''
    assinados = (q.get('X-Amz-SignedHeaders') ?? '').split(';').filter(Boolean)
    recebida = q.get('X-Amz-Signature') ?? ''
    hash_corpo = 'UNSIGNED-PAYLOAD'
    const validade = Number(q.get('X-Amz-Expires'))
    const inicio = lerCarimbo(quando)
    if (!Number.isInteger(validade) || validade < 1 || validade > 604_800 || Number.isNaN(inicio)) return negar('Query de assinatura malformada.')
    if (agora >= inicio + validade * 1000) return negar('Request has expired')
    if (inicio - agora > 15 * 60_000) return negar('Assinatura do futuro.', 'RequestTimeTooSkewed')
  } else {
    const m = /^AWS4-HMAC-SHA256 Credential=([^,]+), ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]{64})$/.exec(o.cabecalhos.authorization ?? '')
    if (!m) return negar('Pedido sem assinatura.')
    credencial = m[1]!
    assinados = m[2]!.split(';')
    recebida = m[3]!
    quando = o.cabecalhos['x-amz-date'] ?? ''
    hash_corpo = o.cabecalhos['x-amz-content-sha256'] ?? 'UNSIGNED-PAYLOAD'
    const inicio = lerCarimbo(quando)
    if (Number.isNaN(inicio) || Math.abs(agora - inicio) > 15 * 60_000) return negar('Relógio fora da janela.', 'RequestTimeTooSkewed')
  }
  const [chave, ...resto] = credencial.split('/')
  const escopo = resto.join('/')
  if (chave !== o.credenciais.chave || escopo !== `${quando.slice(0, 8)}/${o.regiao}/${o.servico}/aws4_request`) return negar('Credencial desconhecida.')
  if (!assinados.includes('host')) return negar('O host precisa estar na assinatura.')
  const cabecalhos: Record<string, string> = {}
  for (const n of assinados) {
    const v = o.cabecalhos[n]
    if (v === undefined) return negar(`Falta o cabeçalho assinado ${n}.`, 'SignatureDoesNotMatch')
    cabecalhos[n] = v
  }
  const esperada = calcular({
    metodo: o.metodo, caminho: o.url.pathname, query: [...q.entries()].filter(([k]) => k !== 'X-Amz-Signature'), cabecalhos, hash_corpo, quando, escopo,
    segredo: o.credenciais.segredo, regiao: o.regiao, servico: o.servico,
  })
  const a = Buffer.from(esperada)
  const b = Buffer.from(recebida)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return negar('A assinatura não confere.', 'SignatureDoesNotMatch')
  return { ok: true, assinados, hash_corpo }
}
