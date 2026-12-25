import { campoNaoEditavel, canonizar, codigoDaNegacao, ErroAlcada, ErroAprovacao, ErroPermissao, ferramentaDoCatalogo, ferramentaTipada, idDoAtor, mesmoValor, motivoParaNaoDecidir, nomeDoAtor, podeAprovar, type Alcada, type Alvo, type ComandoValidado, type Registro } from '@heild/dominio'
import { passouDoTeto, selarCartao } from '@heild/processos'
import { config } from '../config.ts'
import { carregarPerfis, contextoDoIntegrante, type Sessao } from '../auth/sessao.ts'
import { invalidarEscritorio, TABELAS_DO_PERFIL } from '../auth/cache-perfil.ts'
import { desfeitaPeloBanco, gravarNoEscritorio, paraJson, type Sql, type Tx } from '../banco/pg.ts'
import { alvoDaAcao } from './alvo.ts'
import { BancoServidor } from './banco-servidor.ts'
import { assinaturaConfere } from './assinatura.ts'
import { naDecisaoDoCartao } from './cartao.ts'
import { agora } from './relogio.ts'
import { erroDeEntrada, ErroApi } from './erro.ts'
import { conferir, propostaDe, propostaDeFora, sessaoDaProposta } from './proposta.ts'
import { aplicar, comoAContaVe, editaveisDoPedido, eventosQueLe, pedidoDoSistema, pedirAprovacao, type CartaoDeFora, restringirCusto, resumirRetorno, rodar, traduzir, type Aplicado, type Pedido, type Resultado } from './executor.ts'

/**
 * `aprovacao.decidir` para os cartões do executor (encaixe 4 da B1; decisão do Enzo de 15/11/2026).
 *
 * O cartão nasce quando um integrante pede algo que exige aprovação: ele guarda o comando exato,
 * a assinatura do servidor, a entrada da ferramenta tipada e as versões das linhas que o pedido leu. Decidir:
 *
 *  - só uma pessoa, e só quem está em `pode_aprovar`; no cartão por alçada, papel, setor e exceções
 *    são conferidos de novo, lidos do banco na hora;
 *  - recusar grava a decisão e o evento, sem executar nada;
 *  - quem decide precisa poder fazer, agora, o que o cartão pede;
 *  - aprovar confere a assinatura (recusar não: o cartão que não confere também sai da fila) e executa EXATAMENTE o comando guardado, com o integrante como ator
 *    (nunca passa do que o dono pode, R4), uma vez só: a linha do cartão fica travada na
 *    transação, e o segundo clique recebe a mesma resposta guardada, sem executar de novo;
 *  - `argumentos_editados` (adendo das Fundações 6.4): a pessoa altera campos da entrada antes de
 *    aprovar, só os que a ferramenta do catálogo declara em `editaveis` e nunca o alvo do cartão; a entrada
 *    nova passa pelo esquema da ferramenta, o cartão guarda o que mudou, fica
 *    `editado_e_aprovado`, e o evento da decisão registra a diferença;
 *  - se alguma linha lida mudou desde o cartão, não executa: cancela este cartão, pede de novo como
 *    o integrante (o que gera um cartão novo, com o estado de agora) e responde 409 com o novo.
 *
 * Os eventos do que foi executado e o da decisão levam `aprovacao_id` (AGENTICO 11, correlação).
 */

export interface DecisaoExecutor {
  cartao_id: string
  decisao: 'aprovado' | 'recusado' | 'editado_e_aprovado'
  comentario?: string
  argumentos_editados?: Record<string, unknown>
}

interface ArgumentosDoCartao {
  rotulo: string
  comando: ComandoValidado
  confiavel?: boolean
  entrada?: Record<string, unknown>
  texto?: string
  versoes?: Record<string, Record<string, number>>
  alvo?: Alvo
  /** Quem pode aprovar (cartão entre pessoas): conferido de novo na decisão. */
  alcada?: Alcada
  /** Cartão por alçada (E7-B): quem aprova é quem responde pelo ato; o comando roda com o perfil dele. */
  executa_como?: 'decisor'
}

/** O cartão é do executor (e não de execução da B2 nem de memória do setor)? */
export function cartaoDoExecutor(c: { execucao_id?: unknown; tipo?: unknown; argumentos_hash?: unknown; argumentos?: unknown }): boolean {
  const a = c.argumentos as Partial<ArgumentosDoCartao> | null
  return !c.execucao_id && c.tipo !== 'memoria' && typeof c.argumentos_hash === 'string' && !!a?.comando && typeof a.rotulo === 'string'
}

