import { carteiraDe, exigirPessoa } from '@heild/cofre'
import { autorizarPerfil, ErroHeild, ErroPermissao, ErroRegra, nomeDoAtor, type ContextoExec } from '@heild/processos'
import { acharCapacidade, comEscritorio, comEscritorioNoPrazo, FILAS_CONECTORES, type Dependencias } from './base.ts'
import { soProtocolo } from './chamada.ts'

const LIMITE = 100

/** O que parou e espera uma pessoa: capturas, documentos e envios (os três tipos da fila morta). */
export async function listarParados(d: Dependencias, ctx: ContextoExec, f: { conector?: string; cliente_id?: string } = {}) {
  const nome = (conector: string, capacidade: string) => {
    const def = d.conectores.get(conector)
    return { conector, conector_nome: def?.nome ?? conector, capacidade, descricao: def?.capacidades[capacidade]?.descricao ?? capacidade }
  }
  const referencia = (l: { conector_id?: string; capacidade?: string; entrada?: unknown }) => {
    const cap = d.conectores.get(l.conector_id!)?.capacidades[l.capacidade!]
    return cap?.tipo === 'envio' && l.entrada ? (cap.referencia?.(l.entrada as never) ?? null) : null
  }
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const conector = f.conector ?? null
    const cliente = f.cliente_id ?? null
    const carteira = carteiraDe(ctx)
    const daCarteira = (coluna: string) => tx`(${carteira}::text[] is null or ${tx(coluna)} is null or ${tx(coluna)} = any(${carteira}))`
    const capturas = await tx`
      select k.conexao_id, k.capacidade, k.alvo, k.cliente_id, k.ultima_falha_codigo as codigo, k.ultima_falha_texto as texto, k.proxima_em, x.conector_id
      from conexao_cursor k join conexao x on x.escritorio_id = k.escritorio_id and x.id = k.conexao_id
      where k.situacao = 'morta' and (${conector}::text is null or x.conector_id = ${conector}) and (${cliente}::text is null or k.cliente_id = ${cliente}) and ${daCarteira('k.cliente_id')} order by k.proxima_em limit ${LIMITE}`
    const itens = await tx`
      select i.id, i.capacidade, i.cliente_id, i.tipo, i.erro_codigo as codigo, i.erro_texto as texto, i.recebido_em, x.conector_id
      from conexao_item i join conexao x on x.escritorio_id = i.escritorio_id and x.id = i.conexao_id
      where i.situacao = 'morta' and (${conector}::text is null or x.conector_id = ${conector}) and (${cliente}::text is null or i.cliente_id = ${cliente}) and ${daCarteira('i.cliente_id')} order by i.ordem desc limit ${LIMITE}`
    const pedidos = await tx`
      select id, conector_id, capacidade, cliente_id, situacao, pode_ter_saido, erro_codigo as codigo, erro_texto as texto, codigo_externo, entrada, criado_em from conexao_execucao
      where (situacao in ('morta', 'em_duvida') or (situacao in ('na_fila', 'em_andamento') and pode_ter_saido and (resolucao ->> 'so_perguntar')::boolean)) and (${conector}::text is null or conector_id = ${conector}) and (${cliente}::text is null or cliente_id = ${cliente}) and ${daCarteira('cliente_id')} order by criado_em desc limit ${LIMITE}`
    return [
      ...capturas.map((l) => ({ tipo: 'captura' as const, id: `captura:${l.conexao_id}:${l.capacidade}:${l.alvo}`, ...nome(l.conector_id, l.capacidade), cliente_id: l.cliente_id as string | null, codigo: l.codigo as string, texto: l.texto as string, desde: null as Date | null, proxima_sondagem: l.proxima_em as Date })),
      ...itens.map((l) => ({ tipo: 'documento' as const, id: `documento:${l.id}`, ...nome(l.conector_id, l.capacidade), cliente_id: l.cliente_id as string | null, codigo: l.codigo as string, texto: l.texto as string, desde: l.recebido_em as Date | null })),
      ...pedidos.map((l) => ({ tipo: 'envio' as const, id: `envio:${l.id}`, ...nome(l.conector_id, l.capacidade), cliente_id: l.cliente_id as string | null, codigo: l.situacao === 'em_duvida' || l.pode_ter_saido ? 'EM_DUVIDA' : (l.codigo as string), texto: l.texto as string, codigo_externo: l.codigo_externo as string | null, referencia: referencia(l), desde: l.criado_em as Date | null })),
    ]
  })
}

