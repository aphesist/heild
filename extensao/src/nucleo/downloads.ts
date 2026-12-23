/** Captura de downloads (EXTENSAO, 2.1): o que entra, como se classifica e quando dá para repetir. */
import type { Portal } from '../contrato.ts'
import { portalDaUrl } from './portais.ts'

export interface Baixado {
  url: string
  finalUrl?: string
  referrer?: string
}

/**
 * O portal de onde veio o arquivo, ou `null` (e aí a extensão esquece o download na hora).
 * O arquivo tem de vir da lista: pela URL, ou pela página de origem quando é `blob:` ou `data:`.
 */
export function portalDoDownload(d: Baixado, portais: Portal[]): Portal | null {
  const url = d.finalUrl || d.url
  return url.startsWith('data:') ? portalDaUrl(d.referrer, portais) : portalDaUrl(url, portais)
}

/** Só dá para buscar de novo o que é `https` num domínio da lista. */
export const podeRepetir = (url: string, portais: Portal[]) => url.startsWith('https:') && portalDaUrl(url, portais) !== null

export const nomeBase = (caminho: string) => caminho.split(/[\\/]/).pop() || 'arquivo'

export type TipoArquivo = 'guias' | 'recibos' | 'XML' | 'certidões' | 'relatórios' | 'outros'

const sem = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function classificar(nome: string, portal: string): TipoArquivo {
  const n = sem(nome)
  const tem = (...p: string[]) => p.some((x) => new RegExp(`(^|[^a-z])${x}`).test(n))
  if (n.endsWith('.xml')) return 'XML'
  if (tem('recibo', 'comprovante', 'protocolo')) return 'recibos'
  if (tem('certidao', 'cnd', 'crf')) return 'certidões'
  if (tem('das([^a-z]|$)', 'darf', 'dae([^a-z]|$)', 'gare', 'gnre', 'gfd', 'gps([^a-z]|$)', 'dam([^a-z]|$)', 'guia', 'boleto')) return 'guias'
  if (tem('relatorio', 'extrato', 'resumo') || /onvio/i.test(portal)) return 'relatórios'
  return 'outros'
}

/** Competência `AAAA-MM` escrita no nome do arquivo; sem ela, `undefined` (não se inventa). */
export function competenciaDoNome(nome: string): string | undefined {
  const mm = '(0[1-9]|1[0-2])'
  const a = nome.match(new RegExp(`(?<!\\d)(20\\d\\d)[-_. ]?${mm}(?!\\d)`))
  if (a) return `${a[1]}-${a[2]}`
  const b = nome.match(new RegExp(`(?<!\\d)${mm}[-_. ]?(20\\d\\d)(?!\\d)`))
  return b ? `${b[2]}-${b[1]}` : undefined
}

/** A cópia buscada de novo é o arquivo que a pessoa baixou? Página de erro ou de login não é. */
export function copiaConfere(o: { tamanhoBaixado: number; tamanho: number; tipo: string; nome: string }): boolean {
  if (o.tamanho <= 0) return false
  if (o.tipo.includes('text/html') && !/\.html?$/i.test(o.nome)) return false
  return o.tamanhoBaixado <= 0 || o.tamanhoBaixado === o.tamanho
}

/** O teto do servidor. */
export const TAMANHO_MAXIMO = 50 * 1024 * 1024