export async function decidirCartaoDoExecutor(sql: Sql, s: Sessao, d: DecisaoExecutor, chave: string | null): Promise<Resultado> {
  const esc = s.claims.escritorio_id
  try {
    if (!chave) throw new ErroApi('FALTA_CHAVE_IDEMPOTENCIA', { campo: 'Idempotency-Key' })
    const r = await gravarNoEscritorio(sql, { sub: s.claims.sub, escritorio_id: esc }, (tx) => decidir(tx, s, d))
    const linhas = (r.corpo as { linhas?: Record<string, unknown> } | null)?.linhas
    if (linhas && Object.keys(linhas).some((t) => TABELAS_DO_PERFIL.has(t))) invalidarEscritorio(esc)
    return r
  } catch (e) {
    const erro = traduzir(e)
    if (erro.status === 500) console.error('[heild] erro interno ao decidir cartão:', e)
    return { status: erro.status, corpo: erro.corpo() }
  }
}

async function decidir(tx: Tx, s: Sessao, d: DecisaoExecutor): Promise<Resultado> {
  const ator = s.ctx.ator
  if (ator.tipo !== 'pessoa') throw new ErroApi('SO_PESSOA_DECIDE')
  const eu = ator.perfil.usuario_id
  const [bruto] = await tx`select * from cartao_aprovacao where id = ${d.cartao_id} for update`
  if (!bruto) throw new ErroApi('NAO_ENCONTRADO', { campo: 'cartao_id', mensagem: `Não encontrei o cartão ${d.cartao_id}.` })
  const c = paraJson(bruto) as unknown as Registro & Record<string, unknown>
  const editados = d.argumentos_editados && Object.keys(d.argumentos_editados).length ? d.argumentos_editados : null
  const aprovar = d.decisao !== 'recusado'

  if (c.status !== 'pendente') {
    // Duplo clique (ou a mesma decisão repetida depois de uma queda de rede): a mesma resposta, sem executar de novo.
    const mesmaDecisao = aprovar ? c.status === 'aprovado' || c.status === 'editado_e_aprovado' : c.status === 'recusado'
    if (c.decidido_por === eu && mesmaDecisao && c.resposta) return { status: 200, corpo: c.resposta, repetida: true }
    throw new ErroApi('JA_DECIDIDO', { mensagem: `Este cartão já está ${String(c.status).replaceAll('_', ' ')}.` })
  }
  if (!(c.pode_aprovar as string[]).includes(eu)) throw new ErroApi('NEGADO', { mensagem: 'Este cartão não é para você decidir: só quem está em "pode aprovar".' })
  // Está na lista, mas foi quem pediu: entre pessoas, outra decide.
  const motivo = motivoParaNaoDecidir(s.ctx, c)
  if (motivo) throw new ErroApi('NEGADO', { mensagem: motivo })
  if (c.expira_em && new Date(String(c.expira_em)) < agora()) {
    await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'expirado' where id = ${c.id}`)
    return erroComCommit(new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'Este cartão expirou: o integrante precisa pedir de novo.' }))
  }

  const a = c.argumentos as unknown as ArgumentosDoCartao
  // Quem pediu, quem decide e o comando só valem com a assinatura do servidor: nada gravado no cartão é aceito sem ela.
  const confere = assinaturaConfere(s.claims.escritorio_id, c)
  if (!confere) {
    console.error(JSON.stringify({ nivel: 'seguranca', codigo: 'CARTAO_SEM_ASSINATURA', escritorio_id: s.claims.escritorio_id, cartao_id: c.id, quem: eu, decisao: d.decisao }))
    if (aprovar) throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'O cartão não confere com a assinatura do servidor: não executo. Recuse e peça de novo.' })
    // Quem está em "pode aprovar" tira da fila o que não vale, e nada do que o cartão guarda é lido.
    return responder(tx, s, c, { status: 'recusado', aplicados: [await gravarDecisao(tx, s, c, 'recusado', d, null)] })
  }

  // O papel, o setor ou a exceção de quem decide pode ter mudado desde o cartão: aí é de outra pessoa da lista.
  // Se ninguém dela tem mais a alçada, quem está nela ainda recusa: senão o cartão ficava parado até vencer.
  if (a.alcada && !(await temAlcada(tx, [eu], c, a)) && (aprovar || (await temAlcada(tx, c.pode_aprovar as string[], c, a))))
    throw new ErroApi('NEGADO', { ferramenta: String(c.ferramenta), mensagem: 'A sua alçada não alcança este cartão: o seu papel, setor ou acesso mudou desde o pedido, ou a aprovação é de outra pessoa.' })

  // Quem pediu: o integrante, com o dono de agora (as permissões são conferidas de novo ao executar).
  const dono = c.usuario_dono_id ? await pessoaAtiva(tx, String(c.usuario_dono_id)) : null
  // Proposta do MCP aberto: quem decide é só a pessoa que autorizou o assistente, e a ação roda como ela.
  const deFora = await propostaDeFora(tx, c)
  if (aprovar && !deFora && (c.extras as { mcp_aberto?: unknown } | null)?.mcp_aberto) throw new ErroApi('NEGADO', { mensagem: 'Este cartão diz ser de um assistente, mas não confere com a conexão: não executo.' })
  if (deFora && deFora.usuario_id !== eu) throw new ErroApi('NEGADO', { mensagem: 'Esta proposta só pode ser decidida por quem ligou o assistente.' })
  // Revogar costuma ser reação a uma suspeita: o que a conexão deixou não se aprova por engano.
  if (deFora && !deFora.viva && aprovar) throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'A conexão do assistente que fez esta proposta foi revogada ou venceu: só dá para recusar. Peça de novo ao assistente depois de reconectar.' })
  const ctxIntegrante = c.pedido_por_tipo === 'integrante' && c.pedido_por_id && dono ? await contextoDoIntegrante(tx, String(c.pedido_por_id), dono) : null
  const porAlcada = a.executa_como === 'decisor'
  // Cartão entre pessoas sempre nasce com a alçada: sem ela, não foi o executor que criou.
  const pessoaQuePediu = a.alcada && c.pedido_por_tipo === 'usuario' && c.pedido_por_id ? await pessoaAtiva(tx, String(c.pedido_por_id)) : null
  /** A pessoa ou o integrante do pedido original: é quem age, e quem pede de novo se o registro mudou. */
  const quemPediu: Sessao | null = deFora
    ? dono && { claims: { ...s.claims, sid: deFora.sid }, perfil: dono, ctx: sessaoDaProposta(dono) }
    : pessoaQuePediu
      ? { claims: s.claims, perfil: pessoaQuePediu, ctx: { ...s.ctx, ator: { tipo: 'pessoa', perfil: pessoaQuePediu } } }
      : ctxIntegrante && dono
        ? { claims: s.claims, perfil: dono, ctx: ctxIntegrante }
        : null
  // Recusar não executa nada: não exige quem execute.
  if (aprovar && !porAlcada && !quemPediu) throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'Quem pediu (ou o dono do integrante que pediu) não está mais ativo: o cartão não executa.' })
  const pedidoDoIntegrante = (comando: ComandoValidado, aprovadas: string[]): Pedido => ({
    sessao: porAlcada && aprovadas.length ? s : (quemPediu ?? s),
    comando,
    chave: null,
    validarApenas: false,
    rotulo: a.rotulo,
    confiavel: a.confiavel ?? false,
    entradaOriginal: a.entrada ?? comando,
    texto: a.texto,
    aprovadas,
    aprovacaoId: aprovadas.length ? String(c.id) : undefined,
  })

  // O estado mudou desde o cartão? Então o que a pessoa aprovaria não é mais o que o integrante viu.
  // O do sistema não vale pelas versões que guarda: tudo o que ele faz se refaz logo abaixo.
  const mudou = aprovar && c.pedido_por_tipo !== 'sistema' ? await linhasQueMudaram(tx, a.versoes ?? {}) : []
  if (mudou.length) {
    await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'cancelado', comentario = ${`Cancelado ao aprovar: ${mudou.join(', ')} mudou desde o pedido.`} where id = ${c.id}`)
    const novo = await pedirDeNovo(tx, pedidoDoIntegrante(a.comando, []), deFora ? { ferramenta: String(c.ferramenta), cartao: deFora } : undefined)
    if (novo.status !== 202) return novo
    const cartaoNovo = (novo.corpo as { cartao_id: string }).cartao_id
    return erroComCommit(
      new ErroApi('VERSAO_DESATUALIZADA', {
        campo: 'cartao_id',
        mensagem: `O registro mudou desde o pedido (${mudou.join(', ')}). Este cartão foi cancelado e o integrante pediu de novo com o estado de agora: decida o cartão novo.`,
        acao_sugerida: { ferramenta: 'aprovacao.decidir', entrada: { cartao_id: cartaoNovo, decisao: 'aprovado' } },
        detalhes: { cartao_novo: cartaoNovo, linhas_que_mudaram: mudou },
      }),
    )
  }

  if (aprovar && c.pedido_por_tipo === 'sistema') {
    const novo = await conferirCartaoDoSistema(tx, s, c, a)
    if (novo) return novo
  }

  // Edição antes de aprovar: só o que a ferramenta (tipada ou do catálogo) declara em `editaveis`, conferido antes de tudo.
  // Pedido de ferramenta tipada: a entrada nova passa pelo esquema dela. Pedido de operação: só os campos que
  // já existem no objeto principal do comando (o que o cartão mostra), e a operação limpa e valida os
  // argumentos ao rodar, como em qualquer pedido.
  let comando = a.comando
  let diferenca: Record<string, { de: unknown; para: unknown }> | null = null
  if (editados) {
    const f = a.entrada ? ferramentaTipada(a.rotulo) : undefined
    const original = f ? a.entrada! : a.comando.tipo === 'operacao' && objetoSimples(a.comando.argumentos[0]) ? (a.comando.argumentos[0] as Record<string, unknown>) : null
    if (!original || (f && f.tipo === 'leitura')) throw new ErroApi('ENTRADA_INVALIDA', { campo: 'argumentos_editados', mensagem: 'Este cartão não aceita edição: o pedido não tem campos editáveis.' })
    const editaveis = editaveisDoPedido(a.rotulo, a.entrada, String(c.ferramenta))
    const fora = campoNaoEditavel(original, { ...original, ...editados }, editaveis)
    if (fora !== null) throw new ErroApi('CAMPO_NAO_EDITAVEL', { campo: `argumentos_editados.${fora}`, mensagem: `Quem aprova não muda ${fora} neste cartão: recuse e peça de novo.`, detalhes: { editaveis } })
    const desconhecido = !f && Object.keys(editados).find((k) => !(k in original))
    if (desconhecido) throw new ErroApi('ENTRADA_INVALIDA', { campo: `argumentos_editados.${desconhecido}`, mensagem: `O pedido não tem o campo ${desconhecido}: só se editam os campos que o integrante mandou.` })
    diferenca = {}
    for (const [k, v] of Object.entries(editados)) if (!mesmoValor(original[k], v)) diferenca[k] = { de: original[k] ?? null, para: v }
    if (!Object.keys(diferenca).length) diferenca = null
    if (f) {
      const nova = f.entrada.safeParse({ ...original, ...editados })
      if (!nova.success) throw erroDeEntrada(nova.error.issues, 'argumentos_editados')
      const ch = f.chamada(nova.data as never, { texto: a.texto })
      // A edição corrige os campos do mesmo ato: o rótulo do cartão não escolhe outra operação.
      if (a.comando.tipo !== 'operacao' || ch.operacao !== a.comando.operacao) throw new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'O cartão diz uma ferramenta e guarda outra: não executo. Recuse e peça de novo.' })
      comando = { tipo: 'operacao', operacao: ch.operacao, argumentos: ch.argumentos, ids: a.comando.tipo === 'operacao' ? a.comando.ids : [] }
    } else if (a.comando.tipo === 'operacao') {
      comando = { ...a.comando, argumentos: [{ ...original, ...editados }, ...a.comando.argumentos.slice(1)] }
    }
  }
  // Nem por um campo declarado a edição leva o ato para outro setor ou cliente: quem vê e quem decide saiu do alvo do cartão.
  if (diferenca) {
    // É só conferência: o que a operação prepara no banco fica para a execução.
    const bs = new BancoServidor(s.claims.escritorio_id)
    const e = await (deFora ? conferir : rodar)(tx, bs, { ...pedidoDoIntegrante(comando, []), validarApenas: true }).then(() => null, (x: unknown) => x)
    if (e && !(e instanceof ErroAprovacao)) throw e
    const alvo = alvoDaAcao(bs, String(c.ferramenta), e as ErroAprovacao | null)
    if (canonizar(soAlvo(alvo)) !== canonizar(soAlvo(a.alvo))) throw new ErroApi('CAMPO_NAO_EDITAVEL', { campo: 'argumentos_editados', mensagem: 'A correção levaria o pedido para outro setor ou cliente: recuse e peça de novo.' })
  }
  const statusFinal = !aprovar ? 'recusado' : diferenca ? 'editado_e_aprovado' : 'aprovado'

  // 1. Aprovar: executa o comando guardado como o integrante, com a ferramenta do cartão liberada.
  // Proposta de fora: a decisão vale como a própria pessoa pedir, e nada vai liberado. Se a regra
  // pede a aprovação de outra pessoa, ela continua pedindo.
  let executado: { aplicado: Aplicado; retorno: unknown } | null = null
  let outraAprovacao: { aplicado: Aplicado; cartao: Record<string, unknown> } | null = null
  if (aprovar) {
    const p = deFora ? { ...pedidoDoIntegrante(comando, []), aprovacaoId: String(c.id) } : pedidoDoIntegrante(comando, [String(c.ferramenta)])
    // Quando o comando já roda como quem decide, a própria execução confere.
    if (!deFora && !porAlcada) await exigirPoderDeQuemDecide(tx, s, p)
    const bs = new BancoServidor(s.claims.escritorio_id)
    try {
      const retorno = await rodar(tx, bs, p)
      executado = { aplicado: await aplicar(tx, bs, p), retorno }
    } catch (e) {
      // O comando roda como quem pediu: a recusa do repositório fala dessa conta, não da de quem lê.
      if (e instanceof ErroPermissao && !porAlcada) throw new ErroApi(codigoDaNegacao(e.message), { ferramenta: e.ferramenta, mensagem: 'Quem pediu não tem mais acesso a isto: o cartão não executa. Recuse e peça de novo.' })
      if (!(e instanceof ErroAprovacao)) throw e
      // Outra ferramenta do mesmo comando pede aprovação própria: não é o que este cartão liberou.
      if (!deFora) throw new ErroApi('EXIGE_APROVACAO', { mensagem: `O comando também usa ${e.ferramenta}, que pede outra aprovação.` })
      // O mesmo cartão que nasceria se a pessoa tivesse pedido pela tela.
      const { linhas, eventos, cartao_id, resumo_humano, expira_em } = (await pedirAprovacao(tx, p, e, bs)).corpo as { linhas: Aplicado['linhas']; eventos: string[]; cartao_id: string; resumo_humano: string; expira_em: string }
      outraAprovacao = { aplicado: { linhas, removidas: {}, eventos, versao: null }, cartao: { cartao_id, resumo_humano, expira_em, ferramenta: e.ferramenta } }
    }
  }

  // 2. A decisão, como a pessoa.
  const decisao = await gravarDecisao(tx, s, c, statusFinal, d, diferenca)

  return responder(tx, s, c, { status: statusFinal, aplicados: [executado?.aplicado, outraAprovacao?.aplicado, decisao], retorno: executado?.retorno, outra: outraAprovacao?.cartao, diferenca, editados })
}

