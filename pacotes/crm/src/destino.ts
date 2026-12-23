import type { Tx } from '@heild/processos'
import { descreverDestinatario, enderecoAConfirmar, type Destinatario } from '@heild/integrantes'
import { ehEmail, lerCanal, type Canal } from './canal.ts'
import { assuntoDaConversa, type Conversa } from './conversa.ts'
import { chaveTelefone } from './texto.ts'

/** O id interno do WhatsApp e o da Meta não são telefone: comparam-se como vieram. */
const semTelefone = (x: string) => /@lid$|^[A-Z]{2}\./.test(x)

/**
 * A quem e para onde a mensagem vai, pela mesma conta da hora de sair: o endereço em que o contato fala
 * neste canal e, sem ele, o do cadastro. É o que o cartão mostra e guarda, o que a mensagem leva, e o que a
 * saída confere. Nulo sem contato (o chat do app).
 */
export async function destinatarioDe(tx: Tx, p: { canal: Canal | null; identidade_id: string | null; assunto?: string; assunto_de_integrante?: boolean }): Promise<Destinatario | null> {
  if (!p.identidade_id) return null
  const [i] = await tx`select i.tipo, i.valor, p.nome, ${enderecoAConfirmar(tx, tx`i.id`)} as a_confirmar from identidade i left join pessoa p on p.id = i.pessoa_id where i.id = ${p.identidade_id}`
  if (!i) return null
  const [k] = p.canal ? await tx`select chat_id, telefone from contato_canal where canal_id = ${p.canal.id} and identidade_id = ${p.identidade_id} order by ultima_entrada_em desc nulls last limit 1` : []
  const chat_id = (k?.chat_id as string | undefined) ?? null
  const email = p.canal ? ehEmail(p.canal) : i.tipo === 'email'
  const comum = { identidade_id: p.identidade_id, nome: String(i.nome ?? 'contato sem nome'), chat_id, assunto: p.assunto ?? '', a_confirmar: (i.a_confirmar as string | null) ?? null, assunto_de_integrante: p.assunto_de_integrante ?? false }
  const valor = chat_id ?? String(i.valor)
  if (email) return { ...comum, canal: 'email', endereco: valor.toLowerCase(), chave: valor.toLowerCase() }
  // O telefone que o fornecedor revelou vale mais que o id interno: é ele que a pessoa reconhece.
  const numero = semTelefone(valor) ? ((k?.telefone as string | null | undefined) ?? null) : valor.split('@')[0]!
  return { ...comum, canal: 'whatsapp', endereco: numero ? `+${numero.replace(/\D/g, '')}` : `sem número, id ${valor}`, chave: numero ? chaveTelefone(numero) : valor }
}

/** O destinatário de uma conversa que já existe, com o assunto com que se responde nela. */
export async function destinatarioDaConversa(tx: Tx, c: Pick<Conversa, 'id' | 'canal_id' | 'identidade_id' | 'assunto' | 'extras'>): Promise<Destinatario | null> {
  if (!c.canal_id) return null
  return destinatarioDe(tx, { canal: await lerCanal(tx, c.canal_id), identidade_id: c.identidade_id, assunto: await assuntoDaConversa(tx, c), assunto_de_integrante: Boolean(c.assunto && c.extras?.de_integrante) })
}

type Endereco = Pick<Destinatario, 'canal' | 'chave' | 'chat_id'>
/** O endereço é o mesmo? O número com e sem o nono dígito é um só. */
export const mesmoEndereco = (a: Endereco, b: Endereco) => a.canal === b.canal && (a.chave === b.chave || (a.chat_id !== null && a.chat_id === b.chat_id))
/** Quem aprovou leu este contato, neste endereço, e o aviso de que ele é novo, se for? */
export const mesmoDestinatario = (lido: Destinatario | null, agora: Destinatario | null) =>
  lido === null || agora === null ? lido === agora : mesmoEndereco(lido, agora) && lido.nome === agora.nome && (agora.a_confirmar === null || lido.a_confirmar !== null)
export const DESTINO_MUDOU = 'O contato ou o endereço dele mudou depois que esta mensagem foi escrita. Confira para quem ela vai e mande de novo.'

/** Para o resumo do cartão. */
export const aQuem = (d: Destinatario | null) => (d ? descreverDestinatario(d) : 'quem fala pelo app')
