import type { Tx } from '@heild/processos'
import { dispositivoDe } from './nucleo.ts'

/**
 * O anexo de um e-mail cujo remetente ninguém confirmou não entra no cliente (gatilho da BE-E6 em
 * `documento`). O gatilho segue a `mensagem_id`; aqui se fecha o outro caminho, os mesmos bytes enviados
 * de novo como arquivo solto. Integrante e automação são recusados; pessoa segue, avisada, e fica na trilha.
 *
 * Vale para bytes idênticos: um arquivo refeito tem outro SHA-256 e não é reconhecido.
 */
export interface Suspeita { mensagem_id: string; conversa_id: string }

type Extras = Record<string, unknown> | null | undefined
export const semProva = (extras: Extras) => Boolean(extras && 'remetente_nao_confirmado' in extras && !('remetente_confirmado' in extras))

/** Só conta como pessoa quem está na tela da Heild. MCP, agente externo, chat, job e extensão são automação. */
export const porAutomacao = (ctx: { ator: { tipo: string }; origem: string }) =>
  !(ctx.ator.tipo === 'pessoa' || ctx.ator.tipo === 'pessoa_cliente') || ctx.origem !== 'tela' || dispositivoDe(ctx) !== null

/** O e-mail não confirmado que trouxe estes mesmos bytes, se houver. O anexo arquivado também conta. */
export async function anexoSemProva(tx: Tx, hash: string): Promise<Suspeita | null> {
  const [m] = await tx`select m.id as mensagem_id, m.conversa_id from documento d join mensagem m on m.escritorio_id = d.escritorio_id and m.id = d.mensagem_id
    where d.hash_sha256 = ${hash} and d.mensagem_id is not null and m.extras ? 'remetente_nao_confirmado' and not m.extras ? 'remetente_confirmado' order by m.criado_em, m.id limit 1`
  return (m as Suspeita | undefined) ?? null
}

export const RECUSA_SEM_PROVA = 'Esse arquivo é igual ao anexo de um e-mail com remetente não confirmado. Uma pessoa precisa conferir o remetente ou enviar o arquivo pela tela.'
export const naTrilha = (s: Suspeita) => `igual ao anexo do e-mail não confirmado da conversa ${s.conversa_id}`
export const avisoSemProva = (s: Suspeita) => ({ codigo: 'IGUAL_A_EMAIL_NAO_CONFIRMADO' as const, mensagem: 'Esse arquivo é igual ao anexo de um e-mail com remetente não confirmado. Confira de quem ele veio.', conversa_id: s.conversa_id })
