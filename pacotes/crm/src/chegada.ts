import type { Tx } from '@heild/processos'
import { avisarDaConversa, avisarResponsavel, responsavelValido } from './atendimento.ts'
import { quemAvisar } from './canal.ts'
import { anotarNaTela, clienteArquivado, liberarMudanca, ordemNoApp, type Conversa } from './conversa.ts'

/** A conversa volta a quem atende: a encerrada reabre, e só fica com quem ainda atende o setor. */
export async function voltarAoAtendimento(tx: Tx, c: Conversa): Promise<Conversa> {
  const responsavel_id = c.status === 'resolvida' ? await responsavelValido(tx, c) : c.responsavel_id
  const [r] = await tx`update conversa set status = ${responsavel_id ? 'em_atendimento' : 'nova'}, responsavel_id = ${responsavel_id}, resolvida_em = null, motivo_resolucao = null, aguardando_ate = null, arquivado_em = null where id = ${c.id} returning *`
  return r as unknown as Conversa
}

/**
 * A conversa em que o assunto continua: a transferida é só leitura, e o que o cliente ainda escreve por ela é de quem
 * o atende agora. Sem nenhuma depois dela, é ela mesma. Vale o elo, não o status: a transferida que reabriu antes de ele
 * existir continua aberta, e o assunto está na outra.
 */
export async function seguirTransferencia(tx: Tx, c: Conversa): Promise<Conversa> {
  let atual = c
  for (let n = 0; n < 20; n++) {
    const [s] = await tx`select * from conversa where transferida_de = ${atual.id} order by criado_em desc, id desc limit 1 for update`
    if (!s) break
    atual = s as unknown as Conversa
  }
  return atual
}

/**
 * O status é efeito da mensagem do cliente, em qualquer canal e na transação dela: a volta dele encerra a
 * espera por ele e reabre a encerrada. A que espera alguém do escritório continua esperando. A que chega
 * atrasada (`em`, de antes da nossa última fala) não responde ao que se perguntou, e não encerra a espera.
 * Quem grava a mensagem chama; o app do cliente nunca muda o status. Nulo quando nada muda.
 */
export async function clienteEscreveu(tx: Tx, c: Conversa, em?: Date): Promise<Conversa | null> {
  if (c.status === 'resolvida') return voltarAoAtendimento(tx, c)
  if (c.status !== 'aguardando_cliente') return null
  const [depois] = em ? await tx`select 1 from mensagem where conversa_id = ${c.id} and direcao = 'saida' and status_entrega is distinct from 'falhou' and criado_em > ${em} limit 1` : []
  return depois ? null : voltarAoAtendimento(tx, c)
}

/**
 * Avisa quem atende que o cliente escreveu, em qualquer canal. Com o cliente arquivado, ninguém automático leva a
 * mensagem adiante: o dono da conversa, se ainda trabalha aqui, ou quem gere o setor, precisa saber.
 * `sem_dono_avisa`: no número e na caixa, a conversa nova sem responsável entra na fila do setor (na lista, com o contador)
 * e não toca o sino a cada uma; no app não há triagem, e o aviso vai a quem gere o setor. A encerrada que volta sem o
 * responsável, porque ele não atende mais o setor, avisa quem gere em qualquer canal.
 */
export async function avisarChegada(tx: Tx, c: Conversa, m: { titulo: string; texto?: string; sem_dono_avisa?: boolean }): Promise<void> {
  if (await clienteArquivado(tx, c)) return avisarDaConversa(tx, c, await quemAvisar(tx, [c.responsavel_id], c), 'Mensagem de cliente arquivado', m.texto)
  if (m.sem_dono_avisa) return avisarDaConversa(tx, c, await quemAvisar(tx, [c.responsavel_id], c), m.titulo, m.texto)
  return avisarResponsavel(tx, c, m.titulo, m.texto)
}

