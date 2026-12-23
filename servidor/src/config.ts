/**
 * Configuração do servidor, toda por variável de ambiente (nada de segredo no código
 * fora dos valores de desenvolvimento LOCAL, que não valem fora da máquina).
 */
const env = process.env

const porta = Number(env.HEILD_PG_PORTA ?? 54329)
const nomeBanco = env.HEILD_PG_BANCO ?? 'heild'

type Ambiente = Record<string, string | undefined>
const DESTA_MAQUINA = ['localhost', '127.0.0.1', '::1', '[::1]']
/** `PGHOST` pode ser uma lista, e o que começa com barra é um soquete daqui. */
const hostDaqui = (h: string) => h.split(',').every((x) => DESTA_MAQUINA.includes(x) || x.startsWith('/'))
/** O banco configurado está em outra máquina? URL sem host usa o `PGHOST`, como o cliente do Postgres. Endereço que não se entende conta como fora. */
const bancoFora = (e: Ambiente) => [e.HEILD_PG_URL_API, e.HEILD_PG_URL_ADMIN].some((u) => u !== undefined && !hostDaqui((u ? (URL.parse(u)?.hostname ?? '?') : '') || e.PGHOST || 'localhost'))
/** A API atende fora desta máquina? Escuta vazia é a rede inteira. */
const abertaARede = (e: Ambiente) => e.HEILD_API_HOST !== undefined && !DESTA_MAQUINA.includes(e.HEILD_API_HOST)
/** Fora do ambiente local: API aberta à rede, banco em outra máquina, projeto Supabase ou `NODE_ENV=production`. */
const foraDoLocal = (e: Ambiente) => abertaARede(e) || bancoFora(e) || !!e.HEILD_SUPABASE_URL || !!e.HEILD_SUPABASE_JWKS_URL || e.NODE_ENV === 'production'

/**
 * A demonstração liga o login por papel e abre a porta genérica, então esquecê-la em produção abriria tudo.
 * Fora do ambiente local, `HEILD_DEMONSTRACAO` tem de estar escrita (0 ou 1) ou o servidor não sobe. Só a API
 * que atende a própria máquina, com o banco nela, assume demonstração.
 */
export function modoDemonstracao(e: Ambiente): boolean {
  const v = e.HEILD_DEMONSTRACAO
  if (v === '1' || v === '0') return v === '1'
  if (v) throw new Error(`HEILD_DEMONSTRACAO deve ser 0 ou 1 (veio "${v}").`)
  if (foraDoLocal(e)) throw new Error('Defina HEILD_DEMONSTRACAO: 0 em produção, 1 só para demonstração. Sem ela o servidor não sobe com a API aberta à rede (HEILD_API_HOST), banco em outra máquina, projeto Supabase ou NODE_ENV=production.')
  return true
}

/**
 * O segredo do token de demonstração. O valor padrão está no repositório, então qualquer um assinaria um
 * token com ele: fora do ambiente local o servidor não sobe sem um segredo próprio, de 32 caracteres ou mais.
 */
export const SEGREDO_LOCAL = 'segredo-local-de-desenvolvimento-nao-usar-fora-daqui'
export function segredoDoToken(e: Ambiente): string {
  const s = e.HEILD_SEGREDO_TOKEN || SEGREDO_LOCAL
  if (foraDoLocal(e) && (s === SEGREDO_LOCAL || s.length < 32))
    throw new Error('Defina HEILD_SEGREDO_TOKEN (32 caracteres ou mais, sorteado): fora do ambiente local o servidor não usa o segredo padrão, que está no repositório.')
  return s
}

