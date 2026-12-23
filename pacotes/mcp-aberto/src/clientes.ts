import { z } from 'zod'
import type { Configuracao } from './config.ts'
import type { Buscador } from './busca-segura.ts'
import { iguais, novoSegredo, PREFIXO, sha256 } from './cripto.ts'
import { fornecedor, fornecedorDoRetorno, FORNECEDORES, lerRetorno, retornoLocal } from './fornecedores.ts'
import type { Sql, Tx } from './portas.ts'
import { umaLinha } from './texto.ts'

/**
 * Os aplicativos de fora. Dois caminhos, na ordem da especificação de 28/07/2026:
 *
 *  1. Documento de metadados (Client ID Metadata Document): o client_id é a URL https do documento.
 *     É o que o Claude e o ChatGPT usam. Fica em cache pelo tempo que a origem disser (5 min a 24 h).
 *  2. Registro dinâmico (RFC 7591), que a especificação mantém por compatibilidade: é o do Copilot
 *     Studio. Só entra quem tem retorno na lista do fornecedor.
 */
export interface Cliente {
  client_id: string
  tipo: 'documento' | 'registro'
  fornecedor: string
  nome: string
  redirecionamentos: string[]
  metodo_auth: 'none' | 'client_secret_post' | 'client_secret_basic'
  segredo_hash: string | null
}

export class ErroDeCliente extends Error {
  readonly codigo: 'invalid_client' | 'invalid_client_metadata' | 'invalid_redirect_uri' | 'temporarily_unavailable'
  constructor(codigo: ErroDeCliente['codigo'], mensagem: string) {
    super(mensagem)
    this.codigo = codigo
  }
}

/** O documento não abriu (diferente de abrir e não valer): quem já é conhecido segue com o que estava guardado. */
class DocumentoForaDoAr extends ErroDeCliente {
  constructor() {
    super('invalid_client', 'Não consegui ler o documento de metadados do aplicativo.')
  }
}

const MIN_CACHE = 300
const MAX_CACHE = 86_400
/** Documento fora do ar: por quanto tempo o já conhecido ainda vale depois de vencer. */
const FOLGA_CACHE_MS = 86_400_000
/** Por quanto tempo uma leitura que falhou não é repetida. */
const FALHA_MS = 3 * 60_000
const MAXIMO_FALHAS = 1_000

const DocumentoDoAplicativo = z.object({
  client_id: z.string(),
  client_name: z.string().min(1).max(200),
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
})

const comPapel = <T>(sql: Sql, fazer: (tx: Tx) => Promise<T>): Promise<T> =>
  sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return fazer(tx)
  }) as Promise<T>

/** O client_id é a URL de um documento num domínio da lista? Devolve o fornecedor. */
export function urlDeDocumento(id: string): string | null {
  if (!id.startsWith('https://') || id.length > 500 || !URL.canParse(id)) return null
  const u = new URL(id)
  if (u.href !== id || u.port || u.username || u.password || u.hash || u.search || u.pathname === '/') return null
  return FORNECEDORES.find((f) => f.documentos.includes(u.hostname))?.id ?? null
}

export type LeitorDeDocumentos = (url: string) => Promise<{ cliente: Cliente; validade: number }>

/**
 * Lê e confere o documento do aplicativo. A mesma URL só é buscada uma vez de cada vez, e a falha
 * fica guardada por alguns minutos: repetir o pedido não faz a Heild martelar o fornecedor.
 */
export function leitorDeDocumentos(buscar: Buscador, agora = Date.now): LeitorDeDocumentos {
  const andamento = new Map<string, ReturnType<LeitorDeDocumentos>>()
  const falhas = new Map<string, { ate: number; erro: unknown }>()
  return (url) => {
    const falha = falhas.get(url)
    if (falha && falha.ate > agora()) return Promise.reject(falha.erro)
    falhas.delete(url)
    const ja = andamento.get(url)
    if (ja) return ja
    const busca = lerDocumento(buscar, url)
      .catch((erro: unknown) => {
        if (falhas.size >= MAXIMO_FALHAS) falhas.delete(falhas.keys().next().value!)
        falhas.set(url, { ate: agora() + FALHA_MS, erro })
        throw erro
      })
      .finally(() => andamento.delete(url))
    andamento.set(url, busca)
    return busca
  }
}

