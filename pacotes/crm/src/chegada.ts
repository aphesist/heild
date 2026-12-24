import type { Tx } from '@heild/processos'
import { responsavelValido } from './atendimento.ts'
import type { Conversa } from './conversa.ts'

/** A conversa volta a quem atende: a encerrada reabre, e só fica com quem ainda atende o setor. */
export async function voltarAoAtendimento(tx: Tx, c: Conversa): Promise<Conversa> {
  const responsavel_id = c.status === 'resolvida' ? await responsavelValido(tx, c) : c.responsavel_id
  const [r] = await tx`update conversa set status = ${responsavel_id ? 'em_atendimento' : 'nova'}, responsavel_id = ${responsavel_id}, resolvida_em = null, motivo_resolucao = null, aguardando_ate = null where id = ${c.id} returning *`
  return r as unknown as Conversa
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

/** O mesmo, para a mensagem que o executor gravou (o app). `antes` é o status de quando ela chegou: a tela pode ter mandado o novo junto. */
export async function clienteEscreveuPeloApp(tx: Tx, conversa_id: string, antes: string): Promise<{ conversa: Record<string, unknown>; reaberta: boolean } | null> {
  const [c] = await tx`select * from conversa where id = ${conversa_id} for update`
  const conversa = c && (await clienteEscreveu(tx, { ...c, status: antes } as unknown as Conversa))
  return conversa ? { conversa: conversa as unknown as Record<string, unknown>, reaberta: antes === 'resolvida' } : null
}
