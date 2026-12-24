import { ErroCofre, type Ambiente, type Autenticacao, type PedidoHttps, type PedidoPermitido, type PoliticaCapacidade, type PoliticaConector } from './contrato.ts'

const TIPOS_CERTIFICADO = new Set(['a1_cliente', 'ecnpj_escritorio'])
export const eCertificado = (tipo: string) => TIPOS_CERTIFICADO.has(tipo)
/** Os que guardam campos, e podem trazer junto o certificado que o fornecedor emitiu. */
const TIPOS_COM_CAMPOS = new Set(['token_api', 'oauth', 'chave_nuvem'])
const doFornecedor = (a: Autenticacao) => a.forma === 'mtls' && a.emissor === 'fornecedor'
/** Este pedido se apresenta com o certificado que o fornecedor emitiu? */
export const pedeCertificadoDoFornecedor = (autenticacao: Autenticacao[]) => autenticacao.some(doFornecedor)

/**
 * O que o conector faz com o certificado que o fornecedor emite: `exige` (nenhum pedido anda sem ele),
 * `aceita` (só parte dos pedidos usa) ou `nao_usa`.
 */
export function certificadoDoFornecedor(p: PoliticaConector, tipo: string): 'exige' | 'aceita' | 'nao_usa' {
  const pedidos = Object.values(p.capacidades).filter((c) => c.tipos.some((t) => t === tipo)).flatMap((c) => c.pedidos)
  const usam = pedidos.filter((q) => pedeCertificadoDoFornecedor(q.autenticacao)).length
  return !usam ? 'nao_usa' : usam === pedidos.length ? 'exige' : 'aceita'
}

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

/** Em que ambiente este pedido vale: o declarado ou o do host. `null`: o host é dos dois e o pedido não disse. */
function ambienteDe(p: PoliticaConector, q: PedidoPermitido): Ambiente | null {
  const host = modelo(q.url)?.host ?? ''
  const [producao, teste] = [p.hosts.includes(host), Boolean(p.hosts_teste?.includes(host))]
  return producao && teste ? (q.ambiente ?? null) : teste ? 'teste' : 'producao'
}

/** O que há de errado numa política. Vazio: pode usar. Roda ao definir o conector e de novo quando o cofre sobe. */
export function errosDaPolitica(id: string, p: PoliticaConector): string[] {
  const erros: string[] = []
  const hosts = [...p.hosts, ...(p.hosts_teste ?? [])]
  for (const [nome, c] of Object.entries(p.capacidades)) {
    const onde = `${id}.${nome}`
    for (const q of c.pedidos) {
      const m = modelo(q.url)
      if (!m) erros.push(`${onde}: endereço inválido: ${q.url}`)
      else if (!hosts.includes(m.host)) erros.push(`${onde}: ${m.host} não está nos hosts do conector`)
      else if (!ambienteDe(p, q)) erros.push(`${onde}: ${m.host} atende produção e teste; o pedido tem de dizer o ambiente`)
      if (q.so_pergunta && !c.cartao) erros.push(`${onde}: \`so_pergunta\` dispensa o cartão, e esta capacidade não tem um`)
      if (q.so_pergunta && (q.metodo === 'GET' || !/^[A-Za-z]\w*$/.test(q.so_pergunta.elemento) || !q.so_pergunta.campo)) erros.push(`${onde}: \`so_pergunta\` diz em que elemento do corpo está o que se pergunta`)
      // Pelo endereço o cofre separa a pergunta do ato: o mesmo não pode ser os dois.
      if (q.so_pergunta && c.pedidos.some((o) => !o.so_pergunta && o.metodo === q.metodo && o.url === q.url)) erros.push(`${onde}: ${q.url} está como pergunta e como ato`)
      if (q.autenticacao.filter((a) => a.forma === 'mtls').length > 1) erros.push(`${onde}: a conexão leva um certificado só`)
      if (!q.autenticacao.length) erros.push(`${onde}: pedido autenticado sem forma de autenticação`)
      for (const a of q.autenticacao) {
        // Com `_`: é assim que o Asaas chama o dele (`access_token`).
        if (a.forma === 'cabecalho' && !/^[A-Za-z0-9_-]{1,60}$/.test(a.nome)) erros.push(`${onde}: nome de cabeçalho inválido: ${a.nome}`)
        if (a.forma === 'mtls' && !c.tipos.some(doFornecedor(a) ? (t) => TIPOS_COM_CAMPOS.has(t) : eCertificado)) erros.push(`${onde}: certificado na conexão sem credencial ${doFornecedor(a) ? 'que o guarde' : 'de certificado'}`)
        if (!('url_token' in a)) continue
        const t = enderecoLimpo(a.url_token)
        if (!t || !hosts.includes(t.hostname)) erros.push(`${onde}: o endereço do token não está nos hosts do conector`)
        // O id e o segredo de produção não podem ir para o endereço de teste, nem o contrário.
        else if (!((ambienteDe(p, q) === 'teste' ? p.hosts_teste : p.hosts) ?? []).includes(t.hostname)) erros.push(`${onde}: o endereço do token é do outro ambiente`)
      }
    }
    if (c.assina && !c.tipos.some(eCertificado)) erros.push(`${onde}: assina sem credencial de certificado`)
    if (c.assina?.evento_nfe.some((e) => e !== 'ciencia') && !c.cartao) erros.push(`${onde}: manifestação conclusiva exige cartão`)
  }
  return erros
}

/**
 * Do que o corpo pergunta. O elemento aparece uma vez só, sem prefixo nem atributo: qualquer outra forma de
 * escrevê-lo (repetido, em comentário, em outro espaço de nomes) não é a que os conectores montam.
 */
export function assuntoDaPergunta(corpo: PedidoHttps['corpo'], elemento: string): string | null {
  const texto = typeof corpo === 'string' ? corpo : Buffer.from(corpo ?? []).toString('utf8')
  const m = new RegExp(`<${elemento}>([^<>&]{1,300})</${elemento}>`).exec(texto)
  return m && texto.split(elemento).length === 3 ? m[1]! : null
}

/** O pedido declarado que casa com este, no ambiente da conexão. Host fora da lista, caminho fora do modelo e ambiente trocado dão o mesmo erro. */
export function acharPedido(politica: PoliticaConector, cap: PoliticaCapacidade, p: Pick<PedidoHttps, 'metodo' | 'url'>, ambiente: Ambiente): PedidoPermitido {
  const url = enderecoLimpo(p.url)
  const achado =
    url
      ? cap.pedidos.find((q) => {
          const m = modelo(q.url)!
          return ambienteDe(politica, q) === ambiente && q.metodo === p.metodo && m.host === url.hostname && padraoDoCaminho(m.caminho).test(url.pathname) && [...url.searchParams.keys()].every((k) => q.consulta?.includes(k))
        })
      : undefined
  if (!achado) throw new ErroCofre('HOST_NAO_PERMITIDO', 'O endereço ou o método não está entre os desta capacidade.')
  return achado
}
