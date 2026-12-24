import { isIP } from 'node:net'
import { segredoProprio } from '@heild/dominio'
import { chavePrivadaDoSelo } from '@heild/processos'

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
/** Fora do ambiente local: API aberta à rede, banco em outra máquina, projeto Supabase ou `NODE_ENV` de produção (`production`, `prod`). */
export const foraDoLocal = (e: Ambiente) => abertaARede(e) || bancoFora(e) || !!e.HEILD_SUPABASE_URL || !!e.HEILD_SUPABASE_JWKS_URL || /^prod/i.test(e.NODE_ENV ?? '')

const SEM_PROXY = 'nenhum'

/**
 * A lista de proxies confiáveis: só IP ou rede escrita por extenso. "Confiar em todos" (`true`, `*`,
 * `/0`, número de saltos) derruba a subida: qualquer um escolheria o próprio endereço no cabeçalho
 * e passaria pelos limites por endereço. O IPv4 também se escreve dentro do IPv6 (`::ffff:a.b.c.d`),
 * e a rede que o contém vale para ele: aí o mínimo é o mesmo do IPv4. `nenhum` declara que não há
 * proxy na frente.
 */
export function lerProxies(v: string | undefined): string[] {
  if (v?.trim() === SEM_PROXY) return []
  const lista = (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  for (const x of lista) {
    const [ip, rede, ...resto] = x.split('/')
    const versao = isIP(ip)
    const maximo = versao === 4 ? 32 : 128
    const bits = rede === undefined ? maximo : /^\d{1,3}$/.test(rede) ? Number(rede) : -1
    const minimo = versao === 4 ? 8 : versao === 6 && alcancaIpv4(ip, bits) ? 96 + 8 : 16
    if (!versao || resto.length || bits < minimo || bits > maximo) throw new Error(`HEILD_PROXIES_CONFIAVEIS: "${x}" não vale. Use IPs ou redes por extenso (ex.: 10.0.0.5, 10.1.0.0/16), nunca "todos"; sem proxy, "nenhum".`)
  }
  return lista
}

/** A rede IPv6 tem em comum com `::ffff:0:0/96` (o IPv4 mapeado) algum endereço? Na dúvida, sim. */
function alcancaIpv4(ip: string, bits: number): boolean {
  if (bits < 0 || bits > 128 || !URL.canParse(`http://[${ip}]`)) return true
  // O URL devolve a forma canônica, só com grupos em hexadecimal.
  const [antes, depois] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::')
  const grupos = (x: string | undefined) => (x ? x.split(':') : [])
  const zeros = Array<string>(8 - grupos(antes).length - grupos(depois).length).fill('0')
  const n = BigInt('0x' + [...grupos(antes), ...zeros, ...grupos(depois)].map((g) => g.padStart(4, '0')).join(''))
  const fora = BigInt(128 - Math.min(bits, 96))
  return n >> fora === (0xffffn << 32n) >> fora
}

const SEGREDO_CARTAO_LOCAL = 'segredo-local-dos-cartoes-nao-usar-fora-daqui'
const SEGREDO_CARTAO_SISTEMA_LOCAL = 'segredo-local-dos-cartoes-do-sistema-nao-usar-fora-daqui'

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
  if (foraDoLocal(e) && !segredoProprio(s))
    throw new Error('Defina HEILD_SEGREDO_TOKEN (32 caracteres ou mais, sorteado): fora do ambiente local o servidor não usa o segredo padrão, que está no repositório.')
  return s
}