/** Quem chega pela tela de conectores ainda precisa do setor dono do que vai reprocessar. */
function exigirSetor(d: Dependencias, ctx: ContextoExec, conector: string, cliente_id: string | null) {
  const setor = d.conectores.get(conector)?.setor
  if (!setor || ctx.ator.tipo !== 'pessoa') return
  const r = autorizarPerfil(ctx.ator.perfil, { nome: 'rotina.reprocessar', modulo: 'plataforma', nivel: 'executar', setor }, { setor_id: setor, cliente_id }, 'executar')
  if (!r.permitido) throw new ErroPermissao('rotina.reprocessar', r.motivo)
}

/**
 * "Tentar de novo": põe o item parado na fila, com as tentativas zeradas. O envio em dúvida só volta
 * com `confirmo_que_nao_saiu`, porque repetir pode duplicar o efeito lá fora. Quando há como perguntar
 * ao fornecedor, a pergunta vem antes de repetir mesmo que a pessoa já tenha confirmado: ela pode ter
 * olhado a nota errada. Quem conferiu no portal que o envio entrou informa o protocolo em `saiu`: ele não
 * sai de novo, e conclui quando o órgão mostrar. Mandar repetir por cima de uma recusa pede o código dela
 * (`recusa_vista`), para a decisão ser sobre a recusa que está lá, e não sobre uma lista velha.
 *
 * A tela de conectores não basta: mexer no que é de um setor pede o setor.
 */
