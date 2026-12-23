/** O estado mora no `chrome.storage`: o service worker pode ser encerrado a qualquer momento. */
import type { Configuracao } from '../contrato.ts'
import type { ClienteDoArquivo } from '../nucleo/downloads.ts'
import type { Vinculo } from '../nucleo/estado.ts'
import type { ItemFila } from '../nucleo/fila.ts'
import type { Pausa } from '../nucleo/pausa.ts'

export interface Local {
  vinculo: Vinculo | null
  renovacao: { iv: number[]; dados: number[]; expira_em: string } | null
  revogada: boolean
  desatualizada: boolean
  vinculandoDesde: number | null
  semConexao: boolean
  pausa: Pausa | null
  configuracao: Configuracao | null
  fila: ItemFila[]
  ultimoMinuto: string | null
  /** Espera depois de erro no envio. */
  recuo: { falhas: number; ate: number } | null
  ultimoLote: number
  /** Encolhe quando o servidor recusa um lote, até achar o item ruim. */
  tamanhoLote: number | null
  /** Muda a cada vínculo e desvínculo: resposta de antes não grava por cima. */
  geracao: number
  /** Quanto o relógio deste computador difere do da Heild, em ms. */
  desvio: number
  /** Sinais que a Heild descartou, para a pessoa saber. */
  descartes: { total: number; relogio: boolean; em: number } | null
  /** Desvinculou sem conseguir avisar o servidor: o dispositivo segue ativo lá. */
  semAviso: boolean
}

export interface Deteccao {
  cnpj: string
  inscricao?: string
  em: number
  aba?: number
}

export type SemCliente = 'sem_resposta' | 'sem_tarefa' | 'tarefa_sem_cliente'

export interface Pendente {
  id: number
  portal: string
  portalNome: string
  nome: string
  url: string
  tamanho: number
  em: number
  /** O que valia na hora do download: é o que decide o destino, não a hora do clique. */
  cliente: ClienteDoArquivo | null
  cnpjPortal: string | null
  cnpjsAntes: string[]
  /** Por que não há cliente. */
  semCliente?: SemCliente
  /** Escolhido pela pessoa na busca: vale mais que a tarefa. */
  escolhido?: ClienteDoArquivo
  /** O arquivo já foi buscado de novo uma vez: não se repete o pedido ao portal. */
  buscado?: boolean
}

export interface Sessao {
  /** Última tecla ou clique por aba: só o instante, nunca qual. */
  entradas: Record<string, number>
  deteccoes: Record<string, Deteccao[]>
  baixando: Record<string, Pendente>
  pendentes: Pendente[]
}

const PADRAO_LOCAL: Local = {
  vinculo: null,
  renovacao: null,
  revogada: false,
  desatualizada: false,
  vinculandoDesde: null,
  semConexao: false,
  pausa: null,
  configuracao: null,
  fila: [],
  ultimoMinuto: null,
  recuo: null,
  ultimoLote: 0,
  tamanhoLote: null,
  geracao: 0,
  desvio: 0,
  descartes: null,
  semAviso: false,
}
const PADRAO_SESSAO: Sessao = { entradas: {}, deteccoes: {}, baixando: {}, pendentes: [] }

export async function ler<K extends keyof Local>(...chaves: K[]): Promise<Pick<Local, K>> {
  const v = await chrome.storage.local.get(chaves)
  return Object.fromEntries(chaves.map((k) => [k, v[k] ?? PADRAO_LOCAL[k]])) as Pick<Local, K>
}
export const lerTudo = () => ler(...(Object.keys(PADRAO_LOCAL) as (keyof Local)[])) as Promise<Local>
export const gravar = (v: Partial<Local>) => chrome.storage.local.set(v)

export async function lerSessao<K extends keyof Sessao>(chave: K): Promise<Sessao[K]> {
  return ((await chrome.storage.session.get(chave))[chave] as Sessao[K] | undefined) ?? PADRAO_SESSAO[chave]
}
export const gravarSessao = (v: Partial<Sessao>) => chrome.storage.session.set(v)

/**
 * Os scripts de conteúdo não leem o armazenamento: nem a credencial, nem a fila. Um navegador
 * que recuse a trava não pode parar o resto da extensão.
 */
export async function trancarArmazem() {
  for (const area of [chrome.storage.local, chrome.storage.session]) {
    try {
      await area.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
    } catch (e) {
      console.warn('Heild: não deu para restringir o armazenamento.', e instanceof Error ? e.message : e)
    }
  }
}

/** Captura desligada, desvínculo ou revogação: a permissão de ver downloads volta para o navegador. */
export const devolverDownloads = () => Promise.resolve(chrome.permissions?.remove({ permissions: ['downloads'] })).catch(() => {})

/** Uma alteração de estado por vez: leitura e gravação não se atropelam. */
const travas = new Map<string, Promise<unknown>>()
export function emSerie<T>(nome: string, f: () => Promise<T>): Promise<T> {
  const p = (travas.get(nome) ?? Promise.resolve()).then(f, f)
  travas.set(
    nome,
    p.catch(() => {}),
  )
  return p
}
