import type { Tx } from './banco.ts'
import { carregarPerfil } from './contexto.ts'
import { autorizarPerfil, type Alvo, type Ferramenta } from './dominio.ts'

/** Só quem hoje tem a conta ativa e alcança o assunto: um aviso leva o nome do cliente. */
export async function quemAindaAlcanca(tx: Tx, ids: (string | null | undefined)[], f: Ferramenta, alvo: Alvo): Promise<string[]> {
  const saida: string[] = []
  for (const id of new Set(ids)) {
    const perfil = id ? await carregarPerfil(tx, id) : null
    if (perfil && autorizarPerfil(perfil, f, alvo).permitido) saida.push(perfil.usuario_id)
  }
  return saida
}

/** Quem gere o setor e o Administrador. */
export async function gestaoDoSetor(tx: Tx, setor: string): Promise<string[]> {
  const linhas = await tx`
    select distinct u.id from usuario u
    left join vinculo_setor v on v.escritorio_id = u.escritorio_id and v.usuario_id = u.id and v.arquivado_em is null and v.modo = 'gestao'
    left join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id
    where u.situacao = 'ativo' and u.arquivado_em is null and (u.papel = 'administrador' or s.codigo = ${setor}) order by u.id`
  return linhas.map((l) => l.id as string)
}

/**
 * Nenhum aviso se perde calado: sem ninguém que alcance o assunto hoje, ele fica guardado sem destinatário, e a
 * primeira conta de gestão que o alcançar o recebe ao entrar (`entregar_avisos_sem_dono`, no banco).
 * `so_se_houver`: o aviso só interessa àquela pessoa, e sem ela não há o que guardar.
 * `setor` é o código, como na execução; o aviso guarda o identificador, como a tela o lê.
 */
export async function avisarPessoas(tx: Tx, a: { escritorio_id: string; id: string; para: string[]; so_se_houver?: boolean; cliente_id: string | null; setor: string; titulo: string; corpo: string; categoria?: string; acao?: Record<string, unknown> }) {
  if (!a.para.length && a.so_se_houver) return
  await tx`
    insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, acao, publicada_por_tipo, quando)
    values (${a.escritorio_id}, ${a.id}, 'usuario', ${a.para}, ${a.cliente_id}, (select id from setor where codigo = ${a.setor} limit 1), ${a.categoria ?? 'sistema'}, 'alta', ${a.titulo}, ${a.corpo}, ${a.acao ? tx.json(a.acao as never) : null}, 'sistema', ${new Date().toISOString()})
    on conflict (escritorio_id, id) do nothing`
}
