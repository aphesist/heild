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
}
export type ResultadoDaFala = { enviada: true; mensagem_id: string } | { enviada: false; motivo: string }
export type SaidaAoCliente = (tx: Tx, f: FalaAoCliente) => Promise<ResultadoDaFala>

const soGravar: SaidaAoCliente = async (tx, f) => {
  const [m] = await tx`
    insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo, extras)
    values (${f.escritorio_id}, ${f.conversa_id}, 'saida', 'whatsapp', ${f.autor.tipo}, ${f.autor.id}, ${f.corpo}, ${tx.json(f.extras as never)}) returning id`
  await tx`update conversa set ultima_mensagem_em = now() where id = ${f.conversa_id}`
  return { enviada: true, mensagem_id: String(m!.id) }
}
let saida: SaidaAoCliente = soGravar

/** Uma saída por processo: a última registrada vale. `null` volta a só gravar. */
export const definirSaidaAoCliente = (s: SaidaAoCliente | null) => void (saida = s ?? soGravar)
export const falarAoCliente: SaidaAoCliente = (tx, f) => saida(tx, f)

/** O texto sem o prefixo, para quem o recompõe pela última fala da conversa. */
export function semPrefixo(quem: QuemFala, corpo: string): string {
  const p = `${prefixoDeQuemFala(quem)}\n`
  return corpo.startsWith(p) ? corpo.slice(p.length) : corpo
}
