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

/**
 * Competência `AAAA-MM` sugerida pelo nome do arquivo, só quando o ano e o mês não fazem parte
 * de uma data completa (`DAS_2026-12-20` diz o dia em que foi gerado, não a competência).
 * A pessoa vê e corrige antes de guardar.
 */
export function competenciaDoNome(nome: string): string | undefined {
  const mm = '(0[1-9]|1[0-2])'
  const dia = '(?:0?[1-9]|[12]\\d|3[01])'
  const a = nome.match(new RegExp(`(?<!\\d)(?<!(?<!\\d)${dia}[-_. ])(20\\d\\d)[-_. ]?${mm}(?!\\d)(?![-_. ]${dia})`))
  if (a) return `${a[1]}-${a[2]}`
  const b = nome.match(new RegExp(`(?<!\\d)(?<!(?<!\\d)${dia}[-_. ])${mm}[-_. ]?(20\\d\\d)(?!\\d)(?![-_. ]${dia}(?!\\d))`))
  return b ? `${b[2]}-${b[1]}` : undefined
}

export interface ClienteDoArquivo {
  id: string
  nome: string
  /** `null`: pessoa física ou cadastro sem CNPJ. */
  cnpj: string | null
}

export interface SituacaoDoDestino {
  /** O cliente da tarefa quando o arquivo foi baixado. */
  noDownload: ClienteDoArquivo | null
  /** O cliente da tarefa agora. */
  agora: ClienteDoArquivo | null
  /** O CNPJ que a aba do download mostrava naquele momento: o único do portal que confirma. */
  cnpjPortal: string | null
  /** CNPJs vistos antes neste portal, em qualquer aba: só servem para bloquear. */
  cnpjsAntes: string[]
  /** Sem o tamanho do download não se sabe se é o mesmo arquivo: só o CNPJ lido nele confirma. */
  exigirArquivo?: boolean
}

export type Bloqueio = 'sem_cliente' | 'cliente_mudou' | 'sem_cnpj' | 'arquivo_diverge' | 'portal_diverge' | 'varias_empresas' | 'sem_confirmacao'

export type Destino = { bloqueio: Bloqueio } | { cliente: ClienteDoArquivo; conferido: boolean }

/**
 * Para onde sugerir guardar. Só sugere com confirmação: o CNPJ do cliente como único no arquivo,
 * ou a aba do download mostrando esse CNPJ. Na dúvida não sugere: arquivo no cliente errado é o
 * erro que não pode acontecer. Sem o arquivo (`cnpjsDoArquivo` omitido), só o que já dá para saber antes.
 */
export function conferirDestino(s: SituacaoDoDestino, cnpjsDoArquivo?: string[]): Destino {
  if (!s.noDownload || !s.agora) return { bloqueio: 'sem_cliente' }
  if (s.noDownload.id !== s.agora.id) return { bloqueio: 'cliente_mudou' }
  const cliente = s.agora
  // Pessoa física: não há o que conferir, então nem se busca o arquivo.
  if (!cliente.cnpj) return { bloqueio: 'sem_cnpj' }
  if (!cnpjsDoArquivo) return { cliente, conferido: false }
  const tem = cnpjsDoArquivo.includes(cliente.cnpj)
  if (cnpjsDoArquivo.length && !tem) return { bloqueio: 'arquivo_diverge' }
  // Com mais de um CNPJ (nota, relação de empresas) o arquivo não diz de quem é.
  if (tem && cnpjsDoArquivo.length === 1) return { cliente, conferido: true }
  const vistos = new Set([...s.cnpjsAntes, ...(s.cnpjPortal ? [s.cnpjPortal] : [])])
  if ([...vistos].some((c) => c !== cliente.cnpj)) return { bloqueio: vistos.size > 1 ? 'varias_empresas' : 'portal_diverge' }
  if (s.exigirArquivo || s.cnpjPortal !== cliente.cnpj) return { bloqueio: 'sem_confirmacao' }
  return { cliente, conferido: false }
}

/**
 * O cliente que a própria pessoa escolheu na busca. A escolha é explícita: o portal só avisa, mas
 * arquivo que traz CNPJ e não traz o do escolhido não sobe para ele.
 */
export function conferirEscolha(cliente: ClienteDoArquivo, cnpjsDoArquivo: string[]): Destino {
  const tem = !!cliente.cnpj && cnpjsDoArquivo.includes(cliente.cnpj)
  if (cliente.cnpj && cnpjsDoArquivo.length && !tem) return { bloqueio: 'arquivo_diverge' }
  return { cliente, conferido: tem && cnpjsDoArquivo.length === 1 }
}

/** A URL de envio só vale em `https` num dos hosts exatos do armazenamento. */
export function hostDeArmazenamento(url: string, hosts: string[]): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return u.protocol === 'https:' && hosts.includes(u.hostname)
}

/** A cópia buscada de novo é o arquivo que a pessoa baixou? Página de erro ou de login não é. */
export function copiaConfere(o: { tamanhoBaixado: number; tamanho: number; tipo: string; nome: string }): boolean {
  if (o.tamanho <= 0) return false
  if (o.tipo.includes('text/html') && !/\.html?$/i.test(o.nome)) return false
  return o.tamanhoBaixado <= 0 || o.tamanhoBaixado === o.tamanho
}

/** O teto do servidor. */
export const TAMANHO_MAXIMO = 50 * 1024 * 1024
