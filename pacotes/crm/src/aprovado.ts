import { colunasDaDecisao, decisaoAssinada, type DecisaoDoCartao, type Tx } from '@heild/processos'
import { prefixoDeQuemFala, type Destinatario } from '@heild/integrantes'
import type { Saida } from './adaptadores/contrato.ts'
import { mesmoEndereco } from './destino.ts'
import type { DepsCrm, ParaQuem } from './nucleo.ts'
import { semRe } from './texto.ts'

/** O que está para sair, já com o endereço e o assunto finais. */
export interface ParaSair {
  cartao_id: string | null
  aprovada_por: string | null
  autor_id: string | null
  corpo: string
  /** A primeira linha do WhatsApp, ou a assinatura do e-mail. */
  quem_fala: string
  assunto: string
  anexos: { documento_id: string; nome?: string; hash?: string }[]
  /** Continuação de outra: no WhatsApp vai um arquivo por mensagem, e só o primeiro leva o texto. */
  junto_de: string | null
  modelo: Saida['modelo']
  destino: Destinatario | null
}
interface Aprovado { /** O nome do integrante que o cartão guardou; nulo no de um procedimento. */ quem_fala: string | null; texto: string; assunto: string; anexos: { documento_id: string; nome: string; hash: string }[]; destino: Destinatario | null; modelo: Saida['modelo'] }

const preencher = (redacao: string, v: Record<string, string>) => redacao.replace(/\{([a-z0-9_]+)\}/g, (tudo, k: string) => v[k] ?? tudo)
/** O que a pessoa leu e aprovou, tirado só do que o selo cobre: os argumentos do cartão e a correção dela. */
function doCartao(c: DecisaoDoCartao): Aprovado | null {
  const a = (c.argumentos ?? {}) as Record<string, unknown>
  const editado = c.status === 'editado_e_aprovado' ? ((c.argumentos_editados ?? {}) as Record<string, unknown>) : {}
  if (typeof a.crm !== 'string') {
    // O cartão de um procedimento: a edição traz os argumentos inteiros.
    const x = (c.status === 'editado_e_aprovado' ? editado : a) as { texto?: string; para?: Destinatario }
    const texto = x.texto ?? x.para?.mensagem
    return x.para && texto !== undefined ? { quem_fala: null, texto, assunto: x.para.assunto, anexos: [], destino: x.para, modelo: null } : null
  }
  const t = (a.para as ParaQuem).texto
  if (!t?.destino || !t.anexos) return null
  const e = { ...(a.entrada as Record<string, unknown>), ...editado } as { texto?: string; variaveis?: Record<string, string> }
  const comum = { quem_fala: t.quem_fala ?? null, assunto: t.assunto ?? '', anexos: JSON.parse(t.anexos) as Aprovado['anexos'], destino: JSON.parse(t.destino) as Destinatario | null }
  if (a.crm !== 'mensagem.enviar_modelo') return e.texto === undefined ? null : { ...comum, texto: e.texto, modelo: null }
  const v = { ...e.variaveis, ...(a.para as ParaQuem).dados }
  // As variáveis do modelo da Meta vão na ordem em que aparecem no texto.
  const ordem = [...new Set([...t.redacao!.matchAll(/\{([a-z0-9_]+)\}/g)].map((x) => x[1]!))]
  return { ...comum, texto: preencher(t.redacao!, v), modelo: t.nome_externo ? { nome: t.nome_externo, idioma: t.idioma!, variaveis: ordem.map((k) => v[k]!) } : null }
}

/** O `motivo` vai só ao registro: diz a quem investiga por que a decisão não conferiu. */
const semSelo = (motivo: string) => ({ motivo, codigo: 'CARTAO_SEM_SELO', mensagem: 'Não há decisão assinada de uma pessoa para esta mensagem, e ela não saiu. Peça outro cartão.' })
const DIFERENTE = { codigo: 'FORA_DO_APROVADO', mensagem: 'O que ia sair não é o que a pessoa aprovou no cartão, e nada saiu. Peça outro cartão.' }

