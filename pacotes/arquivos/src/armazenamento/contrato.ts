import { z } from 'zod'

/**
 * Contrato do conector de armazenamento (docs/planos/apis/ARMAZENAMENTO.md, seções 1 a 3).
 *
 * Os arquivos ficam no armazenamento do escritório; a Heild guarda índice, texto e miniaturas.
 * Todo armazenamento (pasta local, agente do servidor do escritório, Drive, OneDrive...) entra
 * pela mesma interface, com quatro verbos: `listar`, `mudancas`, `obter` e `gravar`.
 *
 * Regras que valem para qualquer implementação:
 *   1. **Os bytes nunca passam por este contrato.** `obter` recebe uma URL pré-assinada de PUT e
 *      o conector envia o arquivo para lá; `gravar` recebe uma URL pré-assinada de GET e o
 *      conector baixa de lá. Assim o agente local (Go) e um conector de nuvem têm o mesmo fluxo,
 *      e a API nunca carrega arquivo.
 *   2. **Nunca apaga nem altera** arquivo do escritório. `gravar` só cria: se o nome já existe com
 *      outro conteúdo, grava ao lado com sufixo e avisa (`situacao: "com_sufixo"`).
 *   3. **Caminho é relativo à raiz**, com `/`, em NFC, sem `.` nem `..` (`caminhoValido`). O
 *      conector confere outra vez, do lado dele, que o caminho resolvido está dentro da raiz.
 *   4. `id_externo` identifica o arquivo na origem e **sobrevive a mover e renomear** quando a
 *      origem permite (id do Drive, índice do arquivo no NTFS, inode). Sem isso, é o caminho.
 *   5. Erro é sempre `ErroConector`, com código estável. Nada de nome de cliente no `message`.
 *
 * Os esquemas Zod são o formato no fio (JSON, snake_case), para o agente em Go: datas em ISO 8601
 * UTC, tamanhos em bytes, SHA-256 em hexadecimal minúsculo.
 */

export const VERSAO_CONTRATO = 1

export const LIMITES_CONECTOR = {
  /** Itens por página de `listar` e `mudancas` (o lote do índice do agente). */
  itens_por_pagina: 500,
  /** Teto por arquivo enviado para processar ou entregar. */
  tamanho_maximo: 50 * 1024 * 1024,
  /** Prazo da busca sob demanda; passou disso, `ORIGEM_INDISPONIVEL`. */
  prazo_obter_ms: 30_000,
  /** Intervalo da varredura das origens sem aviso de mudança. */
  varredura_ms: 15 * 60_000,
} as const

export const TIPOS_CONECTOR = ['pasta_local', 'agente_local', 'google_drive', 'onedrive', 'dropbox', 'box', 's3', 'webdav', 'sftp', 'plataforma'] as const
export type TipoConector = (typeof TIPOS_CONECTOR)[number]

// Itens -------------------------------------------------------------------------------------

/** Caminho relativo à raiz: `/` como separador, NFC, sem segmento vazio, `.`, `..`, `\` nem controle. */
export function caminhoValido(c: string): boolean {
  if (!c || c.length > 1024 || c !== c.normalize('NFC')) return false
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(c)) return false
  return c.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
}

export const CaminhoEsquema = z.string().min(1).max(1024).refine(caminhoValido, 'Caminho relativo à raiz, com "/", sem "." nem ".."')
export const Sha256Esquema = z.string().regex(/^[0-9a-f]{64}$/, 'SHA-256 em hexadecimal minúsculo')

export const ItemOrigemEsquema = z.object({
  raiz_id: z.string().min(1).max(200),
  id_externo: z.string().min(1).max(500),
  caminho: CaminhoEsquema,
  tamanho: z.number().int().nonnegative(),
  modificado_em: z.iso.datetime(),
  /** Tipo de conteúdo dito pela origem; a Heild não confia nele para decidir o que processar. */
  tipo_conteudo: z.string().max(200).nullable(),
  /** Hash já conhecido pela origem; nulo quando ela não calcula (a Heild calcula ao receber os bytes). */
  sha256: Sha256Esquema.nullable(),
  /** Marca de versão da origem (etag, revisão); muda quando o conteúdo muda. */
  versao_externa: z.string().max(200).nullable(),
})
export type ItemOrigem = z.infer<typeof ItemOrigemEsquema>

/**
 * `gravado` cobre criado, alterado e movido: traz o item como está agora, e quem recebe compara
 * com o índice pelo `id_externo` (hash ou versão diferente = versão nova; caminho diferente = movido).
 */
export const MudancaOrigemEsquema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('gravado'), item: ItemOrigemEsquema }),
  z.object({ tipo: z.literal('removido'), raiz_id: z.string().min(1).max(200), id_externo: z.string().min(1).max(500), em: z.iso.datetime() }),
])
export type MudancaOrigem = z.infer<typeof MudancaOrigemEsquema>

