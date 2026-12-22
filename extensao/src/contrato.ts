/**
 * O formato das chamadas entre a extensão e a API da Heild.
 *
 * PROPOSTA (enviada à coordenação em 22/12/2026): o EXTENSAO.md nomeia as ferramentas, mas
 * não fixa a entrada nem a saída. Quando as ferramentas `extensao.*` entrarem no
 * `pacotes/dominio`, estes esquemas passam a ser importados de lá (EXTENSAO, 3.1).
 */
import * as z from 'zod'

// O MV3 proíbe `eval`: sem o compilador do Zod.
z.config({ jitless: true })

export const CABECALHO_VERSAO = 'X-Heild-Extensao-Versao'

const Id = z.string().min(1).max(120)
const Instante = z.iso.datetime({ offset: true })

export const MetodoDeteccao = z.enum(['url', 'titulo', 'identificacao', 'nenhum'])
export type MetodoDeteccao = z.infer<typeof MetodoDeteccao>

export const Cnpj = z.string().regex(/^[A-Z0-9]{12}\d{2}$/)

export const Tokens = z.object({
  token_acesso: z.string().min(1),
  expira_em: Instante,
  token_renovacao: z.string().min(1),
  renovacao_expira_em: Instante,
})
export type Tokens = z.infer<typeof Tokens>

export const Ciencia = z.object({ termo_versao: z.string().min(1), aceito_em: Instante.nullable() })

export const EntradaVincular = z.object({ codigo: z.string().min(8).max(200), navegador: z.enum(['chrome', 'edge']) }).strict()
export const SaidaVincular = Tokens.extend({
  dispositivo_id: Id,
  pessoa: z.object({ nome: z.string() }),
  escritorio: z.object({ nome: z.string() }),
  ciencia: Ciencia,
})
export type SaidaVincular = z.infer<typeof SaidaVincular>

export const EntradaRenovar = z.object({ token_renovacao: z.string().min(1) }).strict()

/** Só `host` ou `*.host`: nada de caminho, porta, `*` solto ou TLD inteiro. */
export const Dominio = z.string().regex(/^(\*\.)?([a-z0-9-]+\.)+(gov\.br|com\.br|net\.br|org\.br|br|com|net|org|test)$/)

export const Portal = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  nome: z.string().min(1).max(80),
  dominios: z.array(Dominio).min(1),
  ligado: z.boolean(),
  identificacao: z.object({
    /** Seletores CSS do elemento que diz de quem é o portal. Dado, nunca script. */
    seletores: z.array(z.string().max(200)).max(20),
    /** Textos que antecedem o CNPJ na página ("procurador de", "empregador"). */
    rotulos: z.array(z.string().min(3).max(80)).max(20),
  }),
})
export type Portal = z.infer<typeof Portal>

export const Configuracao = z.object({
  versao: z.number().int().min(0),
  hash: z.string(),
  termo_versao: z.string().min(1),
  versao_minima: z.string().regex(/^\d+\.\d+\.\d+$/),
  portais: z.array(Portal).max(300),
  captura_downloads: z.object({
    ligada: z.boolean(),
    termo_versao: z.string().min(1),
    ciencia_aceita_em: Instante.nullable(),
  }),
  pausada_ate: Instante.nullable().optional(),
})
export type Configuracao = z.infer<typeof Configuracao>

export const EntradaPulso = z
  .object({
    portal: z.string().regex(/^[a-z0-9_]+$/),
    metodo_deteccao: MetodoDeteccao,
    cnpj_detectado: Cnpj.optional(),
    inscricao_detectada: z.string().regex(/^\d{8,14}$/).optional(),
    em: Instante,
  })
  .strict()
export type EntradaPulso = z.infer<typeof EntradaPulso>

export const ModoPausa = z.enum(['30_min', 'fim_do_dia', 'ate_religar', 'religar'])
export type ModoPausa = z.infer<typeof ModoPausa>
export const EntradaPausar = z.object({ modo: ModoPausa, ate: Instante.nullable(), em: Instante }).strict()

export const EntradaContexto = z.object({ portal: z.string().optional(), cnpj_detectado: Cnpj.optional() }).strict()
export const SaidaContexto = z.object({
  tarefa: z.object({ id: Id, titulo: z.string() }).nullable(),
  cliente: z.object({ id: Id, nome: z.string(), cnpj: z.string().nullable() }).nullable(),
})
export type SaidaContexto = z.infer<typeof SaidaContexto>

export const EntradaPrepararEnvio = z
  .object({
    cliente_id: Id,
    nome_arquivo: z.string().min(1).max(255),
    mime: z.string().min(1).max(120),
    tamanho: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
export const SaidaPrepararEnvio = z.object({
  envio_id: Id,
  url: z.url(),
  cabecalhos: z.record(z.string(), z.string()),
  expira_em: Instante,
})

export const EntradaRegistrar = z
  .object({
    envio_id: Id,
    cliente_id: Id,
    nome_arquivo: z.string().min(1).max(255),
    origem_portal: z.string().regex(/^[a-z0-9_]+$/),
    competencia: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  })
  .strict()
export const SaidaRegistrar = z.object({ documento_id: Id })

export const RespostaOk = z.object({ resultado: z.literal('ok'), dados: z.unknown() })
export const RespostaErro = z.object({
  resultado: z.enum(['erro', 'negado']),
  codigo: z.string(),
  mensagem: z.string(),
  tentar_de_novo_em: z.string().nullable().optional(),
})

/** Mensagem que a página da Heild manda por `externally_connectable` (EXTENSAO, 3.2). */
export const MensagemVincular = z.object({ tipo: z.literal('heild:vincular'), codigo: z.string().min(8).max(200) }).strict()

/** JSON com as chaves ordenadas, para o hash da configuração. */
export function canonico(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonico).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v)
}

export async function sha256Hex(dados: Uint8Array | ArrayBuffer | string): Promise<string> {
  const bytes = typeof dados === 'string' ? new TextEncoder().encode(dados) : dados
  const h = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const hashDaConfiguracao = (c: Pick<Configuracao, 'termo_versao' | 'portais' | 'captura_downloads'>) =>
  sha256Hex(canonico({ termo_versao: c.termo_versao, portais: c.portais, captura_downloads: c.captura_downloads }))