async function lerDocumento(buscar: Buscador, id: string): ReturnType<LeitorDeDocumentos> {
  const doc = await buscar(id).catch(() => {
    throw new DocumentoForaDoAr()
  })
  const lido = DocumentoDoAplicativo.safeParse(doc.corpo)
  if (!lido.success || lido.data.client_id !== id) throw new ErroDeCliente('invalid_client', 'O documento de metadados do aplicativo não confere com o endereço dele.')
  const f = fornecedor(urlDeDocumento(id)!)!
  // O retorno do documento também precisa ser do fornecedor, ou desta máquina (aplicativo instalado).
  if (!lido.data.redirect_uris.every((u) => lerRetorno(u) && (f.retornos.some((r) => r.test(u)) || retornoLocal(u)))) throw new ErroDeCliente('invalid_client', 'O documento do aplicativo traz um retorno fora da lista do fornecedor.')
  return {
    cliente: { client_id: id, tipo: 'documento', fornecedor: f.id, nome: umaLinha(lido.data.client_name, 80) || f.nome, redirecionamentos: lido.data.redirect_uris, metodo_auth: 'none', segredo_hash: null },
    validade: Math.min(MAX_CACHE, Math.max(MIN_CACHE, doc.validade ?? 3_600)),
  }
}

/** `podeBuscar`: o limite próprio das buscas de endereço ainda não conhecido (o conhecido não gasta dele). */
export async function obterCliente(sql: Sql, c: Configuracao, ler: LeitorDeDocumentos, id: unknown, podeBuscar: () => boolean): Promise<Cliente> {
  if (typeof id !== 'string' || id.length < 8 || id.length > 500) throw new ErroDeCliente('invalid_client', 'Aplicativo desconhecido.')
  const [guardado] = await comPapel(sql, (tx) => tx`select client_id, tipo, fornecedor, nome, redirecionamentos, metodo_auth, segredo_hash, valido_ate from mcp_cliente where client_id = ${id}`)
  if (guardado?.tipo === 'registro') {
    // O aplicativo local só vale na demonstração, mesmo se o registro ficou no banco.
    if (guardado.fornecedor === 'local' && !c.aplicativoLocal) throw new ErroDeCliente('invalid_client', 'Aplicativo desconhecido.')
    return guardado as unknown as Cliente
  }
  if (!urlDeDocumento(id)) throw new ErroDeCliente('invalid_client', 'Este aplicativo não está na lista de assistentes aceitos pela Heild.')
  const valeAte = guardado ? Date.parse(String(guardado.valido_ate)) : 0
  if (valeAte > Date.now()) return guardado as unknown as Cliente
  if (!guardado && !podeBuscar()) throw new ErroDeCliente('temporarily_unavailable', 'Muitas tentativas em pouco tempo. Espere um minuto.')
  const lido = await ler(id).catch((e: unknown) => {
    if (e instanceof DocumentoForaDoAr && valeAte + FOLGA_CACHE_MS > Date.now()) return null
    throw e
  })
  if (!lido) return guardado as unknown as Cliente
  const { cliente, validade } = lido
  await comPapel(sql, (tx) => tx`
    insert into mcp_cliente (client_id, tipo, fornecedor, nome, redirecionamentos, metodo_auth, valido_ate)
    values (${id}, 'documento', ${cliente.fornecedor}, ${cliente.nome}, ${cliente.redirecionamentos}, 'none', ${new Date(Date.now() + validade * 1000).toISOString()})
    on conflict (client_id) do update set nome = excluded.nome, redirecionamentos = excluded.redirecionamentos, valido_ate = excluded.valido_ate`)
  return cliente
}

const Registro = z.object({
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
  client_name: z.string().max(200).optional(),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).max(10).optional(),
  response_types: z.array(z.string()).max(10).optional(),
})