const DO_CARTAO_DO_SISTEMA = new Set(['rotulo', 'comando', 'alvo', 'confiavel', 'entrada', 'versoes', 'alcada', 'executa_como', 'congelado'])
/**
 * O cartão do sistema mostra o que vai sair? Tudo o que ele guarda se refaz a partir da operação assinada: a operação para de novo
 * na alçada, sem gravar nada, e o comando, a entrada que a tela mostra e se edita, o setor e o cliente têm de ser os mesmos; o resumo
 * tem de trazer inteiro o texto da entrada. Se o que o sistema calcula mudou desde o pedido (valor, data, boleto, destinatário), este
 * cartão é cancelado e nasce outro, com o conteúdo de agora: ninguém aprova o que não leu, e o dia que virou não é alarme.
 */
async function conferirCartaoDoSistema(tx: Tx, s: Sessao, c: Registro & Record<string, unknown>, a: ArgumentosDoCartao): Promise<Resultado | null> {
  const outro = (oque: string) => {
    console.error(JSON.stringify({ nivel: 'seguranca', codigo: 'CARTAO_COM_OUTRO_RESUMO', oque, escritorio_id: s.claims.escritorio_id, cartao_id: c.id }))
    return new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'O resumo deste cartão não é o do que ele faria agora: não executo. Recuse, e siga pela própria cobrança.' })
  }
  if (a.comando.tipo !== 'operacao') throw outro('comando')
  const p = pedidoDoSistema(s.claims.escritorio_id, a.comando.operacao, a.comando.argumentos[0], 'Financeiro')
  if (canonizar(a.comando) !== canonizar(p.comando) || a.rotulo !== p.rotulo) throw outro('comando')
  if (canonizar(a.entrada) !== canonizar(a.comando.argumentos[0])) throw outro('entrada')
  // Nem o que ninguém confere: um cliente escrito ao lado do alvo apareceria na tela no lugar do da cobrança.
  if (Object.keys(a).some((k) => !DO_CARTAO_DO_SISTEMA.has(k))) throw outro('argumentos')
  // Fora da assinatura, o cartão do sistema só guarda o que se pode editar: nada mais chega à tela por ali.
  if (Object.keys((c.extras as object | null) ?? {}).some((k) => k !== 'edicao')) throw outro('extras')
  const bs = new BancoServidor(s.claims.escritorio_id)
  let naoSai: string | undefined
  const e = await rodar(tx, bs, p).then((r) => ((naoSai = (r as { nao_sai?: string } | null)?.nao_sai), null), (x: unknown) => x)
  // O que ele faria não se faz mais, nem aprovado: a operação já derrubou o cartão e deu ao pedido o caminho de quem escreve.
  if (!e && naoSai) {
    await aplicar(tx, bs, p)
    return erroComCommit(new ErroApi('REGRA_DE_NEGOCIO', { mensagem: `Este cartão foi cancelado: ${naoSai}.` }))
  }
  // Recusada pela regra (paga, em pausa): a decisão diz o porquê, como sempre.
  if (e && !(e instanceof ErroAprovacao)) throw e
  if (!(e instanceof ErroAlcada) || e.ferramenta !== c.ferramenta) throw outro('operacao')
  if (canonizar(soAlvo(alvoDaAcao(bs, e.ferramenta, e))) !== canonizar(soAlvo(a.alvo))) throw outro('alvo')
  const congelado = (x: object) => canonizar((x as { congelado?: unknown }).congelado ?? null)
  if (e.resumo === c.resumo_humano && congelado(e) === congelado(a)) return null
  if (Object.values(a.entrada ?? {}).some((x) => typeof x === 'string' && /\s/.test(x) && !String(c.resumo_humano).includes(x))) throw outro('resumo')
  await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'cancelado', comentario = 'Cancelado ao aprovar: o que ia sair mudou desde o pedido.' where id = ${c.id}`)
  // A entrada muda só quando a operação diz (o nome de quem recebe, se a conversa agora é outra).
  const entrada = (e as { entrada?: unknown }).entrada
  const r = await pedirAprovacao(tx, entrada ? pedidoDoSistema(s.claims.escritorio_id, a.comando.operacao, entrada, 'Financeiro') : p, e)
  const novo = (r.corpo as { cartao_id: string }).cartao_id
  // O passo da régua que esperava este cartão espera o novo.
  await tx`update passo_regua set cartao_id = ${novo} where cartao_id = ${c.id} and situacao = 'cartao'`
  return erroComCommit(
    new ErroApi('VERSAO_DESATUALIZADA', {
      campo: 'cartao_id',
      mensagem: 'O que ia sair mudou desde o pedido (valor, data, boleto ou destinatário). Este cartão foi cancelado, e nasceu outro com o conteúdo de agora: leia e decida o novo.',
      acao_sugerida: { ferramenta: 'aprovacao.decidir', entrada: { cartao_id: novo, decisao: 'aprovado' } },
      detalhes: { cartao_novo: novo },
    }),
  )
}

/** A resposta da decisão: quem decide vê o mesmo que veria na tela, e é o que fica guardado para o segundo clique. */
async function responder(
  tx: Tx,
  s: Sessao,
  c: Registro,
  r: { status: string; aplicados: (Aplicado | undefined)[]; retorno?: unknown; outra?: Record<string, unknown>; diferenca?: Record<string, unknown> | null; editados?: Record<string, unknown> | null },
): Promise<Resultado> {
  const tudo = juntar(...r.aplicados)
  await restringirCusto(tx, s, tudo.linhas)
  const juntas = { ...tudo, linhas: comoAContaVe({ sessao: s }, tudo.linhas), ...eventosQueLe({ sessao: s }, tudo) }
  const corpo = {
    resultado: 'ok' as const,
    dados: { cartao_id: c.id, status: r.status, executado: resumirRetorno(r.retorno), ...(r.outra ? { aguardando_aprovacao: r.outra.cartao_id } : {}), ...(r.diferenca ? { diferenca: r.diferenca } : {}) },
    ...juntas,
    cartoes: r.outra ? [r.outra] : [],
  }
  await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set argumentos_editados = ${r.diferenca ? tx.json(r.editados as never) : null}, resposta = ${tx.json(corpo as never)} where id = ${c.id}`)
  // A última escrita da decisão: o selo cobre a edição que acabou de entrar.
  await selarCartao(tx, String(c.id), config.chaveDoCartao)
  return { status: 200, corpo }
}