// Pedidos e respostas -----------------------------------------------------------------------

export const PedidoPaginaEsquema = z.object({
  raiz_id: z.string().min(1).max(200),
  /** Opaco e do conector; nulo começa do início. */
  cursor: z.string().max(4000).nullable(),
  limite: z.number().int().min(1).max(LIMITES_CONECTOR.itens_por_pagina),
})
export type PedidoPagina = z.infer<typeof PedidoPaginaEsquema>

export const PaginaItensEsquema = z.object({
  itens: z.array(ItemOrigemEsquema).max(LIMITES_CONECTOR.itens_por_pagina),
  /** Nulo na última página. */
  proximo: z.string().max(4000).nullable(),
  /**
   * Só na última página: de onde `mudancas` continua. Vale para o estado do INÍCIO da listagem.
   * Nulo na última página: a origem não avisa mudança, e cada varredura é uma listagem inteira.
   */
  cursor_mudancas: z.string().max(4000).nullable(),
})
export type PaginaItens = z.infer<typeof PaginaItensEsquema>

export const PaginaMudancasEsquema = z.object({
  mudancas: z.array(MudancaOrigemEsquema).max(LIMITES_CONECTOR.itens_por_pagina),
  /** Sempre presente: guardar só depois de gravar a página no índice (entrega ao menos uma vez). */
  cursor: z.string().max(4000),
  /** Há mais mudanças agora: chamar de novo sem esperar. */
  tem_mais: z.boolean(),
})
export type PaginaMudancas = z.infer<typeof PaginaMudancasEsquema>

/** URL pré-assinada pronta para usar: os cabeçalhos fazem parte da assinatura e vão como estão. */
export const UrlAssinadaEsquema = z.object({
  metodo: z.enum(['PUT', 'GET']),
  url: z.url(),
  cabecalhos: z.record(z.string(), z.string()),
  expira_em: z.iso.datetime(),
})
export type UrlAssinada = z.infer<typeof UrlAssinadaEsquema>

export const PedidoObterEsquema = z.object({
  raiz_id: z.string().min(1).max(200),
  id_externo: z.string().min(1).max(500),
  /** Último caminho conhecido: ajuda a achar; o `id_externo` manda quando a origem o entende. */
  caminho: CaminhoEsquema,
  /** Para onde o conector envia os bytes (PUT). */
  destino: UrlAssinadaEsquema,
  tamanho_maximo: z.number().int().positive(),
})
export type PedidoObter = z.infer<typeof PedidoObterEsquema>

/** O que foi de fato enviado. A Heild confere tamanho e hash no objeto recebido; não confia nestes. */
export const RespostaObterEsquema = z.object({
  tamanho: z.number().int().nonnegative(),
  sha256: Sha256Esquema,
  modificado_em: z.iso.datetime(),
  versao_externa: z.string().max(200).nullable(),
})
export type RespostaObter = z.infer<typeof RespostaObterEsquema>

export const PedidoGravarEsquema = z.object({
  raiz_id: z.string().min(1).max(200),
  /** Caminho desejado, dentro de uma pasta em que a Heild pode gravar. As pastas que faltam são criadas. */
  caminho: CaminhoEsquema,
  /** De onde o conector baixa os bytes (GET). */
  origem: UrlAssinadaEsquema,
  tamanho: z.number().int().nonnegative(),
  sha256: Sha256Esquema,
  tipo_conteudo: z.string().max(200),
})
export type PedidoGravar = z.infer<typeof PedidoGravarEsquema>

export const RespostaGravarEsquema = z.object({
  item: ItemOrigemEsquema,
  /**
   * `criado`: gravou no caminho pedido. `ja_existia`: havia um arquivo com o mesmo conteúdo
   * (repetir o pedido é seguro). `com_sufixo`: havia outro conteúdo; gravou ao lado, sem tocar nele.
   */
  situacao: z.enum(['criado', 'ja_existia', 'com_sufixo']),
})
export type RespostaGravar = z.infer<typeof RespostaGravarEsquema>

export const SaudeOrigemEsquema = z.object({
  disponivel: z.boolean(),
  visto_em: z.iso.datetime().nullable(),
  detalhe: z.string().max(300).nullable(),
})
export type SaudeOrigem = z.infer<typeof SaudeOrigemEsquema>

// Erros -------------------------------------------------------------------------------------

