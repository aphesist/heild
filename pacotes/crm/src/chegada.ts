import type { Tx } from '@heild/processos'
import { avisarDaConversa, avisarResponsavel, responsavelValido } from './atendimento.ts'
import { quemAvisar } from './canal.ts'
import { anotarNaTela, clienteArquivado, type Conversa } from './conversa.ts'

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

/**
 * Avisa quem atende que o cliente escreveu, em qualquer canal. Com o cliente arquivado, ninguém automático leva a
 * mensagem adiante: o dono da conversa, se ainda trabalha aqui, ou quem gere o setor, precisa saber.
 * `sem_dono_avisa`: no número e na caixa, a conversa sem responsável espera na triagem e não avisa ninguém; no app não
 * há triagem, e o aviso vai a quem gere o setor.
 */
export async function avisarChegada(tx: Tx, c: Conversa, m: { titulo: string; texto?: string; sem_dono_avisa?: boolean }): Promise<void> {
  if (await clienteArquivado(tx, c)) return avisarDaConversa(tx, c, await quemAvisar(tx, [c.responsavel_id], c.setor_id), 'Mensagem de cliente arquivado', m.texto)
  if (m.sem_dono_avisa) return avisarDaConversa(tx, c, await quemAvisar(tx, [c.responsavel_id], c.setor_id), m.titulo, m.texto)
  return avisarResponsavel(tx, c, m.titulo, m.texto)
}

/**
 * A entrada única da mensagem do cliente que não vem de um número nem de uma caixa: a do app. O executor a chama para
 * toda mensagem de entrada que grava, por qualquer operação ou ferramenta, na transação dela; quem escreve só grava a
 * mensagem. O status, a prévia e a hora são do servidor, e quem atende é avisado, também quando a conversa reabre.
 * `antes` é o status de quando a mensagem chegou (a tela pode ter mandado o novo junto); nulo, a conversa nasceu com ela.
 */
export async function chegouPeloApp(tx: Tx, p: { conversa_id: string; mensagem_id: string; antes: string | null }): Promise<{ conversa: Record<string, unknown>; reaberta: boolean } | null> {
  const [atual] = await tx`select * from conversa where id = ${p.conversa_id} for update`
  const [m] = await tx`select corpo, autor_nome, jsonb_array_length(case when jsonb_typeof(extras->'anexos') = 'array' then extras->'anexos' else '[]'::jsonb end) as anexos from mensagem where id = ${p.mensagem_id}`
  if (!atual || !m) return null
  const veio = { ...atual, status: p.antes ?? atual.status } as unknown as Conversa
  const reaberta = p.antes === 'resolvida'
  const c = (p.antes === null ? null : await clienteEscreveu(tx, veio)) ?? (atual as unknown as Conversa)
  const texto = String(m.corpo ?? '').trim() || (m.anexos ? 'Mandou um arquivo.' : 'Mandou uma mensagem.')
  await anotarNaTela(tx, c.id, m.autor_nome as string | null, texto)
  await avisarChegada(tx, c, { titulo: reaberta ? 'O cliente voltou a escrever numa conversa encerrada' : p.antes === null ? 'Conversa nova pelo app' : 'Mensagem nova na conversa', texto, sem_dono_avisa: true })
  const [conversa] = await tx`select * from conversa where id = ${c.id}`
  return { conversa: conversa as Record<string, unknown>, reaberta }
}
