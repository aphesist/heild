import type { KeyObject } from 'node:crypto'
import { hashDe, type Tx } from '@heild/processos'
import { seloConfere, type DecisaoDoCartao } from './selo.ts'

/**
 * O cartão autoriza ESTE ato? Roda na transação do escritório, então cartão de outro não é achado. Os
 * conectores conferem antes de começar; o cofre confere de novo antes de usar o certificado. Vale só se:
 *  - é da ferramenta certa, e a entrada que vai sair é a que está nele (o cliente é o do pedido, nunca
 *    um que veio dentro da entrada);
 *  - o hash gravado é o dos argumentos gravados;
 *  - decidiu uma pessoa do escritório que estava entre as que podiam, antes de o cartão expirar;
 *  - nasceu de uma execução do motor que não foi cancelada;
 *  - ainda não foi usado: depois que o órgão aceitou, o mesmo cartão não assina nem envia de novo.
 */
export async function cartaoAutoriza(tx: Tx, c: { cartao_id: string | null | undefined; ferramenta: string; cliente_id: string | null; entrada: Record<string, unknown> | null | undefined; chave_do_selo?: KeyObject | null }): Promise<boolean> {
  if (!c.cartao_id || !c.entrada || Object.hasOwn(c.entrada, 'cliente_id')) return false
  // `to_jsonb`: a coluna do selo é de outra migração, e pode ainda não existir.
  const [l] = await tx`
    select c.escritorio_id, c.id, c.execucao_id, c.ferramenta, c.argumentos, c.argumentos_hash, c.status, c.tipo, c.decidido_por, c.decidido_em, c.expira_em, to_jsonb(c) ->> 'selo_decisao' as selo,
      u.id is not null and c.decidido_por = any(c.pode_aprovar) as decidiu_quem_podia,
      exists (select 1 from execucao e where e.escritorio_id = c.escritorio_id and e.id = c.execucao_id and e.estado <> 'cancelada') as tem_execucao,
      exists (select 1 from credencial_uso s where s.escritorio_id = c.escritorio_id and s.cartao_id = c.id and s.aceito_em is not null) as usado
    from cartao_aprovacao c left join usuario u on u.escritorio_id = c.escritorio_id and u.id = c.decidido_por where c.id = ${c.cartao_id}`
  if (!l || (l.status !== 'aprovado' && l.status !== 'editado_e_aprovado') || l.tipo !== 'aprovacao' || l.ferramenta !== c.ferramenta) return false
  if (!l.decidiu_quem_podia || !l.tem_execucao || l.usado) return false
  if (l.expira_em && new Date(l.decidido_em).getTime() > new Date(l.expira_em).getTime()) return false
  const argumentos = { ...c.entrada, ...(c.cliente_id ? { cliente_id: c.cliente_id } : {}) }
  if (!l.argumentos_hash || l.argumentos_hash !== hashDe(argumentos) || l.argumentos_hash !== hashDe(l.argumentos)) return false
  return !c.chave_do_selo || seloConfere(l as unknown as DecisaoDoCartao, l.selo, c.chave_do_selo)
}
