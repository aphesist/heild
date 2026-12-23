/**
 * O formato das chamadas entre a extensão e a API da Heild: tudo num módulo só.
 *
 * Segue o servidor da trilha do Timesheet (BE-E7A, `be-e7a-timesheet` em 8adfdaf:
 * `servidor/src/timesheet.ts` e `pacotes/timesheet/src/{diretas,extensao}.ts`), como manda o
 * adendo do EXTENSAO.md. O que ainda não foi publicado lá está marcado como PENDENTE.
 */
import * as z from 'zod'

// O MV3 proíbe `eval`: sem o compilador do Zod.
z.config({ jitless: true })

export const CABECALHO_VERSAO = 'X-Heild-Extensao-Versao'

/** Pulsos numa chamada: o máximo do servidor. */
export const LOTE_MAXIMO = 60

const Id = z.string().min(1).max(120)
const Instante = z.iso.datetime({ offset: true })
const Versao = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)

export const MetodoDeteccao = z.enum(['url', 'titulo', 'identificacao', 'nenhum'])
export type MetodoDeteccao = z.infer<typeof MetodoDeteccao>

export const Cnpj = z.string().regex(/^[A-Z0-9]{12}\d{2}$/)

const Codigo = z.string().min(20).max(100)
export const EntradaVincular = z.object({ codigo: Codigo, versao_extensao: Versao, nome: z.string().min(1).max(80).optional() }).strict()
/** O código só é gerado pela página depois da ciência (`termo_versao` é obrigatório lá). */
export const SaidaVincular = z.object({
  dispositivo_id: Id,
  token: z.string().min(1),
  expira_em: Instante,
  renovacao: z.string().min(1),
  renovacao_expira_em: Instante,
})

/** `POST /v1/extensao/token`. */
export const EntradaRenovar = z.object({ renovacao: z.string().min(1), versao_extensao: Versao }).strict()
/** Sempre gira. O anterior vale no servidor enquanto o sucessor nunca foi usado. */
export const SaidaRenovar = z.object({
  token: z.string().min(1),
  expira_em: Instante,
  renovacao: z.string().min(1),
  renovacao_expira_em: Instante,
})

/**
 * Só `host` ou `*.host` com um nome antes do sufixo público: nada de caminho, porta, `*` solto,
 * `*.com.br`, `*.gov.br` nem `*.sp.gov.br`.
 */
export const Dominio = z
  .string()
  .max(253)
  .regex(/^(\*\.)?([a-z0-9-]+\.)+(br|com|net|org|test)$/)
  .refine((d) => !/^(\*\.)?(gov|com|net|org|jus|leg|mp|edu)\.br$/.test(d) && !/^\*\.[a-z]{2}\.(gov|jus|leg|mp)\.br$/.test(d))