export const config = {
  porta: Number(env.HEILD_API_PORTA ?? 8787),
  host: env.HEILD_API_HOST ?? '127.0.0.1',
  /** Proxies de quem se aceita o `X-Forwarded-For` (IPs ou redes, por vírgula). Vazio: ninguém. */
  proxiesConfiaveis: lerProxies(env.HEILD_PROXIES_CONFIAVEIS),
  /** Alguém disse quais são os proxies, ou que não há? Sem isso o MCP aberto não sobe fora da demonstração. */
  proxiesDeclarados: !!env.HEILD_PROXIES_CONFIAVEIS?.trim(),
  /** Superusuário: só migração e semente (nunca o caminho de um pedido). */
  pgAdmin: env.HEILD_PG_URL_ADMIN ?? `postgres://postgres@127.0.0.1:${porta}/${nomeBanco}`,
  /** Papel da API: sem BYPASSRLS, sem privilégio em tabela; assume `api_executor` por transação. */
  pgApi: env.HEILD_PG_URL_API ?? `postgres://app_api:app_api_local@127.0.0.1:${porta}/${nomeBanco}`,
  /** O worker e as duas metades do cofre têm cada um o seu login, que só assume o papel dele. */
  pgWorker: env.HEILD_PG_URL_WORKER ?? `postgres://app_worker:app_worker_local@127.0.0.1:${porta}/${nomeBanco}`,
  pgCofre: env.HEILD_PG_URL_COFRE ?? `postgres://app_cofre:app_cofre_local@127.0.0.1:${porta}/${nomeBanco}`,
  pgDeposito: env.HEILD_PG_URL_DEPOSITO ?? `postgres://app_deposito:app_deposito_local@127.0.0.1:${porta}/${nomeBanco}`,
  nomeBanco,
  /** Segredo do token de demonstração (HS256). Em produção o token é o JWT do Supabase Auth (ES256, JWKS). */
  // Lido quando se usa: o worker carrega esta configuração, não usa o token e não recebe o segredo dele. A API confere na partida (`exigirSegredos`).
  get segredoToken() {
    return segredoDoToken(env)
  },
  /**
   * Segredo que assina os cartões de aprovação (HMAC): sem ele, quem escrevesse no banco poderia plantar um
   * cartão que executa. O mesmo em todas as instâncias. Trocar invalida os cartões pendentes (duram 48 h).
   */
  segredoCartao: env.HEILD_SEGREDO_CARTAO || SEGREDO_CARTAO_LOCAL,
  /**
   * O mesmo, só para o cartão que o sistema pede (a régua, BE-E7B). É o único dos dois que vai ao worker: com ele só se
   * assina cartão do sistema, e só das operações de `OPERACOES_DO_SISTEMA` (executor/assinatura.ts).
   */
  segredoCartaoSistema: env.HEILD_SEGREDO_CARTAO_SISTEMA || SEGREDO_CARTAO_SISTEMA_LOCAL,
  /**
   * Chave privada que assina a decisão do cartão (`pacotes/processos/src/selo.ts`), só neste processo: o
   * worker e o cofre conferem com a pública. Vazia só no desenvolvimento, e aí nada é selado.
   */
  chaveDoCartao: chavePrivadaDoSelo(env),
  foraDoLocal: foraDoLocal(env),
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

/**
 * Chamado na partida: a API não sobe com o segredo de desenvolvimento nem com um curto, fora da demonstração
 * e também na demonstração fora do ambiente local, a mesma regra do segredo do token.
 */
export function exigirSegredos(c: Pick<Config, 'demonstracao' | 'foraDoLocal' | 'segredoCartao' | 'segredoCartaoSistema' | 'chaveDoCartao'> = config): void {
  segredoDoToken(env)
  if (c.demonstracao && !c.foraDoLocal) return
  if (!segredoProprio(c.segredoCartao)) throw new Error('Defina HEILD_SEGREDO_CARTAO com 32 caracteres ou mais, e nenhum dos segredos do repositório (por exemplo, `openssl rand -hex 32`): é o que assina os cartões de aprovação.')
  exigirSegredoDoSistema(c)
  if (c.segredoCartao === c.segredoCartaoSistema) throw new Error('HEILD_SEGREDO_CARTAO e HEILD_SEGREDO_CARTAO_SISTEMA têm de ser diferentes: o segundo vai ao worker, e com o primeiro ele assinaria cartão de pessoa.')
  if (!c.chaveDoCartao) throw new Error('Defina HEILD_CARTAO_CHAVE_PRIVADA (Ed25519 em base64, DER PKCS8; docs/backend/entregas/BE-E4A.md diz como sortear o par): sem ela o worker e o cofre recusam todo cartão, porque ninguém assina a decisão.')
}

/** O worker, na partida: tem o segredo dos cartões do sistema, e não aceita o dos cartões de pessoa, que é só da API. A chave privada do selo, quem recusa é `seloDoWorker`. */
export function exigirSegredosDoWorker(c: Pick<Config, 'demonstracao' | 'foraDoLocal' | 'segredoCartaoSistema'>, ambiente: { HEILD_SEGREDO_CARTAO?: string }): void {
  if (c.demonstracao && !c.foraDoLocal) return
  if (ambiente.HEILD_SEGREDO_CARTAO) throw new Error('Tire HEILD_SEGREDO_CARTAO do worker: com ele se assinaria cartão em nome de uma pessoa. Ele é só da API; o worker usa HEILD_SEGREDO_CARTAO_SISTEMA.')
  exigirSegredoDoSistema(c)
}

/** O segredo dos cartões que o sistema pede: é o que o worker da régua (E7-B) tem de ter. O dos cartões de pessoa e a chave do selo são da API, e nele não entram. */
export function exigirSegredoDoSistema(c: Pick<Config, 'demonstracao' | 'foraDoLocal' | 'segredoCartaoSistema'>): void {
  if (c.demonstracao && !c.foraDoLocal) return
  if (!segredoProprio(c.segredoCartaoSistema)) throw new Error('Defina HEILD_SEGREDO_CARTAO_SISTEMA com 32 caracteres ou mais, e nenhum dos segredos do repositório (por exemplo, `openssl rand -hex 32`): é o que assina os cartões que a régua pede. O mesmo na API e no worker.')
}
