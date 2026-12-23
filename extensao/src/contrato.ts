/**
 * O formato das chamadas entre a extensão e a API da Heild: tudo num módulo só.
 *
 * Segue o servidor da trilha do Timesheet (BE-E7A, `be-e7a-timesheet` em 99afaaf:
 * `servidor/src/timesheet.ts` e `pacotes/timesheet/src/{diretas,extensao}.ts`), como manda o
 * adendo do EXTENSAO.md. O que ainda não foi publicado lá está marcado como PENDENTE.
 */
import { getDomain } from 'tldts'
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

declare const __ACEITA_TEST__: boolean | undefined
/** O domínio `.test` só existe no pacote de teste. */
const TERMINACOES = typeof __ACEITA_TEST__ !== 'undefined' && __ACEITA_TEST__ ? 'br|com|net|org|test' : 'br|com|net|org'

/** Nunca são portal, mesmo que o Administrador os escreva: banco, e-mail, mensageiro e nuvem de arquivos. */
const BLOQUEADOS = [
  'itau.com.br', 'bradesco.com.br', 'bb.com.br', 'santander.com.br', 'internetbanking.caixa.gov.br', 'nubank.com.br', 'sicoob.com.br', 'sicredi.com.br',
  'btgpactual.com', 'safra.com.br', 'c6bank.com.br', 'bancopan.com.br', 'itau.com', 'bancodobrasil.com.br', 'neon.com.br', 'pagbank.com.br', 'stone.com.br', 'cora.com.br', 'asaas.com', 'picpay.com', 'wise.com',
  // O login do gov.br nunca é portal.
  'acesso.gov.br', 'hotmail.com', 'skype.com', 'banrisul.com.br', 'bancointer.com.br', 'mercadopago.com.br', 'paypal.com',
  'google.com', 'gmail.com', 'outlook.com', 'live.com', 'office.com', 'office365.com', 'microsoft.com', 'microsoftonline.com', 'sharepoint.com', 'yahoo.com',
  'yahoo.com.br', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'icloud.com', 'dropbox.com', 'amazonaws.com',
  'whatsapp.com', 'whatsapp.net', 'telegram.org', 'facebook.com', 'messenger.com', 'instagram.com', 'linkedin.com', 'slack.com', 'discord.com',
  'caixa.gov.br', 'itaubba.com.br', 'zoho.com', 'zohomail.com', 'box.com', 'wetransfer.com',
  // Todo `.b.br` é banco.
  'b.br',
  'bnb.gov.br', 'brb.com.br', 'banestes.com.br', 'banese.com.br', 'bancoamazonia.com.br', 'daycoval.com.br', 'bmg.com.br', 'bv.com.br', 'btgpactual.com.br', 'c6bank.com', 'nubank.com', 'pagbank.com', 'pagseguro.com.br',
  'mercadopago.com', 'asaas.com.br', 'santandernegocioseempresas.com.br', 'safraempresas.com.br',
  'onedrive.com', 'mediafire.com', 'pcloud.com', 'mail.protonmail.com', 'webmail.locaweb.com.br', 'zoho.com.br',
]

/** Cooperativas de crédito, pelo nome inteiro entre pontos ou hífens; as três grandes também como começo. */
const COOPERATIVAS = new Set(['cresol', 'cresolbaser', 'ailos', 'viacredi', 'cecred', 'credicoamo', 'primacredi', 'uniprime', 'credisis', 'sisprime', 'sisprimedobrasil'])
const COMECO_DE_COOPERATIVA = /^(sicoob|sicredi|unicred)/
/** A exceção ao bloqueio da Caixa: as páginas do FGTS, o endereço exato. */
const FGTS_DA_CAIXA = new Set(['conectividadesocial.caixa.gov.br', 'conectividade.caixa.gov.br', 'empregador.caixa.gov.br', 'consulta-crf.caixa.gov.br'])

/** O mesmo crivo do servidor (`pacotes/dominio/src/portais.ts`): não se mede o que ele recusa. */
function bloqueado(dominio: string): boolean {
  const host = dominio.replace(/^\*\./, '')
  // Nome com acento ou de outro alfabeto imita endereço conhecido.
  if (host.split('.').some((r) => r.startsWith('xn--'))) return true
  if (FGTS_DA_CAIXA.has(dominio)) return false
  if (BLOQUEADOS.some((b) => host === b || host.endsWith(`.${b}`))) return true
  return host.split(/[.-]/).some((r) => COOPERATIVAS.has(r) || COMECO_DE_COOPERATIVA.test(r))
}

/**
 * Só `host` ou `*.host` com um nome antes do sufixo público (Public Suffix List): nada de caminho,
 * porta, `*` solto, `*.com.br`, `*.adv.br` nem `*.sp.gov.br`, e nada da lista de bloqueio.
 */
export const Dominio = z
  .string()
  .max(253)
  .regex(new RegExp(`^(\\*\\.)?([a-z0-9-]+\\.)+(${TERMINACOES})$`))
  .refine((d) => {
    const host = d.replace(/^\*\./, '')
    return getDomain(host, { allowPrivateDomains: true }) !== null && !bloqueado(d)
  })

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
  portais: z.array(z.object({ id: z.string().min(1).max(80), portal: z.string().max(200), dominio: z.string().max(400), dominios: z.array(z.string().max(253)).max(50).optional(), leitura: z.string().max(200) })).max(300),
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
  /** Domínios da lista do servidor que a extensão recusou. */
  ignorados?: string[]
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
/** `extensao.clientes` (proposta da BE-E7A): só na carteira da pessoa, até 10, com teto por minuto e por dia. */
export const EntradaClientes = z.object({ versao_extensao: z.string().max(20), busca: z.string().min(3).max(80) }).strict()
export const SaidaClientes = z.object({
  linhas: z.array(z.object({ id: Id, nome: z.string(), documento: z.string().nullable() })).max(10),
  tem_mais: z.boolean(),
})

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
