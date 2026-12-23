import { lookup as resolver } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'

/**
 * Busca do documento de metadados do aplicativo (o client_id é uma URL que vem de fora). Defesa de
 * SSRF: só https na porta 443, nome de domínio (nunca IP), endereço público conferido e fixado na
 * conexão (o DNS não troca depois da conferência), sem seguir redirecionamento, com teto de tempo e
 * de tamanho. Por cima, o domínio já precisa ser o de um fornecedor da lista.
 */
export interface Documento {
  corpo: unknown
  /** Quanto tempo vale (segundos), pelo Cache-Control da origem. */
  validade: number | null
}
export type Buscador = (url: string) => Promise<Documento>

const privados = new BlockList()
for (const [rede, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) privados.addSubnet(rede, bits, 'ipv4')

/** Endereço que a internet alcança. IPv6: só o bloco global (2000::/3), sem os que embutem IPv4 nem documentação. */
export function enderecoPublico(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) return !privados.check(ip, 'ipv4')
  if (v !== 6) return false
  const baixo = ip.toLowerCase()
  return /^[23][0-9a-f]{3}:/.test(baixo) && !baixo.startsWith('2002:') && !baixo.startsWith('2001:db8:') && !/^2001:(0{1,4})?:/.test(baixo)
}

export class ErroDeBusca extends Error {}

const TETO_BYTES = 32 * 1024
const TETO_MS = 5_000

export function buscadorSeguro(o: { resolver?: (nome: string) => Promise<{ address: string; family: number }[]> } = {}): Buscador {
  const dns = o.resolver ?? ((nome: string) => resolver(nome, { all: true, verbatim: true }))
  return async (texto) => {
    const url = new URL(texto)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) throw new ErroDeBusca('O endereço do aplicativo precisa ser https, sem porta nem usuário.')
    if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw new ErroDeBusca('O endereço do aplicativo precisa ser um domínio.')
    const enderecos = await dns(url.hostname)
    if (!enderecos.length || !enderecos.every((e) => enderecoPublico(e.address))) throw new ErroDeBusca('O endereço do aplicativo não é público.')
    const fixo = enderecos[0]
    return new Promise<Documento>((ok, falhou) => {
      const req = request(
        url,
        {
          method: 'GET',
          headers: { accept: 'application/json', 'user-agent': 'heild-mcp' },
          signal: AbortSignal.timeout(TETO_MS),
          lookup: (_nome, opcoes, volta) => {
            if (typeof opcoes === 'object' && opcoes.all) (volta as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [fixo])
            else volta(null, fixo.address, fixo.family)
          },
        },
        (res) => {
          const falhar = (m: string) => {
            res.destroy()
            falhou(new ErroDeBusca(m))
          }
          if (res.statusCode !== 200) return falhar('O documento do aplicativo não respondeu 200.')
          if (!/^application\/([a-z0-9.+-]+\+)?json\b/i.test(res.headers['content-type'] ?? '')) return falhar('O documento do aplicativo não é JSON.')
          const partes: Buffer[] = []
          let tamanho = 0
          res.on('data', (b: Buffer) => {
            tamanho += b.length
            if (tamanho > TETO_BYTES) falhar('O documento do aplicativo é grande demais.')
            else partes.push(b)
          })
          res.on('error', falhou)
          res.on('end', () => {
            try {
              const cc = String(res.headers['cache-control'] ?? '')
              const idade = /max-age=(\d{1,9})/.exec(cc)
              ok({ corpo: JSON.parse(Buffer.concat(partes).toString('utf8')), validade: /no-(store|cache)/.test(cc) ? 0 : idade ? Number(idade[1]) : null })
            } catch {
              falhou(new ErroDeBusca('O documento do aplicativo não é JSON.'))
            }
          })
        },
      )
      req.on('error', falhou)
      req.end()
    })
  }
}