export const config = {
  porta: Number(env.HEILD_API_PORTA ?? 8787),
  host: env.HEILD_API_HOST ?? '127.0.0.1',
  /** Superusuário: só migração e semente (nunca o caminho de um pedido). */
  pgAdmin: env.HEILD_PG_URL_ADMIN ?? `postgres://postgres@127.0.0.1:${porta}/${nomeBanco}`,
  /** Papel da API: sem BYPASSRLS, sem privilégio em tabela; assume `api_executor` por transação. */
  pgApi: env.HEILD_PG_URL_API ?? `postgres://app_api:app_api_local@127.0.0.1:${porta}/${nomeBanco}`,
  nomeBanco,
  /** Segredo do token de demonstração (HS256). Em produção o token é o JWT do Supabase Auth (ES256, JWKS). */
  segredoToken: segredoDoToken(env),
  /**
   * Autenticação de produção: o JWT do Supabase Auth (ES256/RS256), verificado pelo JWKS do
   * projeto. `HEILD_SUPABASE_URL` é a URL do projeto (https://<ref>.supabase.co, ou a stack
   * local do `supabase start`); o emissor esperado é `<url>/auth/v1` e o público,
   * `authenticated`. `HEILD_SUPABASE_JWKS_URL` troca o endereço das chaves (testes).
   */
  supabaseUrl: env.HEILD_SUPABASE_URL ? env.HEILD_SUPABASE_URL.replace(/\/$/, '') : null,
  supabaseJwksUrl: env.HEILD_SUPABASE_JWKS_URL ?? null,
  /**
   * Chave de serviço do projeto (só no servidor, nunca no navegador nem no repositório): é o que
   * convida por e-mail, cria o login sem e-mail e define a senha no primeiro acesso por código
   * (Admin API do Supabase Auth). Sem ela, fora da demonstração, criar conta é recusado com o motivo.
   */
  supabaseChaveServico: env.HEILD_SUPABASE_SERVICE_ROLE_KEY ?? null,
  /** Papéis que só entram com o segundo fator (`aal2`). O desenho pede o Administrador (STACK 3.2, PADROES API2). */
  // Decisão do Enzo de 15/11/2026: Administrador e Gestor definem o MFA no primeiro acesso.
  mfaPapeis: (env.HEILD_MFA_PAPEIS ?? 'administrador,gestor').split(',').map((x) => x.trim()).filter(Boolean),
  /** Liga login por papel, restaurar demonstração e o cabeçalho de integrante simulado. */
  demonstracao: modoDemonstracao(env),
  /**
   * Na demonstração a porta genérica (`/v1/operacoes`) aceita toda operação de repositório. Fora dela só o
   * que `REGRAS_DE_ESCRITA` permite; `1` fecha também na demonstração, para conferir a tela assim.
   */
  portaGenericaFechada: env.HEILD_PORTA_GENERICA_FECHADA === '1',
  /** Origens aceitas pelo CORS (o Vite do app). */
  origens: (env.HEILD_ORIGENS ?? 'http://localhost:6100,http://127.0.0.1:6100,http://localhost:5173').split(','),
  /**
   * Endereços (IP ou faixa CIDR, separados por vírgula) do balanceador na frente da API: só deles se aceita
   * o `X-Forwarded-For`. Vazio, vale o endereço da conexão, e atrás de um balanceador todo mundo divide o mesmo limite.
   */
  proxiesConfiaveis: (env.HEILD_PROXIES_CONFIAVEIS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
  logs: env.HEILD_LOGS ?? 'info',
  /** Validade do perfil em cache (ms). 0 desliga (os testes de regra leem o banco a cada pedido). */
  cachePerfilMs: Number(env.HEILD_CACHE_PERFIL_MS ?? 300_000),
  /** Intervalo da leitura da cauda de mudanças (SSE e invalidação do cache), em ms (ARQUITETURA 6.3: 250 a 500). */
  fluxoMs: Number(env.HEILD_FLUXO_MS ?? 400),
  /** Conexões de SSE abertas ao mesmo tempo por conta (API4). */
  fluxoPorConta: Number(env.HEILD_FLUXO_POR_CONTA ?? 5),
  /** Registro de leituras: tamanho máximo do lote e intervalo de gravação (STACK 8: até 500 ou a cada 2 s). */
  leituraLote: Number(env.HEILD_LEITURA_LOTE ?? 500),
  leituraMs: Number(env.HEILD_LEITURA_MS ?? 2_000),
  /** Tetos (ms). O pedido HTTP inteiro, cada consulta, a espera por trava e a transação parada. */
  tempoPedidoMs: Number(env.HEILD_TEMPO_PEDIDO_MS ?? 15_000),
  pgTempoConsultaMs: Number(env.HEILD_PG_TEMPO_CONSULTA_MS ?? 5_000),
  pgTempoTravaMs: Number(env.HEILD_PG_TEMPO_TRAVA_MS ?? 3_000),
  pgTempoTransacaoOciosaMs: Number(env.HEILD_PG_TEMPO_OCIOSA_MS ?? 10_000),
}

export type Config = typeof config
