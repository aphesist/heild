import { ErroRegra, hashDe, type Tx } from '@heild/processos'
import { descreverDestinatario, DestinatarioZ, enderecoAConfirmar, nomeAConfirmar, semDisfarce, type Destinatario } from '@heild/integrantes'
import { ehEmail, lerCanal, type Canal } from './canal.ts'
import { assuntoDaConversa, type Conversa } from './conversa.ts'
import type { ParaQuem } from './nucleo.ts'
import { chaveTelefone, comPais, semRe, soMudaONono } from './texto.ts'

/** O id interno do WhatsApp e o da Meta não são telefone: comparam-se como vieram. */
const semTelefone = (x: string) => /@lid$|^[A-Z]{2}\./.test(x)

/**
 * A quem e para onde a mensagem vai, pela mesma conta da hora de sair: o endereço em que o contato fala
 * neste canal e, sem ele, o do cadastro. É o que o cartão mostra e guarda, o que a mensagem leva, e o que a
 * saída confere. Nulo sem contato (o chat do app).
 */
export async function destinatarioDe(tx: Tx, p: { canal: Canal | null; identidade_id: string | null; assunto?: string; assunto_de_integrante?: boolean }): Promise<Destinatario | null> {
  if (!p.identidade_id) return null
  const [i] = await tx`select i.tipo, i.valor, p.nome, ${enderecoAConfirmar(tx, tx`i.id`)} as a_confirmar, ${nomeAConfirmar(tx, tx`i.pessoa_id`)} as nome_a_confirmar from identidade i left join pessoa p on p.id = i.pessoa_id where i.id = ${p.identidade_id}`
  if (!i) return null
  const [k] = p.canal ? await tx`select chat_id, telefone from contato_canal where canal_id = ${p.canal.id} and identidade_id = ${p.identidade_id} order by ultima_entrada_em desc nulls last limit 1` : []
  const chat_id = (k?.chat_id as string | undefined) ?? null
  const email = p.canal ? ehEmail(p.canal) : i.tipo === 'email'
  const comum = { identidade_id: p.identidade_id, nome: semDisfarce(String(i.nome ?? 'contato sem nome')), chat_id, assunto: p.assunto ?? '', a_confirmar: (i.a_confirmar as string | null) ?? null, nome_a_confirmar: (i.nome_a_confirmar as string | null) ?? null, assunto_de_integrante: p.assunto_de_integrante ?? false }
  const valor = chat_id ?? String(i.valor)
  if (email) return { ...comum, canal: 'email', endereco: valor.toLowerCase(), chave: valor.toLowerCase() }
  // O telefone que o fornecedor revelou vale mais que o id interno: é ele que a pessoa reconhece.
  // Só o cadastro pode estar sem o país; o endereço em que o contato fala e o telefone revelado já o trazem.
  const numero = semTelefone(valor) ? (k?.telefone ? String(k.telefone).replace(/^\+/, '') : null) : chat_id ? chat_id.split('@')[0]! : comPais(valor)
  return { ...comum, canal: 'whatsapp', endereco: numero ? `+${numero}` : `sem número, id ${valor}`, chave: numero ? chaveTelefone(`+${numero}`) : valor }
}

/** O destinatário de uma conversa que já existe, com o assunto com que se responde nela. */
export async function destinatarioDaConversa(tx: Tx, c: Pick<Conversa, 'id' | 'canal_id' | 'identidade_id' | 'assunto' | 'extras'>): Promise<Destinatario | null> {
  if (!c.canal_id) return null
  return destinatarioDe(tx, { canal: await lerCanal(tx, c.canal_id), identidade_id: c.identidade_id, assunto: await assuntoDaConversa(tx, c), assunto_de_integrante: Boolean(c.assunto && c.extras?.de_integrante) })
}

type Endereco = Pick<Destinatario, 'canal' | 'chave' | 'chat_id'>
/** O endereço é o mesmo? O número com e sem o nono dígito é um só. */
export const mesmoEndereco = (a: Endereco, b: Endereco) => a.canal === b.canal && (a.chave === b.chave || (a.chat_id !== null && a.chat_id === b.chat_id))
const AVISOS = ['a_confirmar', 'nome_a_confirmar'] as const
/** Quem aprovou leu este contato, neste endereço, e os avisos de agora, com quem os escreveu? Só o aviso que alguém já confirmou pode ter saído. */
export const mesmoDestinatario = (lido: Destinatario | null, agora: Destinatario | null) =>
  lido === null || agora === null ? lido === agora : mesmoEndereco(lido, agora) && lido.nome === agora.nome && AVISOS.every((k) => agora[k] === null || lido[k] === agora[k])
