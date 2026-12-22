/** A conversa com a API: `POST /v1/ferramentas/{nome}` com o token do dispositivo, e a renovação dele. */
import { CABECALHO_VERSAO, RespostaErro, RespostaOk, SaidaRenovar } from '../contrato.ts'
import { ORIGEM_API } from '../ambiente.ts'
import { apagarChave, cifrar, decifrar } from './cofre.ts'
import { emSerie, gravar, gravarSessao, ler } from './armazem.ts'

/** Só na memória do service worker (EXTENSAO, 3.2): se ele for encerrado, renova. */
let acesso: { token: string; expira: number } | null = null

export class FalhaApi extends Error {
  constructor(
    /** `null`: não houve resposta (sem rede, tempo esgotado). */
    readonly status: number | null,
    readonly codigo: string,
    mensagem: string,
  ) {
    super(mensagem)
  }
}

export const versaoDaExtensao = () => chrome.runtime.getManifest().version

async function post(caminho: string, entrada: object, cabecalhos: Record<string, string>, prazo = 15_000): Promise<unknown> {
  let r: Response
  try {
    r = await fetch(`${ORIGEM_API}${caminho}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CABECALHO_VERSAO]: versaoDaExtensao(), ...cabecalhos },
      // O servidor exige a versão também no corpo das chamadas da extensão.
      body: JSON.stringify(caminho.includes('/documento.') ? entrada : { ...entrada, versao_extensao: versaoDaExtensao() }),
      credentials: 'omit',
      signal: AbortSignal.timeout(prazo),
    })
  } catch {
    throw new FalhaApi(null, 'SEM_CONEXAO', 'Sem conexão com a Heild.')
  }
  const corpo: unknown = await r.json().catch(() => null)
  const ok = RespostaOk.safeParse(corpo)
  if (r.ok && ok.success) return ok.data.dados
  const erro = RespostaErro.safeParse(corpo)
  const codigo = erro.success ? erro.data.codigo : 'RESPOSTA_INVALIDA'
  if (codigo === 'VERSAO_DESATUALIZADA') await gravar({ desatualizada: true })
  // Resposta 2xx fora do esquema é falha do servidor: o item espera na fila.
  throw new FalhaApi(r.ok ? 502 : r.status, codigo, erro.success ? erro.data.mensagem : 'A Heild respondeu de um jeito inesperado.')
}

export interface Tokens {
  token: string
  expira_em: string
  renovacao: string
  renovacao_expira_em: string
}

export async function guardarTokens(t: Tokens) {
  await gravar({ renovacao: { ...(await cifrar(t.renovacao)), expira_em: t.renovacao_expira_em }, renovando: null })
  acesso = { token: t.token, expira: Date.parse(t.expira_em) }
}

/** Revogado o dispositivo, a extensão fica inerte e esquece o que ainda não enviou. */
export async function revogar() {
  acesso = null
  await apagarChave()
  await gravar({ revogada: true, renovacao: null, renovando: null, fila: [], recuo: null, pausa: null, semConexao: false })
  await gravarSessao({ entradas: {}, deteccoes: {}, baixando: {}, pendentes: [] })
}

export function esquecerAcesso() {
  acesso = null
}

/**
 * O servidor tolera o token anterior por 10 s depois de girar. Por isso o prazo é curto, há
 * uma nova tentativa imediata e a marca `renovando` faz o service worker repetir ao acordar.
 */
async function pedirRenovacao(renovacao: string) {
  const pedir = () => post('/v1/extensao/token', { renovacao }, {}, 4_000)
  try {
    return await pedir()
  } catch (e) {
    if (e instanceof FalhaApi && e.status === null) return pedir()
    throw e
  }
}

export const renovar = () =>
  emSerie('renovacao', async () => {
    if (acesso && acesso.expira - Date.now() > 30_000) return acesso.token
    const { renovacao } = await ler('renovacao')
    if (!renovacao) throw new FalhaApi(401, 'SEM_SESSAO', 'A extensão não está vinculada.')
    try {
      const atual = await decifrar(renovacao)
      await gravar({ renovando: Date.now() })
      const t = SaidaRenovar.parse(await pedirRenovacao(atual))
      // O token novo vai para o disco antes de qualquer uso; o antigo só sai nessa gravação.
      await guardarTokens({ token: t.token, expira_em: t.expira_em, renovacao: t.renovacao ?? atual, renovacao_expira_em: t.renovacao_expira_em ?? renovacao.expira_em })
      return t.token
    } catch (e) {
      if (e instanceof FalhaApi && (e.status === 401 || e.status === 403)) await revogar()
      throw e
    }
  })

/** Chamada sem token: só o vínculo. */
export const chamarAberta = (nome: string, entrada: object) => post(`/v1/ferramentas/${nome}`, entrada, {})

export async function chamar(nome: string, entrada: object, chave?: string): Promise<unknown> {
  const cabecalhos = async () => ({ Authorization: `Bearer ${await renovar()}`, ...(chave ? { 'Idempotency-Key': chave } : {}) })
  const caminho = `/v1/ferramentas/${nome}`
  try {
    return await post(caminho, entrada, await cabecalhos())
  } catch (e) {
    if (!(e instanceof FalhaApi) || e.status !== 401) throw e
    // O token de acesso pode ter sido invalidado antes do prazo: renova uma vez.
    acesso = null
    return post(caminho, entrada, await cabecalhos())
  }
}
