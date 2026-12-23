import { segredoProprio } from '@heild/dominio'
import { z } from 'zod'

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
  /**
   * Freio por endereço no MCP, antes de conferir o token. Alto de propósito: os escritórios todos
   * chegam pelos poucos endereços do fornecedor. Quem reparte o uso é o limite por conexão e por escritório.
   */
  porEnderecoMinuto: number
  porConexaoMinuto: number
  porEscritorioMinuto: number
  acessoSegundos: number
  conexaoDias: number
  /** Quanto tempo a renovação já trocada ainda serve: duas trocas ao mesmo tempo, ou resposta perdida. */
  renovacaoJanelaSegundos: number
  codigoSegundos: number
  maximoPropostasPendentes: number
  /** Registros dinâmicos sem conexão, no total. */
  maximoRegistros: number
  /** Teto da resposta de uma ferramenta, em caracteres (~4 por token; AGENTICO: 1.500 tokens por resposta compacta). */
  tetoResposta: number
}

export const CAMINHO_MCP = '/mcp/aberto'

const inteiro = (padrao: number, maximo: number) =>
  z
    .string()
    .regex(/^[1-9]\d{0,8}$/, 'precisa ser um número inteiro maior que zero')
    .transform(Number)
    .refine((n) => n <= maximo, `não pode passar de ${maximo}`)
    .default(padrao)

/** O ambiente, conferido na subida: valor malformado derruba, em vez de virar limite que não limita. */
const Ambiente = z.object({
  HEILD_MCP_URL_PUBLICA: z
    .string()
    .transform((v) => v.replace(/\/+$/, ''))
    .refine((v) => URL.canParse(v) && new URL(v).origin === v, 'é só a origem (https://api.exemplo.com.br), sem caminho')
    .optional(),
  HEILD_MCP_SEGREDO: z.string().min(32, 'precisa de pelo menos 32 caracteres').optional(),
  HEILD_SUPABASE_PUBLISHABLE_KEY: z.string().min(1, 'está vazia').optional(),
  HEILD_MCP_LIMITE_ENDERECO: inteiro(30_000, 1_000_000),
  HEILD_MCP_LIMITE_CONEXAO: inteiro(120, 100_000),
  HEILD_MCP_LIMITE_ESCRITORIO: inteiro(600, 1_000_000),
  HEILD_MCP_PROPOSTAS_PENDENTES: inteiro(30, 1_000),
  HEILD_MCP_REGISTROS_MAXIMO: inteiro(5_000, 1_000_000),
})

const SEGREDO_LOCAL = 'segredo-local-do-mcp-aberto-so-para-demonstracao'

/**
 * Lê o ambiente. Nulo: fora da demonstração falta o endereço público, o segredo ou a declaração dos
 * proxies (sem ela os limites por endereço não valem), e o MCP aberto não sobe. O segredo padrão está no
 * repositório: fora do ambiente local, nem a demonstração sobe com ele.
 */
export function configuracaoDoAmbiente(o: { demonstracao: boolean; foraDoLocal: boolean; porta: number; supabaseUrl: string | null; proxiesDeclarados: boolean }, env: Record<string, string | undefined> = process.env): Configuracao | null {
  const lido = Ambiente.safeParse(env)
  // Só o nome da variável e a regra: o valor (pode ser o segredo) não vai à mensagem.
  if (!lido.success) throw new Error(lido.error.issues.map((i) => `${String(i.path[0])}: ${i.message}.`).join(' '))
  const e = lido.data
  if (!o.demonstracao && (!e.HEILD_MCP_URL_PUBLICA || !o.proxiesDeclarados)) return null
  if (!o.demonstracao || o.foraDoLocal) {
    if (!e.HEILD_MCP_SEGREDO) return null
    if (!segredoProprio(e.HEILD_MCP_SEGREDO)) throw new Error('HEILD_MCP_SEGREDO: use 32 caracteres ou mais, e nenhum dos segredos do repositório; sorteie um (por exemplo, `openssl rand -hex 32`).')
  }
  const emissor = e.HEILD_MCP_URL_PUBLICA ?? `http://localhost:${o.porta}`
  if (!o.demonstracao && !emissor.startsWith('https:')) throw new Error('HEILD_MCP_URL_PUBLICA: precisa ser https.')
  return {
    emissor,
    recurso: `${emissor}${CAMINHO_MCP}`,
    segredo: e.HEILD_MCP_SEGREDO ?? SEGREDO_LOCAL,
    supabaseUrl: o.supabaseUrl,
    supabaseChavePublica: e.HEILD_SUPABASE_PUBLISHABLE_KEY ?? null,
    aplicativoLocal: o.demonstracao,
    entradasPorMinuto: 10,
    porEnderecoMinuto: e.HEILD_MCP_LIMITE_ENDERECO,
    porConexaoMinuto: e.HEILD_MCP_LIMITE_CONEXAO,
    porEscritorioMinuto: e.HEILD_MCP_LIMITE_ESCRITORIO,
    acessoSegundos: 15 * 60,
    conexaoDias: 90,
    renovacaoJanelaSegundos: 60,
    codigoSegundos: 60,
    maximoPropostasPendentes: e.HEILD_MCP_PROPOSTAS_PENDENTES,
    maximoRegistros: e.HEILD_MCP_REGISTROS_MAXIMO,
    tetoResposta: 6_000,
  }
}
