/** A conversa com a API: `POST /v1/ferramentas/{nome}` com o token do dispositivo, e a renovação dele. */
import { CABECALHO_VERSAO, RespostaErro, RespostaOk, SaidaRenovar } from '../contrato.ts'
import { ORIGEM_API } from '../ambiente.ts'
import { apagarChave, cifrar, decifrar } from './cofre.ts'
import { devolverDownloads, emSerie, gravar, ler } from './armazem.ts'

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

async function post(caminho: string, entrada: object, cabecalhos: Record<string, string>): Promise<unknown> {
  let r: Response
  try {
    r = await fetch(`${ORIGEM_API}${caminho}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CABECALHO_VERSAO]: versaoDaExtensao(), ...cabecalhos },
      // O servidor exige a versão também no corpo das chamadas da extensão.
      body: JSON.stringify(caminho.includes('/documento.') ? entrada : { ...entrada, versao_extensao: versaoDaExtensao() }),
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new FalhaApi(null, 'SEM_CONEXAO', 'Sem conexão com a Heild.')
  }
  await acertarRelogio(r.headers.get('date'))
  const corpo: unknown = await r.json().catch(() => null)
  const ok = RespostaOk.safeParse(corpo)
  if (r.ok && ok.success) {
    // Voltou a ser aceita (o servidor baixou a versão mínima): o estado sai.
    if ((await ler('desatualizada')).desatualizada) await gravar({ desatualizada: false })
    return ok.data.dados
  }
  const erro = RespostaErro.safeParse(corpo)
  const codigo = erro.success ? erro.data.codigo : 'RESPOSTA_INVALIDA'
  if (codigo === 'VERSAO_DESATUALIZADA') await gravar({ desatualizada: true })
  // Resposta fora do formato da API (um proxy no caminho, 2xx estranho) não decide nada: o item espera.
  throw new FalhaApi(r.ok || !erro.success ? 502 : r.status, codigo, erro.success ? erro.data.mensagem : 'A Heild respondeu de um jeito inesperado.')
}

/** O pulso leva a hora: com o relógio do computador errado, a Heild o descartaria. */
async function acertarRelogio(data: string | null) {
  const servidor = data ? Date.parse(data) : NaN
  if (!Number.isFinite(servidor)) return
  const diferenca = servidor - Date.now()
  const desvio = Math.abs(diferenca) > 90_000 ? Math.round(diferenca) : 0
  const antes = (await ler('desvio')).desvio
  if (desvio === antes || (desvio && antes && Math.abs(desvio - antes) < 30_000)) return
  await gravar({ desvio })
}

export interface Tokens {
  token: string
  expira_em: string
  renovacao: string
  renovacao_expira_em: string
}

export async function guardarTokens(t: Tokens) {
  await gravar({ renovacao: { ...(await cifrar(t.renovacao)), expira_em: t.renovacao_expira_em } })
  acesso = { token: t.token, expira: Date.parse(t.expira_em) }
}

/** Revogado o dispositivo, a extensão fica inerte e esquece o que ainda não enviou. */
export async function revogar() {
  acesso = null
  await apagarChave()
  await gravar({ revogada: true, renovacao: null, fila: [], recuo: null, pausa: null, semConexao: false })
  await chrome.storage.session.clear()
  await devolverDownloads()
}

export function esquecerAcesso() {
  acesso = null
}

/**
 * Giro do token: o anterior vale no servidor enquanto o sucessor nunca foi usado. Por isso, se
 * o service worker morrer entre a resposta e a gravação, a próxima renovação usa o que está
 * gravado e nada se perde. Logo depois de um giro (5 s), o anterior recebe 409: espera e tenta
 * de novo com o que estiver gravado então.
 */
const ESPERA_DO_GIRO_MS = 5_500
/** Uma renovação com o token que está gravado agora. */
async function renovarCom() {
  const { renovacao, geracao } = await ler('renovacao', 'geracao')
  if (!renovacao) throw new FalhaApi(401, 'SEM_SESSAO', 'A extensão não está vinculada.')
  const t = SaidaRenovar.parse(await post('/v1/extensao/token', { renovacao: await decifrar(renovacao) }, {}))
  // Vinculou ou desvinculou no meio: esta resposta é de antes.
  if ((await ler('geracao')).geracao !== geracao) throw new FalhaApi(503, 'VINCULO_MUDOU', 'O vínculo mudou: tente de novo.')
  // O token novo vai para o disco antes de qualquer uso; o antigo só sai nessa gravação.
  await guardarTokens({ token: t.token, expira_em: t.expira_em, renovacao: t.renovacao, renovacao_expira_em: t.renovacao_expira_em })
  return t.token
}

const emAndamento = (e: unknown) => e instanceof FalhaApi && e.codigo === 'RENOVACAO_EM_ANDAMENTO'

/** Na mesma série do vínculo e do desvínculo. */
export const SERIE_DO_VINCULO = 'renovacao'

export const renovar = () =>
  emSerie(SERIE_DO_VINCULO, async () => {
    if (acesso && acesso.expira - Date.now() > 30_000) return acesso.token
    try {
      try {
        return await renovarCom()
      } catch (e) {
        if (!emAndamento(e)) throw e
        await new Promise((r) => setTimeout(r, ESPERA_DO_GIRO_MS))
        return await renovarCom()
      }
    } catch (e) {
      if (!(e instanceof FalhaApi) || e.codigo === 'VERSAO_DESATUALIZADA' || e.codigo === 'SEM_SESSAO') throw e
      // Só a própria API, dizendo que a sessão não vale, apaga o vínculo.
      if (e.codigo === 'SESSAO_INVALIDA') {
        await revogar()
        throw e
      }
      // O resto não é recusa do que se ia enviar: o item fica na fila.
      throw new FalhaApi(e.status === null ? null : 503, e.codigo, 'Tente de novo em instantes.')
    }
  })

/** Chamada sem token: só o vínculo. */
export const chamarAberta = (nome: string, entrada: object) => post(`/v1/ferramentas/${nome}`, entrada, {})

/** Desliga, com o token dele, o dispositivo que um novo vínculo substituiu. */
export const desligarDispositivo = (token: string, dispositivo_id: string) =>
  post('/v1/ferramentas/extensao.desvincular', {}, { Authorization: `Bearer ${token}`, 'Idempotency-Key': `desvincular:${dispositivo_id}` })

export async function chamar(nome: string, entrada: object, chave?: string): Promise<unknown> {
  // O que se vai enviar é do vínculo de agora: trocado no meio, não sai com o token do outro.
  const { geracao } = await ler('geracao')
  const cabecalhos = async () => {
    const token = await renovar()
    if ((await ler('geracao')).geracao !== geracao) throw new FalhaApi(503, 'VINCULO_MUDOU', 'O vínculo mudou: tente de novo.')
    return { Authorization: `Bearer ${token}`, ...(chave ? { 'Idempotency-Key': chave } : {}) }
  }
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
