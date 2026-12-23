import { avisar } from '@heild/cofre'
import type { Tx } from '@heild/processos'
import type { Dependencias, Linha } from './base.ts'
import type { Capacidade, DefinicaoConector, ErroConector } from './contrato.ts'

/**
 * Quem precisa saber do que houve com um envio, além do Administrador: quem deu a última ordem sobre ele,
 * quem pediu e quem aprovou o cartão, e a gestão do setor. Só contas ativas.
 */
export async function quemCuida(tx: Tx, o: { setor: string; cartao_id?: string | null; pessoa_id?: string | null }): Promise<string[]> {
  const linhas = await tx`
    select u.id from usuario u where u.situacao = 'ativo' and u.arquivado_em is null and (
      u.id = ${o.pessoa_id ?? null}
      or exists (select 1 from cartao_aprovacao c where c.id = ${o.cartao_id ?? null} and (u.id = c.decidido_por or u.id = c.usuario_dono_id or (c.pedido_por_tipo = 'usuario' and u.id = c.pedido_por_id)))
      or exists (select 1 from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id
        where v.usuario_id = u.id and v.modo = 'gestao' and v.arquivado_em is null and (v.vigente_ate is null or v.vigente_ate >= current_date) and s.codigo = ${o.setor}))
    order by u.id`
  return linhas.map((l) => l.id as string)
}

type Envio = { def: DefinicaoConector; cap: Capacidade; id: string; cliente_id: string | null; cartao_id: string | null; pessoa_id: string | null; erro: ErroConector }
const doCliente = async (tx: Tx, cliente_id: string | null) => {
  const [c] = cliente_id ? await tx`select nome from cliente where id = ${cliente_id}` : []
  return c ? `: ${c.nome as string}` : ''
}

/** O envio acabou sem nada ter saído desta vez. Quem mandou, pediu ou aprovou pode achar que foi. */
export async function avisarSemEnvio(d: Dependencias, tx: Tx, e: Envio) {
  await avisar(tx, {
    chave: `sem-envio:${e.id}:${d.agora().toISOString()}`, prioridade: 'alta', categoria: 'conectores', cliente_id: e.cliente_id, setor_id: null, para: await quemCuida(tx, { setor: e.def.setor, cartao_id: e.cartao_id, pessoa_id: e.pessoa_id }),
    titulo: `Encerrado sem envio${await doCliente(tx, e.cliente_id)}`, corpo: `${e.cap.descricao}: nada saiu agora, e a Heild não tenta de novo sozinha. ${e.erro.message}`,
  })
}

/** Perguntado sobre o envio em dúvida, o órgão mostrou outra coisa. Uma vez por resposta diferente. */
export async function avisarDoQueConsta(tx: Tx, e: Envio) {
  await avisar(tx, {
    chave: `consta-outro:${e.id}:${e.erro.codigo_externo ?? 'recusa'}`, prioridade: 'urgente', categoria: 'conectores', cliente_id: e.cliente_id, setor_id: null, para: await quemCuida(tx, { setor: e.def.setor, cartao_id: e.cartao_id, pessoa_id: e.pessoa_id }),
    titulo: `O órgão respondeu, e não é o que foi enviado${await doCliente(tx, e.cliente_id)}`, corpo: `${e.cap.descricao}: a Heild perguntou sobre o envio sem confirmação. ${e.erro.message} O envio continua em dúvida, e nada mais sai até alguém decidir em Configurações, Conectores.`,
  })
}

/** Quem deu a ordem que está na fila (`resolucao`), para o aviso chegar a ela. */
export const pessoaDa = (resolucao: Linha | null | undefined): string | null => (typeof resolucao?.por_id === 'string' ? resolucao.por_id : null)
