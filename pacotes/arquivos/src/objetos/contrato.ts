import type { UrlAssinada } from '../armazenamento/contrato.ts'
import type { RegraCors } from './cors.ts'

/**
 * Armazenamento de objetos da Heild (S3 em São Paulo na produção; pasta local no desenvolvimento).
 * Guarda só o que o ARMAZENAMENTO.md, seção 1, permite: texto extraído, miniatura e as duas cópias
 * de vida curta. O original é do escritório.
 *
 * Quem sobe e quem baixa fala direto com o armazenamento por URL pré-assinada; a API só assina.
 */
export interface PedidoPut {
  chave: string
  tipo_conteudo: string
  /** Entra na assinatura: o armazenamento recusa outro tamanho. */
  tamanho?: number
  /** SHA-256 em hexadecimal; entra na assinatura, e o armazenamento recusa outro conteúdo. */
  sha256?: string
  /** Recusa (412) se já existe objeto na chave: a URL não troca o que foi conferido. */
  uma_vez?: boolean
  validade_s: number
}

export interface PedidoGet {
  chave: string
  validade_s: number
  nome_arquivo?: string
  tipo_conteudo?: string
  /** `inline` só para o que o navegador mostra sem executar nada (PDF e imagem). */
  disposicao?: 'inline' | 'attachment'
}

export interface ObjetoGuardado {
  tamanho: number
  tipo_conteudo: string
}

export interface ArmazenamentoObjetos {
  assinarPut(p: PedidoPut): Promise<UrlAssinada>
  assinarGet(p: PedidoGet): Promise<UrlAssinada>
  /** Nulo se não existe. */
  cabecalho(chave: string): Promise<ObjetoGuardado | null>
  /** Lança `ObjetoGrande` antes de carregar além do teto. Nulo se não existe. */
  ler(chave: string, tamanho_maximo: number): Promise<Uint8Array | null>
  gravar(chave: string, bytes: Uint8Array, tipo_conteudo: string): Promise<void>
  /** Apagar o que não existe não é erro. */
  apagar(chave: string): Promise<void>
  /** Troca as regras de CORS do bucket inteiro. */
  definirCors(regras: RegraCors[]): Promise<void>
}

export class ObjetoGrande extends Error {}

/**
 * Prefixos do bucket. Regra de ciclo de vida do S3 em `tmp/entrega/` e `tmp/leitura/`: são cópias do
 * que está na pasta do escritório, e a regra é a rede de segurança se a limpeza do worker falhar.
 * Em `tmp/processamento/` nunca: ali fica o que subiu por aqui, e até chegar à pasta do escritório é o
 * único exemplar. Toda chave de lá nasce anotada em `envio_arquivo`, e a limpeza só esquece a chave
 * depois de apagar o objeto: não há órfão para a regra recolher.
 */
export const PREFIXOS = {
  processamento: 'tmp/processamento',
  leitura: 'tmp/leitura',
  entrega: 'tmp/entrega',
  texto: 'textos',
  miniatura: 'miniaturas',
} as const

/** O escritório vem logo depois do prefixo: é por ele que a chave do KMS é escolhida e a chave conferida. */
export const chaveDoObjeto = (prefixo: keyof typeof PREFIXOS, escritorio_id: string, nome: string) => `${PREFIXOS[prefixo]}/${encodeURIComponent(escritorio_id)}/${nome}`

export function escritorioDaChave(chave: string): string | null {
  for (const p of Object.values(PREFIXOS)) if (chave.startsWith(`${p}/`)) return decodeURIComponent(chave.slice(p.length + 1).split('/')[0] ?? '') || null
  return null
}

/** Última barreira antes de assinar ou ler: a chave tem de ser do escritório de quem pede. */
export function exigirChaveDoEscritorio(chave: string, escritorio_id: string) {
  if (escritorioDaChave(chave) !== escritorio_id) throw new Error('Objeto de outro escritório.')
}
