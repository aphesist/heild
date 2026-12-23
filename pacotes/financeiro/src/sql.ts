import type { Tx } from '@heild/processos'
import { deReais, dia, type Centavos } from './dinheiro.ts'
import { SETOR, type Aprovador } from './regras.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type L = Record<string, any>
const JSONB = new Set(['linhas', 'historico', 'extras', 'agregado', 'excecoes', 'mudancas', 'vinculo', 'corpo', 'argumentos', 'acao', 'configuracao'])
const pronto = (tx: Tx, l: L) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, JSONB.has(k) && v !== null && v !== undefined ? tx.json(v as never) : (v ?? null)]))

export async function inserir(tx: Tx, escritorio_id: string, tabela: string, linhas: L[]) {
  for (let i = 0; i < linhas.length; i += 100) await tx`insert into ${tx(tabela)} ${tx(linhas.slice(i, i + 100).map((l) => pronto(tx, { escritorio_id, ...l })) as never)}`
}
export async function mudar(tx: Tx, tabela: string, id: string, l: L) {
  await tx`update ${tx(tabela)} set ${tx(pronto(tx, l) as never)} where id = ${id}`
}
/** Quem decide dinheiro: Administradores e Gestores do setor (a mesma regra das operações). */
export async function aprovadoresSql(tx: Tx): Promise<Aprovador[]> {
  return (await tx`
    select u.id, u.papel from usuario u where u.arquivado_em is null and u.situacao = 'ativo' and (u.papel = 'administrador' or (u.papel = 'gestor' and exists (
      select 1 from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id
      where v.usuario_id = u.id and s.codigo = ${SETOR} and v.modo = 'gestao' and v.arquivado_em is null and v.vigente_ate is null)))
    order by u.id`) as unknown as Aprovador[]
}
/** Aviso no sino de quem cuida do Financeiro. `id` fixo: o mesmo problema não avisa duas vezes. */
export async function avisar(tx: Tx, escritorio_id: string, a: { id: string; titulo: string; corpo: string; cliente_id?: string | null; prioridade?: 'alta' | 'normal'; acao?: unknown; /** Só para os Administradores (para toda a gestão, se não houver nenhum ativo). */ ao_administrador?: boolean }) {
  const todos = await aprovadoresSql(tx)
  const adms = a.ao_administrador ? todos.filter((x) => x.papel === 'administrador') : []
  const quem = (adms.length ? adms : todos).map((x) => x.id)
  if (!quem.length) return
  await tx`
    insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, acao, publicada_por_tipo, quando)
    values (${escritorio_id}, ${a.id}, 'usuario', ${quem}, ${a.cliente_id ?? null}, ${SETOR}, 'financeiro', ${a.prioridade ?? 'alta'}, ${a.titulo}, ${a.corpo}, ${a.acao ? tx.json(a.acao as never) : null}, 'sistema', 'agora')
    on conflict do nothing`
}
export const paraParcela = (p: L) => ({ id: p.id as string | null, numero: Number(p.numero), vencimento: dia(p.vencimento), valor: deReais(p.valor), pago: deReais(p.valor_pago), situacao: p.situacao as string })
export const centavos = (v: unknown): Centavos => Number(v ?? 0)
export const agrupar = (ls: readonly L[], campo: string) => ls.reduce<Map<string, L[]>>((m, l) => m.set(l[campo], [...(m.get(l[campo]) ?? []), l]), new Map())
