import type { KeyObject } from 'node:crypto'
import { argumentosEfetivos, colunasDaDecisao, hashDe, seloConfere, type DecisaoDoCartao, type Tx } from '@heild/processos'

/**
 * O cartão autoriza ESTE ato? Roda na transação do escritório, então cartão de outro não é achado. Os
 * conectores conferem antes de começar; o cofre confere de novo antes de usar o certificado. Vale só se:
 *  - é da ferramenta certa, e a entrada que vai sair é a que está nele (o cliente é o do pedido, nunca
 *    um que veio dentro da entrada). Num `editado_e_aprovado`, o que está nele é a edição;
 *  - o hash gravado é o do pedido gravado;
 *  - decidiu uma pessoa do escritório que estava entre as que podiam (pela conta, por ser `administrador`
 *    ou por gerir o setor de `gestor:<setor>`), antes de o cartão expirar;
 *  - nasceu de uma execução do motor que não foi cancelada;
 *  - ainda não foi usado: depois que o órgão aceitou, o mesmo cartão não assina nem envia de novo;
 *  - com a chave pública no processo (sempre, fora do desenvolvimento), a API assinou esta decisão.
 */
export async function cartaoAutoriza(tx: Tx, c: { cartao_id: string | null | undefined; ferramenta: string; cliente_id: string | null; entrada: Record<string, unknown> | null | undefined; chave_do_selo?: KeyObject | null }): Promise<boolean> {
  if (!c.cartao_id || !c.entrada || Object.hasOwn(c.entrada, 'cliente_id')) return false
  const [l] = await tx`
    select ${colunasDaDecisao(tx)},
      u.id is not null and (c.decidido_por = any(c.pode_aprovar)
        or (u.papel = 'administrador' and exists (select 1 from unnest(c.pode_aprovar) q where q = 'administrador' or starts_with(q, 'gestor:')))
        or (u.papel = 'gestor' and exists (
          select 1 from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id
          where v.escritorio_id = u.escritorio_id and v.usuario_id = u.id and v.modo = 'gestao' and v.arquivado_em is null and v.vigente_de <= current_date and (v.vigente_ate is null or v.vigente_ate >= current_date)
            and 'gestor:' || s.codigo = any(c.pode_aprovar)))) as decidiu_quem_podia,
      exists (select 1 from execucao e where e.escritorio_id = c.escritorio_id and e.id = c.execucao_id and e.estado <> 'cancelada') as tem_execucao,
      exists (select 1 from credencial_uso s where s.escritorio_id = c.escritorio_id and s.cartao_id = c.id and s.aceito_em is not null) as usado
    from cartao_aprovacao c left join usuario u on u.escritorio_id = c.escritorio_id and u.id = c.decidido_por where c.id = ${c.cartao_id}`
  if (!l || (l.status !== 'aprovado' && l.status !== 'editado_e_aprovado') || l.tipo !== 'aprovacao' || l.ferramenta !== c.ferramenta) return false
  if (!l.decidiu_quem_podia || !l.tem_execucao || l.usado) return false
  if (l.expira_em && new Date(l.decidido_em).getTime() > new Date(l.expira_em).getTime()) return false
  const argumentos = { ...c.entrada, ...(c.cliente_id ? { cliente_id: c.cliente_id } : {}) }
  if (!l.argumentos_hash || l.argumentos_hash !== hashDe(l.argumentos) || hashDe(argumentosEfetivos(l as unknown as DecisaoDoCartao)) !== hashDe(argumentos)) return false
  return !c.chave_do_selo || seloConfere(l as unknown as DecisaoDoCartao, l.selo, c.chave_do_selo)
}