/** Código estável → se vale tentar de novo sem ninguém mexer em nada. */
export const ERROS_CONECTOR = {
  /** Servidor desligado, canal caído, prazo vencido. */
  ORIGEM_INDISPONIVEL: true,
  /** A origem pediu para esperar (`tentar_em_ms`). */
  LIMITE_ATINGIDO: true,
  /** O PUT ou o GET na URL pré-assinada falhou. */
  TRANSFERENCIA_FALHOU: true,
  /** Os bytes baixados não batem com o hash ou o tamanho do pedido: nada foi gravado. */
  CONTEUDO_DIVERGENTE: true,
  /** Autorização revogada ou vencida: uma pessoa precisa reconectar. */
  CREDENCIAL_RECUSADA: false,
  ARQUIVO_NAO_ENCONTRADO: false,
  ARQUIVO_GRANDE: false,
  /** Caminho fora da raiz ou, na escrita, fora das pastas permitidas. */
  FORA_DA_RAIZ: false,
  RAIZ_DESCONHECIDA: false,
  SEM_PERMISSAO: false,
  /** O cursor não serve mais: recomeçar por `listar`. */
  CURSOR_VENCIDO: false,
} as const
export type CodigoErroConector = keyof typeof ERROS_CONECTOR

export const ErroConectorEsquema = z.object({
  codigo: z.enum(Object.keys(ERROS_CONECTOR) as [CodigoErroConector, ...CodigoErroConector[]]),
  mensagem: z.string().max(300),
  tentar_em_ms: z.number().int().nonnegative().nullable(),
})

export class ErroConector extends Error {
  readonly codigo: CodigoErroConector
  readonly tentar_em_ms: number | null
  constructor(codigo: CodigoErroConector, mensagem: string, o: { tentar_em_ms?: number; causa?: unknown } = {}) {
    super(mensagem, o.causa === undefined ? undefined : { cause: o.causa })
    this.name = 'ErroConector'
    this.codigo = codigo
    this.tentar_em_ms = o.tentar_em_ms ?? null
  }
  get repetivel() {
    return ERROS_CONECTOR[this.codigo]
  }
  paraJson(): z.infer<typeof ErroConectorEsquema> {
    return { codigo: this.codigo, mensagem: this.message.slice(0, 300), tentar_em_ms: this.tentar_em_ms }
  }
}

// A interface -------------------------------------------------------------------------------

/** Uma pasta raiz escolhida pelo Administrador em Configurações › Armazenamento. */
export interface RaizConexao {
  id: string
  /** Onde a raiz fica na origem (caminho no servidor, id da pasta no Drive). Só o conector entende. */
  localizacao: string
  /** Prefixos relativos à raiz em que a Heild pode gravar ("Heild/Recebidos" e as pastas visíveis). */
  gravaveis: string[]
}

/** A conexão de um escritório com a origem. O segredo não vem aqui: só a referência, e o conector o pega no cofre. */
export interface ConexaoArmazenamento {
  escritorio_id: string
  conexao_id: string
  tipo: TipoConector
  /** A referência guardada na conexão: a credencial no cofre ou, no `agente_local`, o id do dispositivo. */
  credencial_ref?: string | null
  raizes: RaizConexao[]
}

export interface ChamadaConector {
  /** Aborta quando o prazo vence; o conector para o que estiver fazendo e lança `ORIGEM_INDISPONIVEL`. */
  sinal: AbortSignal
}

/**
 * O que cada armazenamento implementa. Uma instância atende uma conexão de um escritório; nunca
 * guarda estado de outro. Todos os métodos podem ser repetidos com o mesmo pedido sem efeito a mais.
 */
export interface ConectorArmazenamento {
  readonly tipo: TipoConector
  readonly conexao: ConexaoArmazenamento
  saude(c: ChamadaConector): Promise<SaudeOrigem>
  /** A árvore inteira da raiz, só arquivos, paginada. Primeira varredura e recuperação de cursor vencido. */
  listar(p: PedidoPagina, c: ChamadaConector): Promise<PaginaItens>
  /** O que mudou desde o cursor. */
  mudancas(p: PedidoPagina, c: ChamadaConector): Promise<PaginaMudancas>
  /** Envia os bytes do arquivo para a URL pré-assinada do pedido. */
  obter(p: PedidoObter, c: ChamadaConector): Promise<RespostaObter>
  /** Baixa da URL pré-assinada e cria o arquivo na origem. Nunca sobrescreve. */
  gravar(p: PedidoGravar, c: ChamadaConector): Promise<RespostaGravar>
}

export type FabricaConector = (conexao: ConexaoArmazenamento) => ConectorArmazenamento

const fabricas = new Map<TipoConector, FabricaConector>()

/** Cada trilha registra o seu na carga do módulo (o agente local: `registrarConector('agente_local', ...)`). */
export function registrarConector(tipo: TipoConector, fabrica: FabricaConector) {
  fabricas.set(tipo, fabrica)
}

export function abrirConector(conexao: ConexaoArmazenamento): ConectorArmazenamento {
  const f = fabricas.get(conexao.tipo)
  if (!f) throw new ErroConector('ORIGEM_INDISPONIVEL', `Nenhum conector ligado para ${conexao.tipo}.`)
  return f(conexao)
}
