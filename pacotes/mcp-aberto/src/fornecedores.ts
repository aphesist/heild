/**
 * Os assistentes aceitos e os endereços de retorno de cada um, conferidos na documentação oficial
 * em 22/12/2026 (endereços e fontes em docs/backend/entregas/BE-MCP.md). A lista é fechada: um
 * aplicativo fora dela não registra nem chega à tela de consentimento, o que corta a pesca por
 * aplicativo falso. O Administrador aceita cada fornecedor (LGPD) ao ligar o MCP.
 */
export interface Fornecedor {
  id: string
  nome: string
  empresa: string
  /** Domínios que podem hospedar o documento de metadados do aplicativo (client_id é uma URL). */
  documentos: string[]
  /** Endereços de retorno aceitos, inteiros (sem prefixo solto nem curinga de domínio). */
  retornos: RegExp[]
}

export const FORNECEDORES: Fornecedor[] = [
  { id: 'anthropic', nome: 'Claude', empresa: 'Anthropic', documentos: ['claude.ai'], retornos: [/^https:\/\/claude\.ai\/api\/mcp\/auth_callback$/] },
  {
    id: 'openai',
    nome: 'ChatGPT',
    empresa: 'OpenAI',
    documentos: ['chatgpt.com'],
    retornos: [/^https:\/\/chatgpt\.com\/connector_platform_oauth_redirect$/, /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,120}$/],
  },
  { id: 'microsoft', nome: 'Copilot Studio', empresa: 'Microsoft', documentos: [], retornos: [/^https:\/\/global\.consent\.azure-apim\.net\/redirect\/[A-Za-z0-9._-]{1,200}$/] },
]

/** Aplicativo da própria máquina (testes e demonstração). Não aparece fora da demonstração. */
export const FORNECEDOR_LOCAL: Fornecedor = { id: 'local', nome: 'Aplicativo desta máquina', empresa: 'este computador', documentos: [], retornos: [] }

export const fornecedor = (id: string): Fornecedor | undefined => (id === 'local' ? FORNECEDOR_LOCAL : FORNECEDORES.find((f) => f.id === id))
export const fornecedoresDisponiveis = (local: boolean): Fornecedor[] => (local ? [...FORNECEDORES, FORNECEDOR_LOCAL] : FORNECEDORES)

/** `http://localhost:<porta>/...` ou `http://127.0.0.1:<porta>/...` (RFC 8252). */
export function retornoLocal(uri: string): boolean {
  const u = lerRetorno(uri)
  return !!u && u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
}

/** URI de retorno bem formada: absoluta, sem fragmento, sem usuário e escrita como o navegador a lê. */
export function lerRetorno(uri: string): URL | null {
  if (uri.length > 500 || !URL.canParse(uri)) return null
  const u = new URL(uri)
  if (uri.includes('#') || uri.includes('\\') || u.username || u.password) return null
  return u.href === uri || u.href === `${uri}/` ? u : null
}

/** O fornecedor de um retorno do registro dinâmico (nulo: não aceito). */
export function fornecedorDoRetorno(uri: string, local: boolean): Fornecedor | null {
  const f = FORNECEDORES.find((x) => x.retornos.some((r) => r.test(uri)))
  if (f) return f
  return local && retornoLocal(uri) ? FORNECEDOR_LOCAL : null
}

/**
 * O retorno pedido é um dos registrados? Comparação exata, letra por letra. A única folga é a da
 * RFC 8252 para aplicativo instalado: em localhost a porta muda a cada vez, e só ela.
 */
export function retornoConfere(pedido: string, registrados: string[]): boolean {
  if (registrados.includes(pedido)) return true
  if (!retornoLocal(pedido)) return false
  const p = new URL(pedido)
  return registrados.some((r) => {
    if (!retornoLocal(r)) return false
    const x = new URL(r)
    return x.hostname === p.hostname && x.pathname === p.pathname && x.search === p.search
  })
}
