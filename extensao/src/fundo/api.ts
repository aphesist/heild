/** A conversa com a API: sempre `POST /v1/ferramentas/{nome}`, com o token do dispositivo. */
import { CABECALHO_VERSAO, RespostaErro, RespostaOk, Tokens } from '../contrato.ts'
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

async function post(nome: string, entrada: unknown, cabecalhos: Record<string, string>): Promise<unknown> {
  let r: Response
  try {
    r = await fetch(`${ORIGEM_API}/v1/ferramentas/${nome}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CABECALHO_VERSAO]: chrome.runtime.getManifest().version, ...cabecalhos },
      body: JSON.stringify(entrada),
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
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

export async function guardarTokens(t: Tokens) {
  acesso = { token: t.token_acesso, expira: Date.parse(t.expira_em) }
  await gravar({ renovacao: { ...(await cifrar(t.token_renovacao)), expira_em: t.renovacao_expira_em } })
}

/** Revogado o dispositivo, a extensão fica inerte e esquece o que ainda não enviou. */
export async function revogar() {
  acesso = null
  await apagarChave()
  await gravar({ revogada: true, renovacao: null, fila: [], pausa: null, semConexao: false })
  await gravarSessao({ entradas: {}, deteccoes: {}, baixando: {}, pendentes: [] })
}

export function esquecerAcesso() {
  acesso = null
}

const renovar = () =>
  emSerie('renovacao', async () => {
    if (acesso && acesso.expira - Date.now() > 30_000) return acesso.token
    const { renovacao } = await ler('renovacao')
    if (!renovacao) throw new FalhaApi(401, 'SEM_SESSAO', 'A extensão não está vinculada.')
    try {
      const t = Tokens.parse(await post('extensao.renovar', { token_renovacao: await decifrar(renovacao) }, {}))
      await guardarTokens(t)
      return t.token_acesso
    } catch (e) {
      if (e instanceof FalhaApi && (e.status === 401 || e.status === 403)) await revogar()
      throw e
    }
  })

/** Chamada sem token: só o vínculo. */
export const chamarAberta = (nome: string, entrada: unknown) => post(nome, entrada, {})

export async function chamar(nome: string, entrada: unknown, chave?: string): Promise<unknown> {
  const cabecalhos = async () => ({ Authorization: `Bearer ${await renovar()}`, ...(chave ? { 'Idempotency-Key': chave } : {}) })
  try {
    return await post(nome, entrada, await cabecalhos())
  } catch (e) {
    if (!(e instanceof FalhaApi) || e.status !== 401) throw e
    // O token de acesso pode ter sido invalidado antes do prazo: renova uma vez.
    acesso = null
    return post(nome, entrada, await cabecalhos())
  }
}