export async function reprocessar(d: Dependencias, ctx: ContextoExec, e: { id: string; confirmo_que_nao_saiu?: boolean; saiu?: { protocolo: string }; recusa_vista?: string; motivo?: string }) {
  exigirPessoa(ctx, 'rotina.reprocessar')
  const [tipo, ...resto] = e.id.split(':')
  if (e.saiu && (tipo !== 'envio' || e.confirmo_que_nao_saiu)) throw new ErroHeild('ENTRADA_INVALIDA', 'Ou o envio saiu, com o protocolo, ou não saiu. E isto só vale para envio.', 'saiu')
  const naoAchou = () => new ErroHeild('NAO_ENCONTRADO', 'Isto não está parado. Atualize a lista.', 'id')
  return comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
    const agora = d.agora()
    let conexao_id: string
    let texto: string
    let cliente_id: string | null
    const visto: Record<string, unknown> = {}
    if (tipo === 'captura' && resto.length === 3) {
      const [l] = await tx`
        update conexao_cursor set situacao = 'ativo', motivo = null, tentativas = 0, proxima_em = greatest(${agora}, nao_antes_de)
        where conexao_id = ${resto[0]!} and capacidade = ${resto[1]!} and alvo = ${resto[2]!} and situacao = 'morta' returning *`
      if (!l) throw naoAchou()
      const alvo = { escritorio_id: ctx.escritorio_id, conexao_id: l.conexao_id, capacidade: l.capacidade, alvo: l.alvo }
      await d.enfileirar(tx, FILAS_CONECTORES.capturar, alvo, { singleton: Object.values(alvo).join(':') })
      conexao_id = l.conexao_id
      cliente_id = l.cliente_id
      texto = 'uma captura'
    } else if (tipo === 'documento' && resto.length === 1) {
      const [l] = await tx`update conexao_item set situacao = 'recebido', tentativas = 0, proxima_em = ${agora} where id = ${resto[0]!} and situacao = 'morta' returning conexao_id, capacidade, alvo, cliente_id`
      if (!l) throw naoAchou()
      const alvo = { escritorio_id: ctx.escritorio_id, conexao_id: l.conexao_id, capacidade: l.capacidade, alvo: l.alvo }
      await d.enfileirar(tx, FILAS_CONECTORES.processar, alvo, { singleton: Object.values(alvo).join(':') })
      conexao_id = l.conexao_id
      cliente_id = l.cliente_id
      texto = 'a leitura de um documento'
    } else if (tipo === 'envio' && resto.length === 1) {
      // A pergunta que a Heild pôs na fila sozinha não tira de ninguém o direito de responder: a resposta vale por ela.
      const [l] = await tx`select * from conexao_execucao where id = ${resto[0]!} and (situacao in ('morta', 'em_duvida') or (situacao in ('na_fila', 'em_andamento') and (resolucao ->> 'so_perguntar')::boolean)) for update`
      if (!l) throw naoAchou()
      if (l.situacao === 'em_andamento') throw new ErroRegra('PERGUNTANDO', 'A Heild está perguntando ao órgão agora. Tente de novo em um minuto.', 'id')
      const { cap } = acharCapacidade(d, l.conector_id, l.capacidade)
      if (e.saiu && !((l.situacao === 'em_duvida' || l.pode_ter_saido) && cap.tipo === 'envio' && cap.conferidoPorPessoa)) throw new ErroRegra('NAO_SE_APLICA', 'Só o envio em dúvida, de um serviço que tem protocolo, pode ser dado como feito.', 'saiu')
      const semComoConferir = !e.saiu && l.pode_ter_saido && !(cap.tipo === 'envio' && cap.consultar)
      if (semComoConferir && !e.confirmo_que_nao_saiu) throw new ErroRegra('EM_DUVIDA', 'Este envio pode já ter saído. Confira no fornecedor e confirme que não saiu antes de repetir.', 'confirmo_que_nao_saiu')
      if (e.saiu && cap.tipo === 'envio' && cap.recusarProtocolo) {
        const motivo = await cap.recusarProtocolo(tx, { entrada: l.entrada as never, protocolo: e.saiu.protocolo, cliente_id: l.cliente_id as string | null })
        if (motivo) throw new ErroRegra('PROTOCOLO_NAO_CONFERE', motivo, 'saiu')
      }
      const recusa = l.erro_codigo === 'RECUSADO' ? (l.codigo_externo as string | null) : null
      if (recusa && cap.tipo === 'envio' && cap.consultar && e.confirmo_que_nao_saiu && e.recusa_vista !== recusa) throw new ErroRegra('RECUSA_NAO_VISTA', `${l.erro_texto as string} Para mandar repetir assim mesmo, confirme que viu esta recusa (código ${recusa}).`, 'recusa_vista')
      Object.assign(visto, { situacao: l.situacao, codigo: l.erro_codigo, codigo_externo: l.codigo_externo, recusa: l.erro_texto })
      const quem = { por: nomeDoAtor(ctx.ator), por_id: ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : null, em: agora.toISOString() }
      const resolucao = e.saiu ? { saiu: true, protocolo: e.saiu.protocolo, ...quem } : e.confirmo_que_nao_saiu ? { saiu: false, recusa_vista: recusa ? (e.recusa_vista ?? null) : null, ...quem } : l.resolucao?.saiu ? { ...soProtocolo(l.resolucao), por_id: quem.por_id } : quem
      // Quem só manda perguntar de novo não apaga o protocolo que alguém informou: sem ele, o envio sairia outra vez.
      if (l.resolucao?.saiu) Object.assign(visto, { protocolo_informado_antes: l.resolucao.protocolo })
      // `pode_ter_saido` fica como está: quem tira a dúvida é o worker, depois de perguntar.
      await tx`update conexao_execucao set situacao = 'na_fila', tentativas = 0, proxima_em = ${agora}, terminado_em = null, motivo = ${e.motivo ?? null}, resolucao = ${tx.json(resolucao as never)} where id = ${l.id}`
      await d.enfileirar(tx, FILAS_CONECTORES.pedido, { escritorio_id: ctx.escritorio_id, execucao_id: l.id }, { singleton: l.id })
      conexao_id = l.conexao_id
      cliente_id = l.cliente_id
      texto = e.saiu ? `que um envio em dúvida entrou, com o protocolo ${e.saiu.protocolo}` : e.confirmo_que_nao_saiu ? 'um envio, depois de afirmar que o anterior não saiu' : 'um envio'
    } else throw naoAchou()
    // Fora da carteira é como se não existisse: a transação desfaz.
    const carteira = carteiraDe(ctx)
    if (carteira && cliente_id && !carteira.includes(cliente_id)) throw naoAchou()
    exigirSetor(d, ctx, (await tx`select conector_id from conexao where id = ${conexao_id}`)[0]!.conector_id as string, cliente_id)
    await d.eventos.gravar(tx, ctx, { nome: 'rotina.reprocessar', ferramenta: 'rotina.reprocessar', nivel: 'executar', resultado: 'ok', texto: `${nomeDoAtor(ctx.ator)} ${e.saiu ? 'informou' : 'mandou tentar de novo'} ${texto}`, cliente_id, resultado_ref: conexao_id, argumentos_resumo: { id: e.id, motivo: e.motivo ?? null, ...(e.saiu ? { protocolo: e.saiu.protocolo } : {}), ...(e.confirmo_que_nao_saiu ? { confirmou_que_nao_saiu: true } : {}), ...visto } })
    return { id: e.id, situacao: 'na_fila' as const }
  })
}
