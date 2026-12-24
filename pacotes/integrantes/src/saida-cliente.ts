import { z } from 'zod'
import type { Tx } from '@heild/processos'
import { prefixoDeQuemFala, type QuemFala } from './identificacao.ts'

/**
 * A porta por onde os procedimentos falam com o cliente. Quem conhece canal, descadastro, ritmo e
 * conferência de texto é o CRM, que registra a saída dele aqui; este pacote não depende do CRM. Sem
 * CRM montado, a fala só fica gravada na conversa (e o banco a recusa se a conversa tem canal).
 */
export interface FalaAoCliente {
  escritorio_id: string
  conversa_id: string
  quem: QuemFala
  autor: { tipo: 'integrante' | 'sistema'; id: string | null }
  /** O texto já com o prefixo de quem fala, quando houver. */
  corpo: string
  extras: Record<string, unknown>
  /** De quem é o conteúdo (guia, documento): a conversa tem de ser desse cliente. */
  cliente_id?: string | null
  /** Aviso que nasce de um documento: se a conversa acabou, segue na que veio depois, ou abre outra. */
  aviso?: boolean
  /** A quem o cartão aprovado mandou: se a conversa agora leva a outro endereço, nada sai. */
  para?: Destinatario | null
}
export type ResultadoDaFala = { enviada: true; mensagem_id: string } | { enviada: false; motivo: string }
/**
 * A quem uma conversa chega: o contato, por onde e o assunto do e-mail. O cartão mostra e guarda isto, e na
 * hora de sair o CRM confere que ainda é o mesmo.
 */
export const DestinatarioZ = z
  .object({
    identidade_id: z.string(), nome: z.string(), canal: z.enum(['whatsapp', 'email']),
    /** Como a pessoa lê: o e-mail ou o número. */
    endereco: z.string(),
    /** Como se compara: o e-mail em minúsculas ou o número sem o nono dígito. */
    chave: z.string(),
    /** O endereço no aplicativo, quando a conversa já existe lá. */
    chat_id: z.string().nullable(),
    assunto: z.string(),
    /** O integrante que cadastrou ou mudou o endereço, enquanto ninguém o confirma. */
    a_confirmar: z.string().nullable(),
    /** O assunto foi escrito por um integrante. */
    assunto_de_integrante: z.boolean(),
    /** O texto do cartão que não tem um campo de texto para corrigir. */
    mensagem: z.string().optional(),
  })
  .strict()
export type Destinatario = z.infer<typeof DestinatarioZ>
export type ParaQuemVai = (tx: Tx, conversa_id: string) => Promise<Destinatario | null>
/** "Marina Souza (WhatsApp +55 41 98888-7777)", com o aviso do endereço que ninguém confirmou. */
export const descreverDestinatario = (d: Destinatario) =>
  `${d.nome} (${d.canal === 'email' ? 'e-mail' : 'WhatsApp'} ${d.endereco}${d.a_confirmar ? `; ENDEREÇO NOVO, cadastrado por ${d.a_confirmar} e ainda não confirmado` : ''})`
/** O mesmo texto sem o aviso: o que ele passa a dizer quando uma pessoa confirma o endereço. */
export const semAvisoDeNovo = (texto: string) => texto.replace(/; ENDEREÇO NOVO, cadastrado por [^()“”]* e ainda não confirmado(?=\))/, '')
export type SaidaAoCliente = (tx: Tx, f: FalaAoCliente) => Promise<ResultadoDaFala>

const soGravar: SaidaAoCliente = async (tx, f) => {
  const [m] = await tx`
    insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo, extras)
    values (${f.escritorio_id}, ${f.conversa_id}, 'saida', 'whatsapp', ${f.autor.tipo}, ${f.autor.id}, ${f.corpo}, ${tx.json(f.extras as never)}) returning id`
  await tx`update conversa set ultima_mensagem_em = now() where id = ${f.conversa_id}`
  return { enviada: true, mensagem_id: String(m!.id) }
}
let saida: SaidaAoCliente = soGravar
let quem: ParaQuemVai = async () => null

/** Uma saída por processo: a última registrada vale. `null` volta a só gravar. */
export const definirSaidaAoCliente = (s: SaidaAoCliente | null, q: ParaQuemVai | null = null) => {
  saida = s ?? soGravar
  quem = q ?? (async () => null)
}
/** O destinatário da conversa, ou nulo quando não há CRM montado ou a conversa é do chat do app. */
export const paraQuemVai: ParaQuemVai = (tx, conversa_id) => quem(tx, conversa_id)
export const falarAoCliente: SaidaAoCliente = (tx, f) => saida(tx, f)

/** O texto sem o prefixo, para quem o recompõe pela última fala da conversa. */
export function semPrefixo(quem: QuemFala, corpo: string): string {
  const p = `${prefixoDeQuemFala(quem)}\n`
  return corpo.startsWith(p) ? corpo.slice(p.length) : corpo
}
