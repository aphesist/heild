import { hashDe, type Tx } from '@heild/processos'

/**
 * O cartão autoriza ESTE ato? Aprovado, por uma pessoa do escritório, da ferramenta certa e com os
 * mesmos argumentos que vão sair (o hash é o que o motor grava quando a pessoa decide). Roda na
 * transação do escritório, então cartão de outro não é achado. Os conectores conferem antes de
 * começar; o cofre confere de novo, no banco, antes de usar o certificado.
 */
export async function cartaoAutoriza(tx: Tx, c: { cartao_id: string | null | undefined; ferramenta: string; cliente_id: string | null; entrada: Record<string, unknown> | null | undefined }): Promise<boolean> {
  if (!c.cartao_id || !c.entrada) return false
  const [l] = await tx`
    select c.status, c.ferramenta, c.argumentos_hash, u.id as pessoa from cartao_aprovacao c
    left join usuario u on u.escritorio_id = c.escritorio_id and u.id = c.decidido_por where c.id = ${c.cartao_id}`
  const argumentos = { ...(c.cliente_id ? { cliente_id: c.cliente_id } : {}), ...c.entrada }
  return Boolean(l && (l.status === 'aprovado' || l.status === 'editado_e_aprovado') && l.pessoa && l.ferramenta === c.ferramenta && l.argumentos_hash && l.argumentos_hash === hashDe(argumentos))
}
