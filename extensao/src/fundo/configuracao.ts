/** A lista de portais e as chaves chegam como dado, com versão e hash (EXTENSAO, 3.4). */
import { Configuracao, hashDaConfiguracao, type Portal } from '../contrato.ts'
import { casaDominio, padraoDeHost, PORTAIS_PADRAO } from '../nucleo/portais.ts'
import { chamar, FalhaApi } from './api.ts'
import { gravar, ler } from './armazem.ts'

const menorQue = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) < 0

export async function atualizarConfiguracao() {
  const { vinculo, revogada } = await ler('vinculo', 'revogada')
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
  const c = Configuracao.safeParse(dados)
  // Fica a última boa: só troca se o esquema e o hash valerem.
  if (!c.success || c.data.hash !== (await hashDaConfiguracao(c.data))) return
  await gravar({ configuracao: c.data, semConexao: false, desatualizada: menorQue(chrome.runtime.getManifest().version, c.data.versao_minima) })
  await registrarPortaisExtras()
}

export const portaisDe = (c: Configuracao | null): Portal[] => c?.portais ?? PORTAIS_PADRAO

export const dominiosDoManifesto = () =>
  (chrome.runtime.getManifest().content_scripts?.[0]?.matches ?? []).map((m) => m.replace(/^https:\/\//, '').replace(/\/\*$/, ''))

/** Domínios que a lista trouxe depois da instalação: precisam do aceite do navegador. */
export async function dominiosExtras(): Promise<{ dominio: string; portal: string; permitido: boolean }[]> {
  const { configuracao } = await ler('configuracao')
  const base = dominiosDoManifesto()
  const coberto = (d: string) => base.some((b) => b === d || casaDominio(d.replace(/^\*\./, ''), b))
  const extras = portaisDe(configuracao)
    .filter((p) => p.ligado)
    .flatMap((p) => p.dominios.filter((d) => !coberto(d)).map((dominio) => ({ dominio, portal: p.nome })))
  return Promise.all(extras.map(async (e) => ({ ...e, permitido: await chrome.permissions.contains({ origins: [padraoDeHost(e.dominio)] }) })))
}

export async function registrarPortaisExtras() {
  const matches = (await dominiosExtras()).filter((e) => e.permitido).map((e) => padraoDeHost(e.dominio))
  const atuais = await chrome.scripting.getRegisteredContentScripts({ ids: ['portais-extras'] })
  if (atuais.length) await chrome.scripting.unregisterContentScripts({ ids: ['portais-extras'] })
  if (matches.length)
    await chrome.scripting.registerContentScripts([{ id: 'portais-extras', js: ['conteudo.js'], matches, allFrames: true, runAt: 'document_idle' }])
}