/**
 * A entrada única da mensagem do cliente que não vem de um número nem de uma caixa: a do app. O executor a chama para
 * toda mensagem de entrada que grava, por qualquer operação ou ferramenta, na transação dela; quem escreve só grava a
 * mensagem. O status, a prévia, a hora e o contador de não lidas são do servidor, e quem atende é avisado, também
 * quando a conversa reabre. A que foi escrita numa conversa transferida vai para a que continua dela.
 * `antes` é a conversa de quando as mensagens chegaram (a tela pode ter mandado o status e o contador novos junto);
 * nulo, ela nasceu com elas.
 */
export async function chegouPeloApp(tx: Tx, p: { conversa_id: string; mensagem_ids: string[]; antes: { status: string; nao_lidas?: number } | null }): Promise<{ conversas: Linha[]; mensagens: Linha[]; conversa: Linha; reaberta: boolean } | null> {
  const [atual] = await tx`select * from conversa where id = ${p.conversa_id} for update`
  if (!atual) return null
  const escrita = { ...atual, status: p.antes?.status ?? atual.status } as unknown as Conversa
  let c = p.antes ? await seguirTransferencia(tx, escrita) : escrita
  const levou = c.id !== escrita.id
  const conversas: Linha[] = []
  let mensagens: Linha[] = []
  if (levou) {
    // A transferida continua encerrada, e como transferida, ainda que o pedido tenha tentado reabri-la.
    const [a] = await tx`update conversa set status = 'resolvida', motivo_resolucao = 'transferida', resolvida_em = coalesce(resolvida_em, now()) where id = ${escrita.id} returning *`
    conversas.push(a!)
    for (const id of p.mensagem_ids) {
      await liberarMudanca(tx, id)
      await tx`update mensagem set conversa_id = ${c.id}, ordem = ${ordemNoApp(tx, c.id)} where id = ${id}`
    }
    mensagens = [...(await tx`select * from mensagem where id = any(${p.mensagem_ids})`)]
  }
  const reaberta = p.antes !== null && (c.status === 'resolvida' || c.arquivado_em !== null)
  // Conversa arquivada não aparece a ninguém: com mensagem nova do cliente, volta como a encerrada.
  if (p.antes) c = (reaberta ? await voltarAoAtendimento(tx, { ...c, status: 'resolvida' }) : await clienteEscreveu(tx, c)) ?? c
  const [m] = await tx`select corpo, autor_nome, jsonb_array_length(case when jsonb_typeof(extras->'item'->'anexos') = 'array' then extras->'item'->'anexos' else '[]'::jsonb end) as anexos from mensagem where id = ${p.mensagem_ids.at(-1)!}`
  const texto = String(m!.corpo ?? '').trim() || (m!.anexos ? 'Mandou um arquivo.' : 'Mandou uma mensagem.')
  // Sem `nao_lidas`, o pedido não mexeu na conversa, e o que vale é o que está gravado.
  const nao_lidas = (p.antes === null ? 0 : ((levou ? undefined : p.antes.nao_lidas) ?? naoLidasDe(c.extras))) + p.mensagem_ids.length
  await anotarNaTela(tx, c.id, m!.autor_nome as string | null, texto, nao_lidas)
  await avisarChegada(tx, c, { titulo: reaberta ? 'O cliente voltou a escrever numa conversa encerrada' : p.antes === null ? 'Conversa nova pelo app' : 'Mensagem nova na conversa', texto, sem_dono_avisa: true })
  const [conversa] = await tx`select * from conversa where id = ${c.id}`
  conversas.push(conversa!)
  return { conversas, mensagens, conversa: conversa!, reaberta }
}
type Linha = Record<string, unknown>

/** Quantas mensagens do cliente a equipe ainda não leu, no contador que a tela mostra e zera. */
export const naoLidasDe = (extras: unknown) => Number((extras as { tela?: { naoLidas?: unknown } } | null)?.tela?.naoLidas) || 0
