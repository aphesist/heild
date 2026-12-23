import type { Tx } from './banco.ts'
import { naDecisaoDoCartao } from './cartao.ts'
import { ErroPermissao, ErroRegra, type ContextoExec } from './contexto.ts'
import { autorizarFerramenta, type Ferramenta } from './dominio.ts'
import type { PortaEventos } from './eventos.ts'

/**
 * Desiste de uma execução que parou com o envio reservado e sem ter saído, para outra poder ser pedida.
 * Sem isto a única saída dela é `execucao.retomar`, que envia exatamente o que foi aprovado.
 *
 * Só quem pode retomar (uma pessoa: a dona da execução ou a gestão do setor), e só quando a marca do envio diz que nada foi para fora. A marca é da estrutura de
 * conectores (`conexao_execucao.pode_ter_saido`), gravada antes de mandar, com a linha do envio presa. Aqui se
 * prende a mesma linha, e depois o efeito, na ordem do conector: um dos dois chega primeiro, e o outro vê o
 * que ele fez. Então, ou a pessoa desiste e ninguém mais envia (o worker que voltou perde a reserva, e o
 * envio parado se encerra aqui, onde `rotina.reprocessar` não o acha mais), ou o envio saiu ou voltou para a
 * fila, e a desistência é recusada.
 *
 * Quem aprovou o ato é avisado: ele contava que tivesse saído.
 *
 * Ferramenta de conector fora da estrutura não tem a marca: não se sabe se saiu, e só dá para retomar.
 */
export async function desistirDaExecucaoParada(tx: Tx, eventos: Pick<PortaEventos, 'gravar'>, ctx: ContextoExec, p: { execucao_id: string; motivo: string }): Promise<{ evento_id: string; chaves: string[] }> {
  const motivo = p.motivo.trim()
  if (!motivo) throw new ErroRegra('MOTIVO_OBRIGATORIO', 'Desistir de uma execução exige o motivo.')
  if (ctx.ator.tipo !== 'pessoa') throw new ErroRegra('SO_PESSOA', 'Desistir do que já foi aprovado só uma pessoa faz.')
  const [ex] = await tx`select * from execucao where id = ${p.execucao_id} for update`
  if (!ex) throw new ErroRegra('EXECUCAO_INEXISTENTE', 'Execução não encontrada.')
  // A mesma regra de `execucao.retomar`: quem pediu ou responde por ela, ou a gestão do setor.
  const ehDono = [ex.solicitante_id, ex.responsavel_id].includes(ctx.ator.perfil.usuario_id)
  const dec = autorizarFerramenta(ctx, { nome: 'execucao.desistir', modulo: 'painel', nivel: 'executar', setor: ex.setor, gestao: !ehDono } as Ferramenta, { setor_id: ex.setor, cliente_id: ex.cliente_id })
  if (!dec.permitido || dec.aprovacao) throw new ErroPermissao('execucao.desistir', dec.permitido ? 'Desistir exige uma pessoa.' : dec.motivo)
  if (ex.estado !== 'falhou' && ex.estado !== 'parcial') throw new ErroRegra('EXECUCAO_NAO_PARADA', `Só se desiste do que parou, e esta execução está em ${ex.estado}.`)
  await tx`select 1 from conexao_execucao where tipo = 'envio' and chave in (select chave from efeito_externo where execucao_id = ${ex.id} and estado = 'reservado') order by id for update`
  const efeitos = await tx`select chave, ferramenta, cartao_id from efeito_externo where execucao_id = ${ex.id} and estado = 'reservado' order by chave for update`
  if (!efeitos.length) throw new ErroRegra('NADA_RESERVADO', 'Esta execução não segura nenhum envio: não há de que desistir.')
  const [incerto] = await tx`
    select f.chave from efeito_externo f where f.execucao_id = ${ex.id} and f.estado = 'reservado' and (
      not exists (select 1 from conector k, jsonb_array_elements(k.capacidades) as c where c ->> 'ferramenta' = f.ferramenta)
      or exists (select 1 from conexao_execucao e where e.escritorio_id = f.escritorio_id and e.tipo = 'envio' and e.chave = f.chave and (e.pode_ter_saido or e.situacao not in ('falhou', 'morta')))) limit 1`
  if (incerto) throw new ErroRegra('PODE_TER_SAIDO', 'O envio desta execução pode ter chegado ao órgão: não dá para desistir. Retome a execução, que confere lá antes de repetir.', 'execucao_id', { ferramenta: 'execucao.retomar', argumentos: { execucao_id: ex.id as string } })

  const erro = { codigo: 'DESISTIU', mensagem: `${ctx.ator.perfil.nome} desistiu antes de sair: ${motivo}` }
  const chaves = efeitos.map((f) => f.chave as string)
  // Se a chave veio de um envio de outro pedido (`anterior`), a origem dele fica: desistir deste não diz nada daquele.
  await tx`update efeito_externo set estado = 'falhou', resultado = ${tx.json(erro)}::jsonb || case when resultado ? 'anterior' then jsonb_build_object('anterior', resultado -> 'anterior') else '{}' end where chave = any(${chaves})`
  await tx`update conexao_execucao set situacao = 'falhou' where tipo = 'envio' and situacao = 'morta' and chave = any(${chaves})`
  if (ex.cartao_id) await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'cancelado', comentario = ${motivo} where id = ${ex.cartao_id} and status = 'pendente'`)
  await tx`update execucao set estado = 'cancelada', concluida_em = now(), erro = ${tx.json(erro)} where id = ${ex.id}`
  const evento_id = await eventos.gravar(tx, ctx, {
    // A ferramenta é a do envio: quem lê o evento é quem lê o assunto dele.
    nome: 'execucao.desistir', ferramenta: efeitos[0]!.ferramenta as string, nivel: 'executar', resultado: 'ok', texto: erro.mensagem,
    cliente_id: ex.cliente_id, setor: ex.setor, execucao_id: ex.id, resultado_ref: ex.id,
  })
  await avisarQuemAprovou(tx, ctx, { execucao_id: ex.id as string, cliente_id: ex.cliente_id as string | null, setor: ex.setor as string, cartoes: efeitos.map((f) => f.cartao_id as string | null).filter((c) => c !== null), texto: erro.mensagem })
  return { evento_id, chaves }
}

/** Um aviso por ato, a quem o aprovou, se não foi a própria pessoa que desistiu. */
async function avisarQuemAprovou(tx: Tx, ctx: ContextoExec, p: { execucao_id: string; cliente_id: string | null; setor: string; cartoes: string[]; texto: string }) {
  if (!p.cartoes.length) return
  const eu = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : ''
  for (const c of await tx`select id, decidido_por, resumo_humano from cartao_aprovacao where id = any(${p.cartoes}) and decidido_por is not null and decidido_por <> ${eu} order by id`)
    await tx`
      insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, publicada_por_tipo, quando)
      values (${ctx.escritorio_id}, ${`desistencia:${p.execucao_id}:${c.id as string}`}, 'usuario', ${[c.decidido_por as string]}, ${p.cliente_id}, ${p.setor}, 'sistema', 'alta', 'O que você aprovou não saiu',
        ${`${p.texto} O que estava aprovado: ${c.resumo_humano as string}`}, 'sistema', ${new Date().toISOString()})
      on conflict (escritorio_id, id) do nothing`
}
