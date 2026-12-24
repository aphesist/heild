import type { Tx } from '@heild/processos'
import { ehEmail, type Canal } from './canal.ts'
import type { DepsCrm } from './nucleo.ts'

/**
 * O contato novo do dia e o relógio das iniciadas: 30 a 60 s entre elas, com pausa por bloco. Roda uma
 * vez por mensagem, quando se sabe que ela saiu, seja pela resposta do envio, pelo eco ou pela consulta.
 */
export async function marcarRitmo(d: DepsCrm, tx: Tx, p: { canal: Canal; identidade_id: string | null; natureza: 'resposta' | 'iniciada' }) {
  const [k] = p.identidade_id ? await tx`select bool_and(primeira_entrada_em is null and primeira_saida_em is null) as novo from contato_canal where canal_id = ${p.canal.id} and identidade_id = ${p.identidade_id}` : []
  if (p.identidade_id) await tx`update contato_canal set primeira_saida_em = coalesce(primeira_saida_em, now()), ultima_saida_em = now() where canal_id = ${p.canal.id} and identidade_id = ${p.identidade_id}`
  if (p.natureza !== 'iniciada' || ehEmail(p.canal)) return
  const { bloco, intervalo_iniciadas_s: [min, max] } = d.config
  const sorteio = min + Math.random() * (max - min)
  const hoje = tx`(${d.agora()}::timestamptz at time zone 'America/Sao_Paulo')::date`
  await tx`
    insert into ritmo_canal (escritorio_id, canal_id, dia, novos_no_dia, no_bloco, proxima_iniciada_em)
    values (${p.canal.escritorio_id}, ${p.canal.id}, ${hoje}, ${k?.novo ? 1 : 0}, 1, now() + make_interval(secs => ${sorteio}::float8))
    on conflict (escritorio_id, canal_id) do update set
      no_bloco = case when ritmo_canal.no_bloco + 1 >= ${bloco.tamanho} then 0 else ritmo_canal.no_bloco + 1 end,
      proxima_iniciada_em = now() + make_interval(secs => case when ritmo_canal.no_bloco + 1 >= ${bloco.tamanho} then ${bloco.pausa_s}::float8 else ${sorteio}::float8 end),
      novos_no_dia = case when ritmo_canal.dia = ${hoje} then ritmo_canal.novos_no_dia else 0 end + ${k?.novo ? 1 : 0}, dia = ${hoje}`
}