/** A decisão, como a pessoa: a mesma operação de sempre (autor, data, evento na cadeia). */
async function gravarDecisao(tx: Tx, s: Sessao, c: Registro & Record<string, unknown>, statusFinal: string, d: DecisaoExecutor, diferenca: Record<string, unknown> | null): Promise<Aplicado> {
  const pDecisao = pedidoDaDecisao(s, c, { operacao: 'cartoes.decidir', argumentos: [c.id, statusFinal, d.comentario ? { comentario: d.comentario } : {}] }, d)
  const bsDecisao = new BancoServidor(s.claims.escritorio_id)
  await rodar(tx, bsDecisao, pDecisao)
  marcarEvento(bsDecisao, {
    resultado: statusFinal === 'recusado' ? 'recusado' : 'aprovado',
    ...(diferenca ? { texto: `${nomeDoAtor(s.ctx.ator)} aprovou com alterações (${Object.keys(diferenca).join(', ')}): ${String(c.resumo_humano)}`, argumentos_resumo: { diferenca } } : {}),
  })
  return aplicar(tx, bsDecisao, pDecisao)
}

/**
 * Recusa de quem revogou a conexão, ou do sistema, que não estão em `pode_aprovar`: quem chama já
 * conferiu que pode revogar. Só recusa, nunca aprova, e o autor de verdade fica no cartão e no evento.
 */