/**
 * A mensagem que nasceu de um cartão só sai se a API assinou a decisão (`selo.ts`) e se o que vai é o que foi
 * aprovado: texto, assunto, anexos, modelo e destinatário. Quem escreve no banco não fabrica aprovação nem
 * troca o que ela aprovou. Nulo: pode sair. Sem chave para conferir, sem cartão ou sem selo, não sai.
 */
export async function foraDoAprovado(d: Pick<DepsCrm, 'chaves_do_selo'>, tx: Tx, m: ParaSair): Promise<{ codigo: string; mensagem: string; motivo?: string } | null> {
  const [c] = m.cartao_id ? await tx`select ${colunasDaDecisao(tx)}, c.pedido_por_tipo, c.pedido_por_id from cartao_aprovacao c where c.id = ${m.cartao_id}` : []
  const cartao = c as unknown as (DecisaoDoCartao & { selo: string | null }) | undefined
  if (!cartao) return semSelo('sem_cartao')
  if (!['aprovado', 'editado_e_aprovado'].includes(cartao.status)) return semSelo(`cartao_${cartao.status}`)
  if (!cartao.decidido_por || cartao.decidido_por !== m.aprovada_por) return semSelo('outra_pessoa')
  if (!decisaoAssinada(cartao, cartao.selo, d.chaves_do_selo)) return semSelo(!d.chaves_do_selo?.length ? 'worker_sem_chave' : cartao.selo ? 'assinatura_nao_confere' : 'sem_selo')
  const a = doCartao(cartao)
  if (!a) return DIFERENTE
  // Quem fala é o integrante que assina a mensagem: o nome dele também chega ao cliente.
  const [i] = a.quem_fala !== null ? [{ nome: a.quem_fala }] : m.autor_id ? await tx`select coalesce(nome_exibido, setor) as nome from integrante where id = ${m.autor_id}` : []
  if (m.autor_id || i ? m.quem_fala !== prefixoDeQuemFala({ tipo: 'integrante', nome: String(i?.nome ?? '') }) : !/^\*([a-z_]{2,40}|Integrante de Atendimento) \(IA\)\*$/.test(m.quem_fala)) return DIFERENTE
  if (!a.destino || !m.destino || !mesmoEndereco(a.destino, m.destino)) return { codigo: 'DESTINO_MUDOU', mensagem: 'O endereço do contato não é mais o que a pessoa aprovou, e a mensagem não saiu. Confira o contato e peça outro cartão.' }
  if (semRe(a.assunto) !== semRe(m.assunto)) return DIFERENTE
  const email = m.destino.canal === 'email'
  const iguais = (x: ParaSair['anexos'], y: Aprovado['anexos']) => x.length === y.length && x.every((v, n) => v.documento_id === y[n]!.documento_id && v.nome === y[n]!.nome && v.hash === y[n]!.hash)
  const continua = m.junto_de !== null && !email
  const texto = continua ? m.anexos[0]?.nome : a.texto
  if (continua ? !a.anexos.slice(1).some((x) => iguais(m.anexos, [x])) : !iguais(m.anexos, email ? a.anexos : a.anexos.slice(0, 1))) return DIFERENTE
  const como = email ? [`${texto}\n\n-- \n${m.quem_fala.replaceAll('*', '')}`] : [texto, `${m.quem_fala}\n${texto}`]
  if (!como.includes(m.corpo)) return DIFERENTE
  // Com modelo da Meta, o que chega é o texto aprovado lá com estas variáveis.
  if (m.modelo && JSON.stringify([m.modelo.nome, m.modelo.idioma, m.modelo.variaveis]) !== JSON.stringify(a.modelo && [a.modelo.nome, a.modelo.idioma, a.modelo.variaveis])) return DIFERENTE
  return null
}