/** O portal como a extensão o usa (montado a partir da lista do servidor). */
export const Portal = z.object({
  id: z.string().min(1).max(80),
  nome: z.string().min(1).max(200),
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

/** Desligada por padrão: o Administrador liga e cada pessoa dá a ciência na plataforma. */
export const CapturaDownloads = z.object({
  ligada: z.boolean(),
  termo_versao: z.string().min(1),
  ciencia_aceita_em: Instante.nullable(),
})

/** Resposta de `extensao.configuracao`. `dominio` é texto do Administrador: pode trazer vários. */
export const ConfiguracaoDoServidor = z.object({
  ligada: z.boolean(),
  portais: z.array(z.object({ id: z.string().min(1).max(80), portal: z.string().max(200), dominio: z.string().max(400), leitura: z.string().max(200) })).max(300),
  versao: z.number().int().min(0),
  hash: z.string().regex(/^[0-9a-f]{16}$/),
  captura_downloads: CapturaDownloads.optional(),
})

/** O que fica guardado no navegador. */
export interface Configuracao {
  versao: number
  hash: string
  ligada: boolean
  portais: Portal[]
  captura_downloads: z.infer<typeof CapturaDownloads> | null
}

/** Um pulso. Esquema fechado: não há onde pôr URL, título ou conteúdo. */
export const Pulso = z
  .object({
    em: Instante,
    portal: z.string().min(1).max(80),
    cnpj_detectado: Cnpj.optional(),
    inscricao_detectada: z.string().regex(/^\d{8,14}$/).optional(),
    metodo_deteccao: MetodoDeteccao,
  })
  .strict()
export type Pulso = z.infer<typeof Pulso>
/** `extensao.pulso`: ao vivo, um; o que ficou na fila, em `pulsos`. */
export const EntradaPulso = Pulso.extend({ versao_extensao: Versao }).strict()
export const EntradaLote = z.object({ versao_extensao: Versao, pulsos: z.array(Pulso).min(1).max(LOTE_MAXIMO) }).strict()
export const SaidaPulso = z.object({ recebidos: z.number(), descartados: z.record(z.string(), z.number()), pausada_ate: z.string().nullable() })

/** `religar` é "pausada até eu religar"; `retomar` é voltar a registrar. */
export const AteDaPausa = z.enum(['30min', 'fim_do_dia', 'religar', 'retomar'])
export type AteDaPausa = z.infer<typeof AteDaPausa>
export const EntradaPausar = z.object({ ate: AteDaPausa, versao_extensao: Versao }).strict()

/** O "sair": o dispositivo desliga a si mesmo. */
export const EntradaDesvincular = z.object({ versao_extensao: Versao }).strict()

export const EntradaContexto = z.object({ versao_extensao: Versao }).strict()
export const SaidaContexto = z.object({
  tarefa: z.object({ id: Id, titulo: z.string() }).nullable(),
  cliente: z.object({ id: Id, nome: z.string(), documento: z.string().nullable() }).nullable(),
})

/*
 * A captura de downloads (BE-E2, `be-e2-arquivos` em 621db90). Sem `versao_extensao` no corpo:
 * os esquemas do servidor recusam campo a mais. O token só vale nelas quando o Timesheet se
 * ligar à porta de dispositivos (PENDENTE na BE-E7A).
 */
export const EntradaPrepararEnvio = z
  .object({
    cliente_id: Id,
    nome_arquivo: z.string().min(1).max(200),
    tipo_conteudo: z.string().min(1).max(120),
    tamanho_bytes: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
export const SaidaPrepararEnvio = z.object({
  envio_id: Id,
  metodo: z.literal('PUT'),
  url: z.url(),
  cabecalhos: z.record(z.string(), z.string()),
  expira_em: Instante,
})

/** O cliente já está no envio: não se manda de novo. */
export const EntradaRegistrar = z
  .object({
    envio_id: Id,
    origem_portal: z.string().min(1).max(80),
    nome_arquivo: z.string().min(1).max(200),
    competencia: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  })
  .strict()
export const SaidaRegistrar = z.object({ documento_id: Id })

export const RespostaOk = z.object({ resultado: z.literal('ok'), dados: z.unknown() })
export const RespostaErro = z.object({
  resultado: z.enum(['erro', 'negado']),
  codigo: z.string(),
  mensagem: z.string(),
})

/** Mensagem que a página da Heild manda por `externally_connectable` (EXTENSAO, 3.2). */
export const MensagemVincular = z.object({ tipo: z.literal('heild:vincular'), codigo: Codigo }).strict()

export async function sha256Hex(dados: Uint8Array | ArrayBuffer | string): Promise<string> {
  const bytes = typeof dados === 'string' ? new TextEncoder().encode(dados) : dados
  const h = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * O hash como o servidor calcula: o JSON do corpo, na ordem em que veio, sem `versao` e `hash`.
 * Confere integridade; não é assinatura (a origem é garantida pelo HTTPS autenticado).
 */
export async function hashDaConfiguracao(corpo: Record<string, unknown>): Promise<string> {
  const { versao: _v, hash: _h, ...resto } = corpo
  return (await sha256Hex(JSON.stringify(resto))).slice(0, 16)
}