async function gravarRecusa(tx: Tx, s: Sessao, c: Registro & Record<string, unknown>, comentario: string): Promise<Aplicado> {
  const autor = s.ctx.ator
  const [quem, nome] = [idDoAtor(autor), nomeDoAtor(autor)]
  const campos = { status: 'recusado', decidido_por: quem ?? 'sistema', decidido_em: new Date().toISOString(), comentario, extras: { ...(c.extras as object), decidido_por_nome: nome } }
  const p = pedidoDaDecisao(s, c, { operacao: 'cartoes.atualizar', argumentos: [c.id, campos, { texto: `${nome} recusou ${String(c.resumo_humano)}` }] }, { cartao_id: c.id, decisao: 'recusado', comentario })
  const bs = new BancoServidor(s.claims.escritorio_id)
  await rodar(tx, bs, { ...p, sessao: { ...s, ctx: { ...s.ctx, ator: SISTEMA } } })
  marcarEvento(bs, { resultado: 'recusado', ...(autor.tipo === 'pessoa' ? { ator_tipo: 'pessoa', ator_id: quem, ator_nome: nome, usuario_dono_id: quem } : {}) })
  return aplicar(tx, bs, p, true)
}

const pedidoDaDecisao = (s: Sessao, c: Registro, comando: { operacao: string; argumentos: unknown[] }, entradaOriginal: unknown): Pedido => ({
  sessao: s,
  comando: { tipo: 'operacao', ...comando, ids: [] },
  chave: null,
  validarApenas: false,
  rotulo: 'aprovacao.decidir',
  confiavel: true,
  entradaOriginal,
  aprovacaoId: String(c.id),
})

