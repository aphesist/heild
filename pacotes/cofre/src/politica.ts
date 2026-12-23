import { ErroCofre, type PedidoHttps, type PedidoPermitido, type PoliticaCapacidade, type PoliticaConector } from './contrato.ts'

const TIPOS_CERTIFICADO = new Set(['a1_cliente', 'ecnpj_escritorio'])
export const eCertificado = (tipo: string) => TIPOS_CERTIFICADO.has(tipo)

const enderecoLimpo = (u: string): URL | null => {
  const url = URL.canParse(u) ? new URL(u) : null
  return url && url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') && !url.hash ? url : null
}

const escaparRegex = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** `/clientes/{id}` vira um padrão em que cada `{}` é um trecho, sem barra nem barra codificada. */
const padraoDoCaminho = (caminho: string) =>
  new RegExp(`^${caminho.split(/\{[a-z_]+\}/).map(escaparRegex).join("(?:(?!%2[fF]|%5[cC])[A-Za-z0-9._~!$&'()*+,;=:@%-]){1,300}")}$`)

/** Separa host e caminho do modelo: o `{id}` não sobrevive ao `new URL`. */
function modelo(url: string): { host: string; caminho: string } | null {
  const m = /^https:\/\/([a-z0-9.-]+)(\/[^?#\s]*)$/.exec(url)
  return m ? { host: m[1]!, caminho: m[2]! } : null
}

/** O que há de errado numa política. Vazio: pode usar. Roda ao definir o conector e de novo quando o cofre sobe. */
export function errosDaPolitica(id: string, p: PoliticaConector): string[] {
  const erros: string[] = []
  for (const [nome, c] of Object.entries(p.capacidades)) {
    const onde = `${id}.${nome}`
    for (const q of c.pedidos) {
      const m = modelo(q.url)
      if (!m) erros.push(`${onde}: endereço inválido: ${q.url}`)
      else if (!p.hosts.includes(m.host)) erros.push(`${onde}: ${m.host} não está nos hosts do conector`)
      if (!q.autenticacao.length) erros.push(`${onde}: pedido autenticado sem forma de autenticação`)
      for (const a of q.autenticacao) {
        if (a.forma === 'mtls' && !c.tipos.some(eCertificado)) erros.push(`${onde}: certificado na conexão sem credencial de certificado`)
        if (!('url_token' in a)) continue
        const t = enderecoLimpo(a.url_token)
        if (!t || !p.hosts.includes(t.hostname)) erros.push(`${onde}: o endereço do token não está nos hosts do conector`)
      }
    }
    if (c.assina && !c.tipos.some(eCertificado)) erros.push(`${onde}: assina sem credencial de certificado`)
    if (c.assina?.evento_nfe.some((e) => e !== 'ciencia') && !c.cartao) erros.push(`${onde}: manifestação conclusiva exige cartão`)
  }
  return erros
}

/** O pedido declarado que casa com este. O host fora da lista e o caminho fora do modelo dão o mesmo erro. */
export function acharPedido(politica: PoliticaConector, cap: PoliticaCapacidade, p: Pick<PedidoHttps, 'metodo' | 'url'>): PedidoPermitido {
  const url = enderecoLimpo(p.url)
  const achado =
    url && politica.hosts.includes(url.hostname)
      ? cap.pedidos.find((q) => {
          const m = modelo(q.url)!
          return q.metodo === p.metodo && m.host === url.hostname && padraoDoCaminho(m.caminho).test(url.pathname) && [...url.searchParams.keys()].every((k) => q.consulta?.includes(k))
        })
      : undefined
  if (!achado) throw new ErroCofre('HOST_NAO_PERMITIDO', 'O endereço ou o método não está entre os desta capacidade.')
  return achado
}
