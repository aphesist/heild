import { hashDe, type Tx } from '../banco.ts'

export type ModoDaCategoria = 'cartao' | 'automatico' | 'desligado'

/** Os clientes que podem receber envio automático (D-31): `escritorio.configuracao.envio_pilotos`. */
export function pilotosDe(configuracao: unknown): string[] {
  const l = (configuracao as { envio_pilotos?: unknown } | null)?.envio_pilotos
  return Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
}

/**
 * O modo que vale para este cliente. `automatico` só sai para quem está na lista de clientes-piloto;
 * para os outros, para conversa sem cliente e para escritório sem lista, vale o cartão.
 */
export function modoDaCategoria(configuracao: unknown, categoria: string, cliente_id: string | null): ModoDaCategoria {
  const modo = (configuracao as { envio_ao_cliente?: Record<string, unknown> } | null)?.envio_ao_cliente?.[categoria]
  if (modo === 'desligado') return 'desligado'
  return modo === 'automatico' && cliente_id !== null && pilotosDe(configuracao).includes(cliente_id) ? 'automatico' : 'cartao'
}

/** O que uma pessoa aprovou é este texto, a pergunta com a resposta, e nenhum outro: mudou uma letra, por onde for, não está aprovado. */
export const hashDaResposta = (p: { pergunta: string; resposta: string }) => hashDe({ pergunta: p.pergunta, resposta: p.resposta })

/** Há ao menos uma pergunta frequente aprovada pelo escritório (memória do setor)? Rascunho não conta, nem a aprovação de outro texto. */
export async function temBasePropria(tx: Tx): Promise<boolean> {
  const [m] = await tx`select valor from memoria_setor where setor = 'gestao_atendimento' and chave = 'faq'`
  const l = (Array.isArray(m?.valor) ? m.valor : []) as { pergunta?: unknown; resposta?: unknown; aprovada?: { hash?: unknown } | null }[]
  return l.some((p) => typeof p?.pergunta === 'string' && typeof p.resposta === 'string' && typeof p.aprovada?.hash === 'string' && p.aprovada.hash === hashDaResposta({ pergunta: p.pergunta, resposta: p.resposta }))
}

/**
 * O modo relido do banco, para o cartão do motor e para o envio: além dos clientes-piloto, a pergunta
 * frequente só sai sozinha com a base aprovada pelo escritório.
 */
export async function modoDeEnvioPara(tx: Tx, categoria: string, cliente_id: string | null): Promise<ModoDaCategoria> {
  const [e] = await tx`select configuracao from escritorio where id = escritorio_atual()`
  const modo = modoDaCategoria(e?.configuracao, categoria, cliente_id)
  return modo === 'automatico' && categoria === 'resposta_factual' && !(await temBasePropria(tx)) ? 'cartao' : modo
}
