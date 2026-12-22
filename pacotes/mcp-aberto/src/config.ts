/**
 * Configuração do MCP aberto, por variável de ambiente. O endereço público vem daqui e nunca do
 * cabeçalho Host: é ele que assina os metadados, o `iss` e a audiência do token.
 */
export interface Configuracao {
  /** Emissor (origem pública da API, sem barra no fim). */
  emissor: string
  /** O recurso: a URL que a pessoa cola no assistente. */
  recurso: string
  /** Assina o pedido de autorização entre o login e o consentimento (10 min). */
  segredo: string
  supabaseUrl: string | null
  /** Chave publicável do projeto (login com senha pela tela de consentimento). */
  supabaseChavePublica: string | null
  /** Aceita aplicativo desta máquina (retorno em localhost) no registro dinâmico: só na demonstração. */
  aplicativoLocal: boolean
  /** Tentativas de login por conta na tela de consentimento. */
  entradasPorMinuto: number
  porConexaoMinuto: number
  porEscritorioMinuto: number
  acessoSegundos: number
  conexaoDias: number
  codigoSegundos: number
  maximoPropostasPendentes: number
  /** Teto da resposta de uma ferramenta, em caracteres (~4 por token; AGENTICO: 1.500 tokens por resposta compacta). */
  tetoResposta: number
}

export const CAMINHO_MCP = '/mcp/aberto'

/** Lê o ambiente. Nulo: falta endereço público ou segredo fora da demonstração, e o MCP aberto não sobe. */
export function configuracaoDoAmbiente(o: { demonstracao: boolean; porta: number; supabaseUrl: string | null }, env: Record<string, string | undefined> = process.env): Configuracao | null {
  const publico = env.HEILD_MCP_URL_PUBLICA?.replace(/\/+$/, '')
  const segredo = env.HEILD_MCP_SEGREDO
  if (!o.demonstracao && (!publico || !segredo)) return null
  const emissor = publico ?? `http://localhost:${o.porta}`
  const u = new URL(emissor)
  if (u.origin !== emissor) throw new Error('HEILD_MCP_URL_PUBLICA é só a origem (https://api.exemplo.com.br), sem caminho.')
  if (!o.demonstracao && u.protocol !== 'https:') throw new Error('HEILD_MCP_URL_PUBLICA precisa ser https.')
  if (!o.demonstracao && segredo!.length < 32) throw new Error('HEILD_MCP_SEGREDO precisa de pelo menos 32 caracteres.')
  return {
    emissor,
    recurso: `${emissor}${CAMINHO_MCP}`,
    segredo: segredo ?? 'segredo-local-do-mcp-aberto-so-para-demonstracao',
    supabaseUrl: o.supabaseUrl,
    supabaseChavePublica: env.HEILD_SUPABASE_PUBLISHABLE_KEY ?? null,
    aplicativoLocal: o.demonstracao,
    entradasPorMinuto: 10,
    porConexaoMinuto: Number(env.HEILD_MCP_LIMITE_CONEXAO ?? 120),
    porEscritorioMinuto: Number(env.HEILD_MCP_LIMITE_ESCRITORIO ?? 600),
    acessoSegundos: 15 * 60,
    conexaoDias: 90,
    codigoSegundos: 60,
    maximoPropostasPendentes: Number(env.HEILD_MCP_PROPOSTAS_PENDENTES ?? 30),
    tetoResposta: 6_000,
  }
}