/** O mesmo nome do evento de decisão do motor: é o que o gatilho 18 da B3 escuta. */
function marcarEvento(bs: BancoServidor, campos: Record<string, unknown>) {
  for (const e of bs.escritas) if (e.tabela === 'evento' && e.linha) Object.assign(e.linha, { nome: 'aprovacao.decidir', ...campos })
}

/**
 * Recusa de uma vez as propostas pendentes de uma conexão do MCP aberto (conexão comprometida):
 * uma decisão e um evento por cartão, na transação da revogação. Quem revoga pode recusar, mesmo
 * sem ser quem autorizou: recusar não executa nada. Aprovar continua só com quem autorizou.
 * Cada cartão tem o próprio ponto de retorno: um que falhe não desfaz a revogação da conexão vazada.
 */
export async function recusarPropostas(tx: Tx, s: Sessao, conexao_id: string, comentario: string): Promise<number> {
  const cartoes = await tx`select c.* from cartao_aprovacao c join mcp_conexao x on x.escritorio_id = c.escritorio_id and x.id = ${conexao_id} and x.usuario_id = c.usuario_dono_id
    where c.escritorio_id = ${s.claims.escritorio_id} and c.status = 'pendente' and c.extras ? 'mcp_aberto' and c.extras -> 'mcp_aberto' ->> 'conexao_id' = ${conexao_id} and c.pedido_por_tipo = 'usuario'
    order by c.id for update of c`
  let recusadas = 0
  for (const c of cartoes) {
    try {
      await tx.savepoint((sp) => gravarRecusa(sp as Tx, s, paraJson(c) as unknown as Registro & Record<string, unknown>, comentario))
      recusadas++
    } catch (e) {
      console.error('[heild] não deu para recusar a proposta', String(c.id), e)
    }
  }
  return recusadas
}

