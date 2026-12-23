import { avisar } from '@heild/cofre'
import type { Tx } from '@heild/processos'
import { ensaiado, type Dependencias, type Linha } from './base.ts'
import type { Captura, DefinicaoConector } from './contrato.ts'

/** Por que uma captura não pode começar, mesmo com credencial boa. */
export type Impedimento = 'ensaio' | 'outro_sistema'

export const FRASE_IMPEDIMENTO = {
  ensaio: 'Este serviço está desligado até o ensaio com o órgão confirmar o formato.',
  outro_sistema: 'Falta dizer se outro sistema já busca estas notas. O órgão mantém uma fila só por CNPJ: com dois lendo, cada um fica com parte.',
  bloqueio: 'O órgão bloqueou as consultas deste CNPJ duas vezes seguidas. Quase sempre é outro sistema perguntando na mesma fila.',
  divide: 'Outro sistema está buscando as notas deste CNPJ no órgão, e a fila é uma só: parte delas foi para ele.',
} as const

/**
 * As duas condições para falar com o órgão: o formato foi ensaiado e, na fila única, alguém disse que
 * não há outro sistema (no termo do certificado) ou escolheu conviver com ele (na captura).
 */
export async function impedimentoDe(d: Dependencias, tx: Tx, def: DefinicaoConector, cap: Captura, k: { cliente_id: string | null; convivencia: string | null; outro_sistema?: string | null }): Promise<Impedimento | null> {
  if (!ensaiado(d, def)) return 'ensaio'
  if (!cap.fila_unica || k.convivencia) return null
  let resposta = k.outro_sistema
  if (resposta === undefined) {
    const [c] = await tx`select outro_sistema from credencial where situacao = 'ativa' and tipo = any(${cap.credencial ?? []}) and coalesce(cliente_id, '') = ${k.cliente_id ?? ''} order by criado_em desc limit 1`
    // Sem credencial não há o que perguntar ainda: a falta dela é que para a captura.
    if (!c) return null
    resposta = c.outro_sistema as string | null
  }
  return resposta === 'nao' ? null : 'outro_sistema'
}

/** Abre a pendência uma vez por captura: o aviso repetido com a mesma chave não entra de novo. */
export async function pedirResposta(tx: Tx, def: DefinicaoConector, conexao: Linha, cap: Captura, cliente_id: string | null) {
  const [c] = cliente_id ? await tx`select nome from cliente where id = ${cliente_id}` : []
  await avisar(tx, { chave: `outro-sistema:${conexao.id}:${cap.nome}:${cliente_id ?? ''}`, prioridade: 'normal', categoria: 'conectores', cliente_id, setor_id: null, titulo: `${def.nome}: falta uma resposta${c ? ` sobre ${c.nome as string}` : ''}`, corpo: `${FRASE_IMPEDIMENTO.outro_sistema} Responda em Notas, Captura.` })
}
