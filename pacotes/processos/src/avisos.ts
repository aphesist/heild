import type { Tx } from './banco.ts'
import { carregarPerfil } from './contexto.ts'
import { autorizarPerfil, type Alvo, type Ferramenta } from './dominio.ts'
import { colunasDaDecisao, decisaoAssinada, type ChavesDoSelo, type DecisaoDoCartao } from './selo.ts'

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

/** O que se diz de um ato registrado cuja aprovação não confere. A causa não se sabe: a chave saiu de uso, ou o cartão mudou. */
export const APROVACAO_A_CONFERIR = 'o selo da aprovação não confere com nenhuma chave em uso, e falta conferir se ela foi legítima'

/**
 * O ato está no órgão, e se registra: é a verdade. Mas a decisão com que ele saiu não tem selo que confira com as
 * chaves em uso (a que assinou foi retirada por vazamento, por exemplo), e ninguém garante que foi a pessoa do cartão.
 * A administração recebe um aviso por ato, seja o motor ou o conector quem descobre. Verdadeiro se é o caso.
 * `incerto`: o órgão não diz de qual envio é o que ele tem, e este é um dos que podem ser.
 */
export async function avisarAprovacaoAConferir(tx: Tx, a: { escritorio_id: string; cartao_id: string | null; chaves: ChavesDoSelo | null | undefined; cliente_id: string | null; setor: string; nome: string; numero?: string | null; incerto?: boolean }): Promise<boolean> {
  const [c] = a.cartao_id ? await tx`select ${colunasDaDecisao(tx)}, (select u.nome from usuario u where u.escritorio_id = c.escritorio_id and u.id = c.decidido_por) as quem from cartao_aprovacao c where c.id = ${a.cartao_id}` : []
  if (!c || decisaoAssinada(c as unknown as DecisaoDoCartao, c.selo, a.chaves)) return false
  const admins = await tx`select id from usuario where papel = 'administrador' and situacao = 'ativo' and arquivado_em is null order by id`
  const [cli] = a.cliente_id ? await tx`select nome from cliente where id = ${a.cliente_id}` : []
  await avisarPessoas(tx, {
    escritorio_id: a.escritorio_id, id: `aprovacao-a-conferir:${a.cartao_id}`, para: admins.map((x) => x.id as string), cliente_id: a.cliente_id, setor: a.setor,
    titulo: 'Um ato está no órgão, e a aprovação dele precisa ser conferida',
    corpo: `${a.nome}${cli ? `, de ${cli.nome as string}` : ''}: ${a.incerto ? 'o órgão tem um registro deste ato' : 'o órgão tem o envio'}${a.numero ? ` (${a.numero})` : ''}, ${a.incerto ? 'sem dizer de qual envio ele é. Um dos que podem ser saiu com uma aprovação cujo selo não confere' : 'e o selo da aprovação não confere'} com nenhuma chave em uso. A chave que assinou foi retirada, ou o cartão foi alterado. ${c.quem ? `O cartão diz que quem aprovou foi ${c.quem as string}: confirme com essa pessoa` : 'Confira quem aprovou'} se a aprovação foi legítima. Se não foi, veja com o órgão como desfazer ou retificar.`,
  })
  return true
}