/** O ator do que a Heild faz sozinha. */
export const SISTEMA = { tipo: 'sistema', nome: 'Sistema' } as const

/** O mesmo, sem pessoa: a conexão foi derrubada por sinal de vazamento, e o sistema recusa o que ela deixou. */
export const recusarPorSeguranca = (tx: Tx, escritorio_id: string, conexao_id: string, comentario: string): Promise<number> =>
  recusarPropostas(tx, { claims: { sub: 'sistema', escritorio_id, tipo: 'equipe', aal: 'aal1', sid: `mcp:${conexao_id}` }, perfil: null, ctx: { ator: SISTEMA, origem: 'api_externa' } }, conexao_id, comentario)

/** Alguma dessas pessoas pode aprovar agora, pelo papel, setor e exceções de hoje? */
async function temAlcada(tx: Tx, pessoas: string[], c: Registro, a: ArgumentosDoCartao): Promise<boolean> {
  const alvo = a.alvo ?? {}
  const f = ferramentaDoCatalogo(String((c as unknown as { ferramenta: string }).ferramenta))
  for (const usuario_id of pessoas) {
    const [perfil] = await carregarPerfis(tx, { usuario_id, cliente_id: alvo.cliente_id })
    if (perfil && podeAprovar(perfil, f, alvo, a.alcada!)) return true
  }
  return false
}