/** Por que o cartão não vale mais, com o que ele diria agora: quem o lê vê o aviso que apareceu depois do pedido. */
export const destinoMudou = (agora: Destinatario | null) => new ErroRegra('DESTINO_MUDOU', `O contato, ou o endereço dele, não é mais o que este cartão mostra. Agora é ${aQuem(agora)}. Recuse e peça outro.`, 'cartao_id')
export const DESTINO_MUDOU = 'O contato ou o endereço dele mudou depois que esta mensagem foi escrita. Confira para quem ela vai e mande de novo.'

/** Para o resumo do cartão. */
export const aQuem = (d: Destinatario | null) => (d ? descreverDestinatario(d) : 'quem fala pelo app')

/**
 * O destinatário do cartão do sistema é todo refeito agora, com os avisos que saem do registro de eventos.
 * Verdadeiro é o que nem o tempo explica: aviso em branco, recado junto do endereço, autor de aviso que nunca
 * existiu. Do que muda sozinho passam só o nono dígito (o número é o mesmo) e o aviso que alguém já confirmou.
 */
async function conferirDestino(tx: Tx, guardado: string | undefined, vai: Destinatario | null): Promise<boolean> {
  const mudou = () => destinoMudou(vai)
  let leu: Destinatario | null
  try {
    leu = DestinatarioZ.omit({ mensagem: true }).nullable().parse(JSON.parse(guardado ?? 'null'))
  } catch {
    return true
  }
  if (!mesmoDestinatario(leu, vai)) throw mudou()
  if (!leu || !vai) return false
  if (leu.endereco !== vai.endereco) {
    // O número que o fornecedor só revelou depois do pedido também muda o endereço.
    if (vai.canal !== 'whatsapp' || !/^(\+\d{10,15}|sem número, id \S+)$/.test(leu.endereco)) return true
    // Sem o 55, "+41 99277-4581" se lê como da Suíça: não é o mesmo número escrito de outro jeito.
    if (!soMudaONono(leu.endereco, vai.endereco)) throw mudou()
  }
  // Confirmado enquanto o cartão esperava, o aviso continua ali: precisa ser o que o registro deu, não um recado.
  const [q] = await tx`select ${enderecoAConfirmar(tx, tx`i.id`, true)} as a_confirmar, ${nomeAConfirmar(tx, tx`i.pessoa_id`, true)} as nome_a_confirmar from identidade i where i.id = ${vai.identidade_id}`
  if (AVISOS.some((k) => leu[k] !== null && leu[k] !== q?.[k])) return true
  return leu.identidade_id !== vai.identidade_id || leu.assunto_de_integrante !== vai.assunto_de_integrante
}
/**
 * O cartão do sistema é assinado pelo worker, e quem o tomar guarda nele o que quiser. Ao aprovar, a API refaz
 * tudo o que ele guardou (cliente, dados, texto, redação, assunto, anexos com o hash, destinatário e quem
 * assina) e só segue se for igual. O que muda sozinho em três dias (um nome, o contato, o arquivo) é recusado
 * dizendo o que mudou; verdadeiro é a diferença que nada disso explica.
 */
export async function conferirPedido(tx: Tx, lido: ParaQuem, agora: ParaQuem): Promise<boolean> {
  const mudou = (codigo: string, o_que: string) => new ErroRegra(codigo, `${o_que} depois que este cartão foi pedido. Recuse e peça outro.`, 'cartao_id')
  if (lido.cliente_id !== agora.cliente_id || lido.cliente !== agora.cliente || lido.cliente_certo !== agora.cliente_certo) throw mudou('CLIENTE_MUDOU', 'O cliente, ou o nome dele, mudou')
  if (hashDe(lido.dados) !== hashDe(agora.dados)) throw mudou('DADO_MUDOU', 'O dado do cliente mudou')
  const [l, a] = [lido.texto ?? {}, agora.texto ?? {}]
  if (await conferirDestino(tx, l.destino, JSON.parse(a.destino ?? 'null') as Destinatario | null)) return true
  if (semRe(l.assunto ?? '') !== semRe(a.assunto ?? '')) throw mudou('ASSUNTO_MUDOU', 'O assunto do e-mail mudou')
  if (l.anexos !== a.anexos) throw mudou('ANEXO_MUDOU', 'O arquivo, ou o nome dele, mudou')
  if (l.quem_fala !== a.quem_fala) throw mudou('INTEGRANTE_MUDOU', 'O nome do integrante mudou')
  if (['modelo', 'nome_externo', 'idioma'].some((k) => l[k] !== a[k])) throw mudou('MODELO_MUDOU', 'O modelo mudou')
  return l.redacao !== a.redacao || l.texto !== a.texto || Object.keys(l).some((k) => !(k in a))
}
