import { z } from 'zod'

/**
 * O protocolo entre o agente (Go, `agente/interno/protocolo`) e a API, versão 1. Os dois lados
 * mudam juntos: campo novo é opcional, e o servidor continua aceitando o agente da versão
 * anterior (a atualização é em etapas).
 *
 * Só há conexão de SAÍDA do escritório. O canal (WebSocket, ou espera longa onde o proxy não
 * deixa) leva só mensagens do servidor para o agente; o que o agente manda (índice, resultado,
 * saúde, arquivo) vai por HTTPS comum.
 */

export const VERSAO_PROTOCOLO = 1

/** Itens por lote de índice (ARMAZENAMENTO 3.2). */
export const ITENS_POR_LOTE = 500
/** Corpo de um lote: o agente divide antes (1 MiB); o servidor aceita folga. */
export const BYTES_POR_LOTE = 8 * 1024 * 1024
export const VALIDADE_TOKEN_S = 15 * 60
export const PUBLICO_TOKEN = 'heild-agentes'

const Sistema = z.enum(['windows', 'linux'])
const Arquitetura = z.enum(['amd64', 'arm64', '386'])
const VersaoAgente = z.string().min(1).max(40).regex(/^[0-9A-Za-z.+-]+$/)

export const PedidoVinculo = z
  .object({
    codigo: z.string().min(8).max(20),
    /** Chave pública Ed25519 (32 bytes) em base64url. */
    chave_publica: z.string().length(43).regex(/^[A-Za-z0-9_-]+$/),
    /** Assinatura Ed25519 de `heild-vinculo:<código sem traços>:<chave_publica>`: prova que o agente tem a privada. */
    prova: z.string().min(80).max(100).regex(/^[A-Za-z0-9_-]+$/),
    nome_dispositivo: z.string().trim().min(1).max(120),
    sistema: Sistema,
    arquitetura: Arquitetura,
    versao_agente: VersaoAgente,
  })
  .strict()

/**
 * A chave do arquivo: o caminho relativo à raiz, com `/`. Nunca absoluto, nunca com `.` ou
 * `..` (o agente confere de novo antes de abrir qualquer coisa).
 */
export const ChaveArquivo = z
  .string()
  .min(1)
  .max(8000)
  .refine((c) => !c.startsWith('/') && !c.includes('\u0000') && c.split('/').every((s) => s !== '' && s !== '.' && s !== '..'), 'Caminho relativo inválido.')

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const Instante = z.iso.datetime({ offset: true })

export const ItemIndice = z
  .object({
    tipo: z.enum(['arquivo', 'removido', 'movido']),
    chave: ChaveArquivo,
    /** Nome legível quando a chave carrega bytes que não são UTF-8. */
    caminho: z.string().max(8000).optional(),
    tamanho: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    modificado_em: Instante.optional(),
    sha256: Sha256.nullable().optional(),
    /** Só em `movido`: de onde veio. */
    de: ChaveArquivo.optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.tipo !== 'removido' && (i.tamanho === undefined || i.modificado_em === undefined)) ctx.addIssue({ code: 'custom', message: 'Arquivo precisa de tamanho e data.', path: ['tamanho'] })
    if (i.tipo === 'movido' && !i.de) ctx.addIssue({ code: 'custom', message: 'Movido precisa da origem.', path: ['de'] })
  })
export type ItemIndice = z.output<typeof ItemIndice>

export const LoteIndice = z
  .object({
    raiz_id: z.string().min(1).max(60),
    itens: z.array(ItemIndice).max(ITENS_POR_LOTE),
    /**
     * Reconciliação completa (primeira varredura, ou índice local refeito): todo arquivo que
     * existe vem com o mesmo `id`; no lote `final`, o que o servidor tinha e não veio sai.
     */
    varredura: z.object({ id: z.string().min(1).max(60), final: z.boolean() }).strict().optional(),
  })
  .strict()
export type LoteIndice = z.output<typeof LoteIndice>

export const CODIGOS_RESULTADO = ['NAO_ENCONTRADO', 'ARQUIVO_MUDOU', 'FORA_DAS_PASTAS', 'ACESSO_NEGADO', 'GRANDE_DEMAIS', 'FALHA_ENVIO', 'FALHA_DOWNLOAD', 'HASH_NAO_CONFERE', 'PASTA_NAO_GRAVAVEL', 'ERRO'] as const

export const ResultadoComando = z
  .object({
    ok: z.boolean(),
    codigo: z.enum(CODIGOS_RESULTADO).optional(),
    mensagem: z.string().max(500).optional(),
    dados: z
      .object({
        tamanho: z.number().int().min(0).optional(),
        sha256: Sha256.optional(),
        modificado_em: Instante.optional(),
        /** `gravar`: onde o arquivo ficou (chave relativa à raiz; pode ter sufixo para não sobrescrever). */
        chave: ChaveArquivo.optional(),
        situacao: z.enum(['criado', 'ja_existia', 'com_sufixo']).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
export type ResultadoComando = z.output<typeof ResultadoComando>

export const Saude = z
  .object({
    versao_agente: VersaoAgente,
    ultima_varredura_em: Instante.nullable().optional(),
    arquivos: z.number().int().min(0),
    bytes: z.number().int().min(0),
    fila_envio: z.number().int().min(0),
    pastas: z.array(z.object({ raiz_id: z.string().max(60), ok: z.boolean(), motivo: z.string().max(300).optional() }).strict()).max(50),
    erros: z.array(z.string().max(300)).max(20),
    /** O que a configuração local da máquina permite compartilhar (vazio: sem limite local). */
    pastas_permitidas_localmente: z.array(z.string().max(1000)).max(50).optional(),
    atualizacao: z.object({ versao: VersaoAgente, estado: z.enum(['aplicando', 'aplicada', 'revertida', 'recusada']), motivo: z.string().max(300).optional() }).strict().optional(),
  })
  .strict()
export type Saude = z.output<typeof Saude>

export interface Raiz {
  id: string
  /** Caminho absoluto no servidor do escritório (local ou de rede). */
  caminho: string
  /** Subpastas da raiz em que o agente pode gravar (nunca fora delas; nunca sobrescreve). */
  pastas_de_gravacao: string[]
}

/** Mensagens do servidor para o agente (canal ou espera longa). */
export type Mensagem =
  | { tipo: 'configuracao'; raizes: Raiz[]; raizes_versao: number; canal_atualizacao: 'estavel' | 'piloto' }
  | { tipo: 'comando'; id: string; comando: 'buscar' | 'gravar' | 'varrer'; dados: Record<string, unknown>; expira_em: string }
  | { tipo: 'revogado' }

/** Códigos de fechamento do WebSocket. */
export const FECHAR_REVOGADO = 4001
export const FECHAR_TOKEN_VENCIDO = 4002
export const FECHAR_SUBSTITUIDO = 4003
