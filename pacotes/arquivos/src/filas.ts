/** As filas da E2. O pedido leva só ids: nome de arquivo, e-mail e link ficam no banco. */
export const FILAS_ARQUIVOS = {
  /** Confere tamanho, tipo e SHA-256 do que subiu. */
  conferir: 'documento.conferir',
  /** Texto, campos e miniatura (worker Python). */
  ler: 'documento.ler',
  /** Grava o original na pasta designada do escritório. */
  gravarOrigem: 'documento.gravar_origem',
  /** Busca o original no armazenamento do escritório para o cache de entrega. */
  buscarOrigem: 'documento.buscar_origem',
  /** A marca da pasta mudou: recalcula quem o cliente vê. */
  recalcular: 'documento.recalcular_visibilidade',
  /** Zip do mês com o manifesto. */
  pacote: 'documento.montar_pacote',
  varrer: 'armazenamento.varrer',
  /** Relógio: varreduras a cada 15 min e cópias vencidas. */
  relogio: 'armazenamento.relogio',
  email: 'email.enviar',
} as const

export interface JobDocumento { escritorio_id: string; documento_id: string }
export interface JobRaiz { escritorio_id: string; raiz_id: string }
export interface JobPacote { escritorio_id: string; pacote_id: string }
export interface JobRecalcular { escritorio_id: string; cliente_id: string | null }
export type ModeloEmail = 'convite_app' | 'empresa_nova' | 'documento_disponivel' | 'documentos_para_mim'
export interface JobEmail { escritorio_id: string; modelo: ModeloEmail; referencia: string; login_id?: string; documento_ids?: string[] }
