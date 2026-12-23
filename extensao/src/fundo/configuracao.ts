/** A lista de portais e as chaves chegam como dado, com versão e hash (EXTENSAO, 3.4). */
import { ConfiguracaoDoServidor, hashDaConfiguracao, type Configuracao, type Portal } from '../contrato.ts'
import { dominiosForaDoManifesto, dominiosIgnorados, padraoDeHost, portaisDoServidor } from '../nucleo/portais.ts'
import { chamar, FalhaApi } from './api.ts'
import { gravar, ler } from './armazem.ts'

export async function atualizarConfiguracao() {
  const { vinculo, revogada, geracao } = await ler('vinculo', 'revogada', 'geracao')
  if (!vinculo || revogada) return
  let dados: unknown
  try {
    dados = await chamar('extensao.configuracao', {})
  } catch (e) {
    if (e instanceof FalhaApi) {
      if (e.status === null || e.status >= 500) await gravar({ semConexao: true })
      return
    }
    throw e
  }
  const c = ConfiguracaoDoServidor.safeParse(dados)
  // Fica a última boa: só troca se o esquema e o hash valerem.
  if (!c.success || c.data.hash !== (await hashDaConfiguracao(dados as Record<string, unknown>))) return
  const { versao, hash, ligada, portais, captura_downloads = null } = c.data
  if ((await ler('geracao')).geracao !== geracao) return
  await gravar({ configuracao: { versao, hash, ligada, portais: portaisDoServidor(portais), captura_downloads, ignorados: dominiosIgnorados(portais) }, semConexao: false })
  await registrarPortaisExtras()
  if (!captura_downloads?.ligada) await devolverDownloads()
}

/** Captura desligada ou desvínculo: a permissão de ver downloads volta para o navegador. */
export const devolverDownloads = () => Promise.resolve(chrome.permissions.remove({ permissions: ['downloads'] })).catch(() => {})

/** Antes da primeira lista do servidor não há portal: nada é capturado. */
export const portaisDe = (c: Configuracao | null): Portal[] => c?.portais ?? []

export const dominiosDoManifesto = () =>
  (chrome.runtime.getManifest().content_scripts?.[0]?.matches ?? []).map((m) => m.replace(/^https:\/\//, '').replace(/\/\*$/, ''))

/** Domínios que a lista trouxe depois da instalação: precisam do aceite do navegador. */
export async function dominiosExtras(): Promise<{ dominio: string; portal: string; permitido: boolean }[]> {
  const { configuracao } = await ler('configuracao')
  const extras = dominiosForaDoManifesto(portaisDe(configuracao), dominiosDoManifesto())
  return Promise.all(extras.map(async (e) => ({ ...e, permitido: await chrome.permissions.contains({ origins: [padraoDeHost(e.dominio)] }) })))
}

export async function registrarPortaisExtras() {
  const matches = (await dominiosExtras()).filter((e) => e.permitido).map((e) => padraoDeHost(e.dominio))
  const atuais = await chrome.scripting.getRegisteredContentScripts({ ids: ['portais-extras'] })
  if (atuais.length) await chrome.scripting.unregisterContentScripts({ ids: ['portais-extras'] })
  if (matches.length)
    await chrome.scripting.registerContentScripts([{ id: 'portais-extras', js: ['conteudo.js'], matches, allFrames: true, runAt: 'document_idle' }])
  await devolverPermissoes(matches)
}

/** Portal que saiu da lista (ou desvínculo): a permissão dele volta para o navegador. */
async function devolverPermissoes(emUso: string[]) {
  const fixas = new Set([...(chrome.runtime.getManifest().host_permissions ?? []), ...emUso])
  const { origins = [] } = await chrome.permissions.getAll()
  for (const o of origins)
    if (!fixas.has(o)) await chrome.permissions.remove({ origins: [o] }).catch(() => {})
}