/** Registro dinâmico: o segredo (de quem pede um) sai uma vez só e fica como hash. */
export async function registrarCliente(sql: Sql, c: Configuracao, corpo: unknown): Promise<Record<string, unknown>> {
  const r = Registro.safeParse(corpo)
  if (!r.success) throw new ErroDeCliente('invalid_client_metadata', 'Os metadados do aplicativo não seguem o formato do registro.')
  const d = r.data
  const donos = d.redirect_uris.map((u) => (lerRetorno(u) ? fornecedorDoRetorno(u, c.aplicativoLocal) : null))
  const dono = donos[0]
  if (!dono || donos.some((x) => x?.id !== dono.id)) throw new ErroDeCliente('invalid_redirect_uri', 'O endereço de retorno não está na lista de assistentes aceitos pela Heild.')
  if (d.grant_types && !d.grant_types.includes('authorization_code')) throw new ErroDeCliente('invalid_client_metadata', 'Só o fluxo authorization_code é aceito.')
  // RFC 7591: sem dizer, o padrão é client_secret_basic.
  const metodo = d.token_endpoint_auth_method ?? 'client_secret_basic'
  if (metodo !== 'none' && metodo !== 'client_secret_post' && metodo !== 'client_secret_basic') throw new ErroDeCliente('invalid_client_metadata', 'token_endpoint_auth_method: none, client_secret_post ou client_secret_basic.')
  const id = novoSegredo(PREFIXO.cliente)
  const segredo = metodo === 'none' ? null : novoSegredo(PREFIXO.segredo)
  // O nome declarado não prova nada: quem registra leva o nome do dono do endereço de retorno.
  const nome = (dono.id === 'local' && umaLinha(d.client_name ?? '', 80)) || dono.nome
  await comPapel(sql, async (tx) => {
    const [{ cabe }] = await tx`select heild_interno.mcp_vaga_de_registro(${c.maximoRegistros}) as cabe`
    if (!cabe) throw new ErroDeCliente('temporarily_unavailable', 'Há registros demais agora. Tente de novo mais tarde.')
    await tx`insert into mcp_cliente (client_id, tipo, fornecedor, nome, redirecionamentos, metodo_auth, segredo_hash)
      values (${id}, 'registro', ${dono.id}, ${nome}, ${d.redirect_uris}, ${metodo}, ${segredo ? sha256(segredo) : null})`
  })
  return {
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: nome,
    redirect_uris: d.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: metodo,
    ...(segredo ? { client_secret: segredo, client_secret_expires_at: 0 } : {}),
  }
}

/** Autentica o aplicativo no endpoint de token: público só com o client_id; confidencial, do jeito que registrou. */
export async function autenticarCliente(sql: Sql, c: Configuracao, ler: LeitorDeDocumentos, corpo: Record<string, string>, autorizacao: string | undefined, podeBuscar: () => boolean): Promise<Cliente> {
  let id: string | undefined = corpo.client_id
  let segredo: string | undefined = corpo.client_secret
  let metodo: Cliente['metodo_auth'] = segredo ? 'client_secret_post' : 'none'
  if (autorizacao !== undefined) {
    const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(autorizacao)
    const texto = m ? Buffer.from(m[1], 'base64').toString('utf8') : ''
    const corte = texto.indexOf(':')
    if (corte < 1 || segredo) throw new ErroDeCliente('invalid_client', 'Autenticação do aplicativo inválida.')
    const basico = { id: decodificar(texto.slice(0, corte)), segredo: decodificar(texto.slice(corte + 1)) }
    if (id !== undefined && id !== basico.id) throw new ErroDeCliente('invalid_client', 'Autenticação do aplicativo inválida.')
    id = basico.id
    segredo = basico.segredo
    metodo = 'client_secret_basic'
  }
  const cliente = await obterCliente(sql, c, ler, id, podeBuscar)
  const certo = cliente.metodo_auth === metodo && (metodo === 'none' || (!!segredo && !!cliente.segredo_hash && iguais(sha256(segredo), cliente.segredo_hash)))
  if (!certo) throw new ErroDeCliente('invalid_client', 'Autenticação do aplicativo inválida.')
  return cliente
}

const decodificar = (v: string) => {
  try {
    return decodeURIComponent(v.replace(/\+/g, ' '))
  } catch {
    return v
  }
}