/**
 * Quem decide precisa poder fazer, agora e naquele alvo, o que está aprovando: o comando roda uma vez
 * como essa pessoa, num banco descartado, só para ouvir o `autorizar` dos repositórios. Qualquer outro
 * erro aparece na execução de verdade.
 */
async function exigirPoderDeQuemDecide(tx: Tx, s: Sessao, p: Pedido): Promise<void> {
  try {
    await rodar(tx, new BancoServidor(s.claims.escritorio_id), { ...p, sessao: s, validarApenas: true })
  } catch (e) {
    if (desfeitaPeloBanco(e) || passouDoTeto(e)) throw e
    if (e instanceof ErroPermissao || (e instanceof ErroApi && e.negado)) throw new ErroApi('NEGADO', { mensagem: `Você não pode aprovar isto: ${(e as Error).message}` })
  }
}

/** Uma pessoa ativa, com os vínculos e a carteira de agora (o arquivado não conta). */
const pessoaAtiva = async (tx: Tx, usuario_id: string) => (await carregarPerfis(tx, { usuario_id }))[0] ?? null

const soAlvo = (x: Alvo | undefined) => ({ setor_id: x?.setor_id ?? null, cliente_id: x?.cliente_id ?? null })

const objetoSimples = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Linhas lidas pelo pedido que mudaram (ou sumiram) desde o cartão: "tabela id". */
async function linhasQueMudaram(tx: Tx, versoes: Record<string, Record<string, number>>): Promise<string[]> {
  const mudou: string[] = []
  for (const [tabela, ids] of Object.entries(versoes)) {
    const lista = Object.keys(ids)
    if (!lista.length) continue
    const agora = await tx`select id, versao_linha from ${tx(tabela)} where id = any(${lista})`
    const atual = new Map(agora.map((l) => [String(l.id), Number(l.versao_linha)]))
    for (const id of lista) if (atual.get(id) !== ids[id]) mudou.push(`${tabela} ${id}`)
  }
  return mudou
}

/** Pede de novo como o integrante (sem nada liberado): o normal é virar um cartão novo (202). */
async function pedirDeNovo(tx: Tx, p: Pedido, deFora?: { ferramenta: string; cartao: CartaoDeFora }): Promise<Resultado> {
  const bs = new BancoServidor(p.sessao.claims.escritorio_id)
  try {
    // Com ponto de retorno: o erro do banco não leva junto o cancelamento do cartão antigo.
    await tx.savepoint((sp) => (deFora ? conferir : rodar)(sp as Tx, bs, p))
  } catch (e) {
    if (desfeitaPeloBanco(e) || passouDoTeto(e)) throw e
    if (!(e instanceof ErroAprovacao)) return erroComCommit(traduzir(e))
    // Ninguém mais pode aprovar: o cartão antigo fica cancelado e a recusa diz o que fazer.
    return pedirAprovacao(tx, p, e, bs).catch((x: unknown) => {
      if (x instanceof ErroApi && x.codigo === 'SEM_APROVADOR') return erroComCommit(x)
      throw x
    })
  }
  // Proposta de fora nunca executa sem cartão: nasce outro, com o estado de agora, e volta a esperar primeiro
  // quem autorizou; a outra aprovação, se a regra pedir, vem depois da decisão.
  if (deFora) return pedirAprovacao(tx, p, propostaDe(deFora.ferramenta, alvoDaAcao(bs, deFora.ferramenta)), bs, deFora.cartao)
  // Não pediu aprovação desta vez (a regra mudou): não executa sem a pessoa ver de novo.
  return erroComCommit(new ErroApi('REGRA_DE_NEGOCIO', { mensagem: 'O registro mudou e o pedido não precisa mais de aprovação: peça de novo ao integrante.' }))
}

/** Erro que não desfaz a transação (o cartão cancelado e o novo ficam gravados). */
function erroComCommit(e: ErroApi): Resultado {
  return { status: e.status, corpo: e.corpo() }
}

function juntar(...partes: (Aplicado | undefined)[]): Aplicado {
  const r: Aplicado = { linhas: {}, removidas: {}, eventos: [], versao: null }
  for (const p of partes) {
    if (!p) continue
    for (const [t, ls] of Object.entries(p.linhas)) r.linhas[t] = [...(r.linhas[t] ?? []).filter((x) => !ls.some((y) => y.id === x.id)), ...ls]
    for (const [t, ids] of Object.entries(p.removidas)) r.removidas[t] = [...(r.removidas[t] ?? []), ...ids]
    r.eventos.push(...p.eventos)
    if (p.versao !== null) r.versao = Math.max(r.versao ?? 0, p.versao)
  }
  return r
}
