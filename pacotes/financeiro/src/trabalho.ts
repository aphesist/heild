import { ErroConector } from '@heild/conectores'
import { comEscritorio, enfileirar, modoDeEnvioPara, ErroPassageiro, type BaseExtensao, type ContextoExec, type NovoEvento, type Tx } from '@heild/processos'
import { FILAS_FIN, novoId } from './banco-pedido.ts'
import { agora, comPrazo, vencimentoAoSair, diaLocal, diasEntre, diaUtil, dataCurta, deReais, dia, atrasadoAntesDe, emReais, hoje, paraReais, somar, somarDias, somarDiasUteis, type Centavos } from './dinheiro.ts'
import type { PortaCartoes, PortaConectores, PortaNotas } from './portas.ts'
import { Achado, NAO_CONFIRMADO, provedores, Titulo, type AvisoPagamento } from './provedores/index.ts'
import { cobrirLacunas, separarAsDela, restoDaDevolvida, parteLivre, parteQueOProvedorDevolveu, repartirRetido, textoDaFalta, type Lacuna, avisoDoQueFaltou, aceitaPagamento, ordemDaMarca, retidoDe, esperaDaGestao, etapaDoLembrete, SEM_RESPOSTA, partesDaResposta, primeiroNome, semDinheiro, ajustarPartes, canalDe, comoEra, creditoDoCliente, creditoLivre, DIAS_PARECIDOS, comDadosParaPagar, ehAcordo, deQuemEOAviso, estornarComOutros, honorarioParecido, outrosPagamentos, perguntaDeDevolvido, planejarMesmo, recebimentoUsado, refazBaixa, repeteHonorario, lembreteNaoSai, CATEGORIA_COBRANCA, chaveDeEmissao, documentoServe, emDemonstracao, gruposDeNota, hashDasLinhas, montarFatura, normalizarDocumento, oQueOlhar, passoDeHoje, planejarBaixa, SETOR, textoDoPasso, type EntrouPor, type Linha, type PassoRegua, type PlanoBaixa } from './regras.ts'
import { agrupar, aprovadoresSql, avisar, centavos, inserir, mudar, paraParcela, type L } from './sql.ts'

/**
 * O que roda na fila. Regras que valem em todo job:
 *  - chamada ao provedor nunca com transação aberta;
 *  - repetir o job não repete o efeito (situação e unicidade no banco);
 *  - a ordem das travas é sempre cobrança, parcela, emissão.
 */
export interface Portas {
  conectores: PortaConectores | null
  notas: PortaNotas | null
  /** Sem ela a régua não anda: o cartão só nasce pelo executor. */
  cartoes?: PortaCartoes | null
}
export type Base = Pick<BaseExtensao, 'sql' | 'boss' | 'eventos'> & Portas
/** Reivindicação sem resposta depois disto é queda no meio: fica em dúvida. Passa dos 45 s do provedor. Até lá, a chamada ainda pode criar a cobrança. */
const ARRENDAMENTO = '90 seconds'
const ESPERA_DA_CHAMADA = 95
/** Cancelamento que não anda há este tempo vai para uma pessoa. */
const CANCELAR_PARADO = '3 hours'

const sistema = (escritorio_id: string): ContextoExec => ({ escritorio_id, origem: 'job', ator: { tipo: 'sistema', nome: 'Financeiro' } as never })
const evento = (b: Base, tx: Tx, esc: string, e: Omit<NovoEvento, 'nivel' | 'resultado' | 'setor'>) => b.eventos.gravar(tx, sistema(esc), { nivel: 'executar', resultado: 'ok', setor: SETOR, ...e })
const historico = (tx: Tx, texto: string) => tx.json([{ quando: agora().toISOString(), texto }] as never)
const mensagemDe = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)

/* ---------- Emissão e cancelamento no provedor ---------- */

export async function emitir(b: Base, j: { escritorio_id: string; emissao_id: string }) {
  const esc = j.escritorio_id
  const r = await comEscritorio(b.sql, esc, async (tx) => {
    const [e] = await tx`select * from emissao_cobranca where id = ${j.emissao_id} for update`
    if (!e) return null
    // Quem já foi ao provedor uma vez nunca mais é "pendente": antes de emitir de novo, procura.
    // Com uma chamada ainda no ar, procurar não acharia o que o provedor pode criar: a resposta "não achei" só vale depois do prazo.
    const chamando = await noAr(tx, e.id)
    const parado = e.situacao === 'em_duvida' || (e.situacao === 'pendente' && (e.tentativas > 0 || !!e.conexao_id)) || (e.situacao === 'emitindo' && !chamando)
    if (e.situacao === 'cancelar') {
      if (e.erro_codigo === 'NAO_VALE_NO_PROVEDOR') {
        await encerrar(b, tx, esc, e)
        return null
      }
      // Há uma emissão no ar: procurar agora não acharia o que o provedor ainda vai criar. Quem está emitindo cancela ao receber a resposta; se ele caiu, a varredura volta aqui.
      if (!e.id_externo && chamando) {
        await enfileirar(b.boss, tx, FILAS_FIN.emitir, j, { depois: ESPERA_DA_CHAMADA })
        return null
      }
    } else if (e.situacao !== 'pendente' && !parado) return null
    else if (chamando) {
      await enfileirar(b.boss, tx, FILAS_FIN.emitir, j, { depois: ESPERA_DA_CHAMADA })
      return null
    }
    // A dúvida só se resolve onde nasceu: a conexão da primeira tentativa vale até o fim, mesmo que a ativa seja outra.
    // Travada: a credencial não troca entre esta leitura e a via ficar marcada com ela.
    const [cx] = e.conexao_id ? await tx`select * from conexao_cobranca where id = ${e.conexao_id} for share` : await tx`select * from conexao_cobranca where situacao = 'ativa' for share`
    if (!cx || !atende(cx) || !b.conectores || cx.situacao === 'desligada') {
      await tx`update emissao_cobranca set erro_codigo = 'SEM_CONEXAO', erro = 'Sem conexão de cobrança ativa: conecte o provedor nas configurações do Financeiro.' where id = ${e.id} and erro_codigo is distinct from 'SEM_CONEXAO'`
      return null
    }
    const [c] = await tx`select numero, competencia, origem from cobranca where id = ${e.cobranca_id}`
    const [k] = await tx`select nome, documento from cliente where id = ${e.cliente_id}`
    const [p] = await tx`select juros_mes, multa from politica_financeira where arquivado_em is null limit 1`
    if (e.situacao !== 'cancelar') await tx`update emissao_cobranca set situacao = 'emitindo', tentativas = tentativas + 1, conexao_id = ${cx.id}, reivindicada_em = now() where id = ${e.id}`
    return { e, cx, c: c!, k: k!, p, duvida: parado }
  })
  if (!r) return
  const { e, cx } = r
  const chamar = (capacidade: string, dados: Record<string, unknown>) =>
    b.conectores!.chamar({ escritorio_id: esc, conector: provedores[cx.provedor]!.conector.id, capacidade, entrada: dados, conexao_ref: cx.conexao_ref, configuracao: cx.configuracao, ambiente: cx.ambiente })
  /** Pergunta ao provedor pela nossa chave. Se ele não responde, não sabemos nada: nem saiu, nem deixou de sair. */
  const procurar = async (): Promise<Titulo | null> => {
    try {
      return Achado.parse((await chamar('cobranca.procurar', entrada)).dados).titulo
    } catch (x) {
      throw new ConsultaFalhou(x)
    }
  }
  const pagador = { nome: r.k.nome, documento: normalizarDocumento(r.k.documento) ?? '' }
  // Na 2ª via, multa e juros até a data escolhida já estão no valor: o provedor não cobra outra vez.
  const semEncargos = !!(e.extras as { sem_encargos?: boolean } | null)?.sem_encargos
  const entrada = {
    chave: e.chave, numero: r.c.numero, descricao: `Honorários ${r.c.competencia.slice(5, 7)}/${r.c.competencia.slice(0, 4)}: fatura ${r.c.numero}`, valor_centavos: centavos(e.valor_centavos), moeda: 'BRL', vencimento: dia(e.vencimento), meio: e.meio === 'pix' || e.meio === 'pix_automatico' ? 'pix' : 'boleto',
    pagador, multa_pct: semEncargos ? 0 : Number(r.p?.multa ?? 0), juros_mes_pct: semEncargos ? 0 : Number(r.p?.juros_mes ?? 0),
  }

  if (e.situacao === 'cancelar') {
    try {
      let id = e.id_externo as string | null
      // Caiu no meio da emissão e já não se quer mais: procura antes, para não deixar boleto solto.
      if (!id) id = (await procurar())?.id_externo ?? null
      // Uma emissão repetida pode ter deixado mais de uma com a nossa chave: cancela e procura de novo, até não achar.
      const canceladas = new Set<string>()
      while (id && !canceladas.has(id) && canceladas.size < 10) {
        await chamar('cobranca.cancelar', { id_externo: id, meio: entrada.meio })
        canceladas.add(id)
        id = (await procurar().catch((x: unknown) => {
          if (semConsulta(x instanceof ConsultaFalhou ? x.cause : x)) return null
          throw x
        }))?.id_externo ?? null
      }
    } catch (x) {
      await falhou(b, esc, e, x, 'cancelar')
      return
    }
    await comEscritorio(b.sql, esc, async (tx) => {
      const [m] = await tx`select * from emissao_cobranca where id = ${e.id} for update`
      if (m?.situacao === 'cancelar') await encerrar(b, tx, esc, m)
    })
    return
  }

  /** Falso: cancelaram, ou outro trabalhador assumiu durante a consulta. Nada saiu daqui, e a via segue o caminho dela. */
  const renovar = () =>
    comEscritorio(b.sql, esc, async (tx) => {
      const daqui = tx`tentativas = ${Number(e.tentativas) + 1}`
      if ((await tx`update emissao_cobranca set reivindicada_em = now() where id = ${e.id} and situacao = 'emitindo' and ${daqui} returning id`).length) return true
      for (const _ of await tx`update emissao_cobranca set reivindicada_em = null where id = ${e.id} and situacao = 'cancelar' and ${daqui} returning id`) await enfileirar(b.boss, tx, FILAS_FIN.emitir, j)
      return false
    })
  let titulo: Titulo | null = null
  try {
    if (r.duvida) {
      titulo = await procurar()
      // A consulta gastou parte do prazo: a emissão ganha um inteiro, se a via ainda é desta tentativa.
      if (!titulo && !(await renovar())) return
    }
    if (!titulo) {
      if (!documentoServe(r.k.documento)) throw new ErroConector('ENTRADA_INVALIDA', 'O CPF ou CNPJ do cliente está faltando ou não é válido: corrija o cadastro e mande de novo.')
      // Ficou parada e o vencimento passou (ou, no lote, ficou em cima da hora): nenhum boleto sai vencido.
      const minimo = vencimentoAoSair(entrada.vencimento, r.c.origem)
      if (minimo !== entrada.vencimento) {
        if (semEncargos) throw new ErroConector('ENTRADA_INVALIDA', 'A data desta 2ª via passou antes de ela sair: peça outra, com os encargos até a data nova.')
        await adiar(b, esc, e, minimo)
        entrada.vencimento = minimo
      }
    }
    titulo ??= Titulo.parse((await chamar('cobranca.emitir', entrada)).dados)
  } catch (x) {
    await falhou(b, esc, e, x, 'emitir')
    return
  }
  const t = titulo
  const sobrou = await comEscritorio(b.sql, esc, async (tx) => {
    await tx`select 1 from cobranca where id = ${e.cobranca_id} for update`
    await tx`select 1 from parcela where id = ${e.parcela_id} for update`
    const [m] = await tx`select situacao, id_externo from emissao_cobranca where id = ${e.id} for update`
    const { situacao, id_externo } = m!
    // Outro trabalhador já tinha a resposta. Se o provedor devolveu outro número, há dois boletos: o segundo cai agora.
    if (id_externo && id_externo !== t.id_externo) return id_externo as string
    if (situacao === 'emitida') return null
    // Cancelaram enquanto o provedor respondia, ou a via já foi dada por encerrada: guarda o número e cancela lá. Paga: só guarda.
    const desistiu = situacao === 'cancelar' || situacao === 'cancelada'
    await mudar(tx, 'emissao_cobranca', e.id, { ...t, erro: null, erro_codigo: null, emitida_em: agora().toISOString(), reivindicada_em: null, ...(situacao === 'paga' ? {} : { situacao: desistiu ? 'cancelar' : 'emitida' }) })
    if (situacao === 'paga') return null
    if (desistiu) {
      await enfileirar(b.boss, tx, FILAS_FIN.emitir, j)
      return null
    }
    await tx`update parcela set linha_digitavel = ${t.linha_digitavel}, pix_copia_cola = ${t.pix_copia_cola} where id = ${e.parcela_id}`
    await evento(b, tx, esc, { nome: 'cobranca.emitida', ferramenta: 'cobranca.criar', cliente_id: e.cliente_id, resultado_ref: e.cobranca_id, texto: `${provedores[cx.provedor]!.conector.nome} emitiu ${r.c.numero}: ${emReais(centavos(e.valor_centavos))}, vence ${dataCurta(entrada.vencimento)}`, argumentos_resumo: { emissao_id: e.id, via: e.via } })
    return null
  })
  if (!sobrou) return
  const erro = await chamar('cobranca.cancelar', { id_externo: t.id_externo, meio: entrada.meio }).then(() => null, mensagemDe)
  await comEscritorio(b.sql, esc, async (tx) => {
    if (erro) await avisar(tx, esc, { id: `fin-dois-boletos-${e.id}`, cliente_id: e.cliente_id, titulo: 'Dois boletos para a mesma cobrança', corpo: `${r.c.numero}: o provedor criou ${sobrou} e ${t.id_externo}, e o segundo não foi cancelado (${erro}). Cancele ${t.id_externo} no painel dele.`, acao: { modulo: 'financeiro', cobranca_id: e.cobranca_id } })
    else await evento(b, tx, esc, { nome: 'cobranca.repetida_cancelada', ferramenta: 'cobranca.criar', cliente_id: e.cliente_id, resultado_ref: e.cobranca_id, texto: `${r.c.numero}: o provedor criou duas (${sobrou} e ${t.id_externo}); a segunda foi cancelada lá`, argumentos_resumo: { emissao_id: e.id } })
  })
}

/** A chamada de emissão desta via ainda pode criar a cobrança no provedor? */
const noAr = async (tx: Tx, id: string) => (await tx`select 1 from emissao_cobranca where id = ${id} and coalesce(reivindicada_em, case when situacao = 'emitindo' then atualizado_em end) >= now() - ${ARRENDAMENTO}::interval`).length > 0

/** Conexão de teste só existe na demonstração: cobrança de verdade nunca passa por ela. */
const atende = (cx: L) => cx.ambiente === 'producao' || emDemonstracao()

/** O vencimento novo vale na via, na parcela e, se ela é a única, na cobrança. */
async function adiar(b: Base, esc: string, e: L, para: string) {
  await comEscritorio(b.sql, esc, async (tx) => {
    await tx`select 1 from cobranca where id = ${e.cobranca_id} for update`
    await tx`update parcela set vencimento = ${para} where id = ${e.parcela_id}`
    await tx`update emissao_cobranca set vencimento = ${para} where id = ${e.id}`
    await tx`update cobranca set vencimento = ${para}, historico = historico || ${historico(tx, `Vencimento passou de ${dataCurta(dia(e.vencimento))} para ${dataCurta(para)}: a cobrança ainda não tinha saído`)} where id = ${e.cobranca_id} and not exists (select 1 from parcela p where p.escritorio_id = cobranca.escritorio_id and p.cobranca_id = cobranca.id and p.situacao <> 'cancelada' and p.id <> ${e.parcela_id})`
  })
}

/** Cancelada no provedor: encerra a via e, se há 2ª via esperando, ela sai agora. */
async function encerrar(b: Base, tx: Tx, esc: string, e: L) {
  await tx`update emissao_cobranca set situacao = 'cancelada', erro = null, erro_codigo = null, reivindicada_em = null where id = ${e.id}`
  const nova = (e.extras as { sucessora?: L } | null)?.sucessora
  // O boleto que caiu não fica à mostra na parcela.
  await tx`update parcela set linha_digitavel = null, pix_copia_cola = null where id = ${e.parcela_id} and situacao = 'aberta' and not exists (select 1 from emissao_cobranca x where x.escritorio_id = parcela.escritorio_id and x.parcela_id = parcela.id and x.situacao = 'emitida')`
  // A via que voltou a `cancelar` já soltou a sucessora na primeira vez.
  if (!nova || (await tx`select 1 from emissao_cobranca where id = ${nova.id}`).length) return
  const [c] = await tx`select situacao, sucessora_id from cobranca where id = ${e.cobranca_id}`
  const [p] = await tx`select situacao from parcela where id = ${e.parcela_id}`
  if (!c || !aceitaPagamento(c as { situacao: string }) || p?.situacao !== 'aberta') return
  await inserir(tx, esc, 'emissao_cobranca', [{ ...nova, escritorio_id: esc }])
  await enfileirar(b.boss, tx, FILAS_FIN.emitir, { escritorio_id: esc, emissao_id: nova.id })
}

/** A conferência de uma emissão em dúvida não teve resposta. O erro de origem vai em `cause`. */
class ConsultaFalhou extends Error {
  constructor(causa: unknown) {
    super(mensagemDe(causa), { cause: causa })
  }
}

/** `EM_DUVIDA` é da execução da E4-A: pode ter saído e ela não tem como conferir. Sem consulta pela nossa chave, quem decide é uma pessoa. */
const semConsulta = (x: unknown) => x instanceof ErroConector && (x.codigo_externo === 'SEM_CONSULTA' || x.codigo === 'EM_DUVIDA')

/** O que cada erro do provedor quer dizer: esperar, repetir com cuidado, ou chamar uma pessoa. */
async function falhou(b: Base, esc: string, e: L, erro: unknown, acao: 'emitir' | 'cancelar') {
  const x = erro instanceof ConsultaFalhou ? erro.cause : erro
  const c = x instanceof ErroConector ? x : null
  // Erro na consulta (limite, credencial, queda) nunca prova que a cobrança não saiu: segue em dúvida e só a consulta destrava.
  const conferindo = erro instanceof ConsultaFalhou
  const naoSaiu = c && !conferindo && ['CREDENCIAL', 'LIMITE_EXTERNO', 'RECUSADO', 'ENTRADA_INVALIDA', 'TETO_CUSTO', 'CONEXAO_INATIVA', 'AGUARDANDO_ENSAIO', 'CONECTOR_DESCONHECIDO'].includes(c.codigo)
  const naoConsulta = semConsulta(x)
  const espera = c && ['LIMITE_EXTERNO', 'TETO_CUSTO', 'CONEXAO_INATIVA', 'AGUARDANDO_ENSAIO'].includes(c.codigo)
  const situacao = acao === 'cancelar' ? 'cancelar' : naoConsulta || conferindo || espera ? 'em_duvida' : naoSaiu ? 'falhou' : 'em_duvida'
  // Só fica marcado com código o que espera uma pessoa: o resto a varredura tenta de novo.
  const pessoa = naoConsulta || (naoSaiu && !espera)
  const semResposta = conferindo && !naoConsulta
  // A emissão ficou sem resposta: o provedor ainda pode criar a cobrança, e a marca da chamada fica até o prazo dela.
  const podeSair = acao === 'emitir' && !conferindo && !naoSaiu
  await comEscritorio(b.sql, esc, async (tx) => {
    const [m] = await tx`select situacao, conexao_id from emissao_cobranca where id = ${e.id} for update`
    // Encerrada no meio da chamada, e não se sabe se saiu: volta a ser procurada para cancelar.
    if (!m || !(['emitindo', 'cancelar'].includes(m.situacao) || (m.situacao === 'cancelada' && acao === 'emitir' && situacao === 'em_duvida'))) return
    // Pediram o cancelamento durante a chamada: se não saiu, acabou; se há dúvida, segue em `cancelar`.
    const final = m.situacao !== 'emitindo' && acao === 'emitir' ? (naoSaiu && !naoConsulta ? 'cancelada' : 'cancelar') : situacao
    await tx`update emissao_cobranca set situacao = ${final}, erro_codigo = ${semResposta ? 'CONSULTA_FALHOU' : pessoa ? (naoConsulta ? 'SEM_CONSULTA' : c!.codigo) : null}, erro = ${mensagemDe(x)}, reivindicada_em = case when ${podeSair} then reivindicada_em end where id = ${e.id}`
    // Sem consulta pela nossa chave (Efí e Inter), só o painel do provedor responde: o aviso diz o que olhar.
    const [k] = naoConsulta ? await tx`select c.numero, k.nome, x.provedor, x.nome as conexao from cobranca c join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id join conexao_cobranca x on x.escritorio_id = c.escritorio_id and x.id = ${m.conexao_id} where c.id = ${e.cobranca_id}` : []
    const olhar = k ? `${mensagemDe(x)} ${oQueOlhar({ provedor: provedores[k.provedor]!.conector.nome, conexao: k.conexao, numero: k.numero, cliente: k.nome, valor: centavos(e.valor_centavos), vencimento: dia(e.vencimento), chave: e.chave, cancelando: final === 'cancelar' })}` : mensagemDe(x)
    if ((pessoa || (semResposta && c && !espera)) && final !== 'cancelada') {
      await avisar(tx, esc, { id: `fin-emissao-${e.id}-${acao}`, cliente_id: e.cliente_id, titulo: acao === 'cancelar' ? 'Cobrança não foi cancelada no provedor' : naoConsulta ? 'Confira se a cobrança saiu' : semResposta ? 'O provedor não respondeu se a cobrança saiu' : 'Cobrança não emitida', corpo: olhar, acao: { modulo: 'financeiro', cobranca_id: e.cobranca_id } })
    }
    if (espera) await enfileirar(b.boss, tx, FILAS_FIN.emitir, { escritorio_id: esc, emissao_id: e.id }, { depois: c!.tentar_de_novo_em ?? 600 })
  })
  if (!pessoa && !espera) throw new ErroPassageiro(mensagemDe(x))
}

/* ---------- Duas cobranças no provedor para a mesma via ---------- */

/** Há outra cobrança valendo no provedor com a nossa chave: fica anotada na via até ser cancelada lá. */
async function anotarSobra(b: Base, tx: Tx, esc: string, emissao_id: string, id_externo: string) {
  await tx`update emissao_cobranca set extras = jsonb_set(coalesce(extras, '{}'::jsonb), '{sobrando}', coalesce(extras->'sobrando', '[]'::jsonb) || to_jsonb(${id_externo}::text)) where id = ${emissao_id} and not coalesce(extras->'sobrando' ? ${id_externo}, false)`
  await enfileirar(b.boss, tx, FILAS_FIN.sobra, { escritorio_id: esc, emissao_id })
}
const semSobra = (tx: Tx, emissao_id: string, id_externo: string) => tx`update emissao_cobranca set extras = case when jsonb_array_length(extras->'sobrando') <= 1 then extras - 'sobrando' else jsonb_set(extras, '{sobrando}', (extras->'sobrando') - ${id_externo}::text) end where id = ${emissao_id} and extras->'sobrando' ? ${id_externo}`

/** Cancela no provedor o boleto que sobrou. Enquanto não consegue, tenta de novo, e a gestão sabe que o cliente ainda pode pagar. */
export async function cancelarSobras(b: Base, j: { escritorio_id: string; emissao_id: string }) {
  const esc = j.escritorio_id
  const e = await comEscritorio(b.sql, esc, async (tx) => (await tx`select e.id, e.cobranca_id, e.cliente_id, e.meio, e.extras, c.numero, x.provedor, x.conexao_ref, x.configuracao, x.ambiente, x.situacao as conexao from emissao_cobranca e join cobranca c on c.escritorio_id = e.escritorio_id and c.id = e.cobranca_id join conexao_cobranca x on x.escritorio_id = e.escritorio_id and x.id = e.conexao_id where e.id = ${j.emissao_id} and e.extras ? 'sobrando'`)[0])
  if (!e) return
  let falhou: unknown = null
  for (const id of e.extras.sobrando as string[]) {
    const erro: unknown = !b.conectores || e.conexao === 'desligada' ? new ErroConector('CONEXAO_INATIVA', 'a conexão não está ligada') : await b.conectores.chamar({ escritorio_id: esc, conector: provedores[e.provedor]!.conector.id, capacidade: 'cobranca.cancelar', entrada: { id_externo: id, meio: e.meio === 'boleto' ? 'boleto' : 'pix' }, conexao_ref: e.conexao_ref, configuracao: e.configuracao, ambiente: e.ambiente }).then(() => null, (x: unknown) => x)
    falhou ??= erro
    await comEscritorio(b.sql, esc, async (tx) => {
      if (erro) await avisar(tx, esc, { id: `fin-dois-boletos-${e.id}-${id}`, cliente_id: e.cliente_id, titulo: 'Dois boletos para a mesma cobrança', corpo: `${e.numero}: o provedor tem outra cobrança valendo (${id}), e ela ainda não foi cancelada (${mensagemDe(erro)}). O cliente pode pagar as duas: confira no painel do provedor.`, acao: { modulo: 'financeiro', cobranca_id: e.cobranca_id } })
      else if ((await semSobra(tx, e.id, id)).count) await evento(b, tx, esc, { nome: 'cobranca.repetida_cancelada', ferramenta: 'cobranca.criar', cliente_id: e.cliente_id, resultado_ref: e.cobranca_id, texto: `${e.numero}: o provedor tinha duas cobranças; ${id} foi cancelada lá`, argumentos_resumo: { emissao_id: e.id } })
    })
  }
  if (falhou) throw new ErroPassageiro(mensagemDe(falhou))
}

/* ---------- Avisos do provedor (webhook) ---------- */

export async function processarAviso(b: Base, j: { escritorio_id: string; evento_id: string }) {
  const esc = j.escritorio_id
  const r = await comEscritorio(b.sql, esc, async (tx) => {
    const [v] = await tx`select e.id, e.corpo, e.situacao, e.vezes, c.id as conexao_id, c.provedor, c.ambiente, c.configuracao, c.conexao_ref, c.conta_bancaria_id from evento_provedor e join conexao_cobranca c on c.escritorio_id = e.escritorio_id and c.id = e.conexao_id where e.id = ${j.evento_id}`
    return v && (v.situacao === 'recebido' || v.situacao === 'falhou') ? v : null
  })
  if (!r) return
  try {
    const p = provedores[r.provedor]!
    if (!atende(r)) throw new ErroConector('CONEXAO_INATIVA', 'Aviso de conexão de teste: aqui só vale a de produção.')
    // O aviso é pista. Sem segredo conferido na porta, o que vale é o que o provedor responde agora.
    // Um aviso que ele não confirma em um dia (forjado, ou de cobrança que não é nossa) deixa de ser consultado.
    const avisos = await p.interpretar(r.corpo, async (entrada) => {
      if (!b.conectores) throw new ErroConector('CONEXAO_INATIVA', 'Sem conexão para consultar o aviso.')
      return (await b.conectores.chamar({ escritorio_id: esc, conector: p.conector.id, capacidade: 'aviso.consultar', entrada, conexao_ref: r.conexao_ref, configuracao: r.configuracao, ambiente: r.ambiente })).dados
    })
    const feitos: string[] = []
    // Um aviso por transação: o dinheiro de um não espera o problema de outro.
    for (const a of avisos) feitos.push(await comEscritorio(b.sql, esc, (tx) => aplicarAviso(b, tx, esc, r, a, avisos.some((x) => x.tipo === 'estornado' && x.id_pagamento === a.id_pagamento))))
    await comEscritorio(b.sql, esc, async (tx) => {
      // Chegou outra vez enquanto processava (a Efí repete o mesmo token): fica para a próxima volta.
      await tx`update evento_provedor set situacao = case when vezes > ${r.vezes} then 'recebido' else ${avisos.some((a) => a.tipo !== 'ignorado') ? 'processado' : 'ignorado'} end, resultado = ${feitos.join('; ').slice(0, 1000)}, processado_em = now() where id = ${r.id}`
    })
  } catch (x) {
    await comEscritorio(b.sql, esc, (tx) => tx`
      update evento_provedor set resultado = ${mensagemDe(x)}, situacao = case when ${x instanceof ErroConector && [NAO_CONFIRMADO, 'HTTP 404'].includes(x.codigo_externo ?? '')} and criado_em < now() - interval '1 day' then 'ignorado' else 'falhou' end where id = ${r.id}`)
    throw x
  }
}

/** `com_estorno`: o mesmo aviso conta o pagamento e a devolução dele (a Efí manda a história inteira). */
async function aplicarAviso(b: Base, tx: Tx, esc: string, cx: L, a: AvisoPagamento, com_estorno: boolean): Promise<string> {
  if (a.tipo === 'ignorado') return `${a.detalhe}: nada a fazer`
  // Dois avisos do mesmo dinheiro esperam a vez aqui: nunca duas baixas.
  await tx`select pg_advisory_xact_lock(hashtextextended(${`recebimento|${esc}|${a.id_pagamento}`}, 0))`
  const [m] = await tx`
    select id, cobranca_id, parcela_id, cliente_id, situacao, id_externo, conexao_id from emissao_cobranca
    where (chave = ${a.chave ?? ''}) or (conexao_id = ${cx.conexao_id} and id_externo = ${a.id_externo ?? ''}) order by (chave = ${a.chave ?? ''}) desc limit 1`
  const dela = m ? await travar(tx, m.cobranca_id) : null
  // Substituída ou renegociada: o dinheiro do boleto antigo é da cobrança que ficou no lugar.
  let fila = a.tipo === 'pago' ? await seguir(tx, dela) : dela ? [dela] : []
  let c = fila.at(-1) ?? null
  // O número não é o da via: o provedor tem duas cobranças com a nossa chave.
  const outra = !!m && !!a.id_externo && m.id_externo !== a.id_externo
  if (a.tipo === 'criada') {
    // Ainda sem resposta da nossa emissão: quem emite ou procura acha esta.
    if (!m || !outra || (!m.id_externo && ['pendente', 'emitindo', 'em_duvida', 'cancelar', 'paga'].includes(m.situacao))) return `${a.detalhe}: nada a fazer`
    if (!m.conexao_id) await tx`update emissao_cobranca set conexao_id = ${cx.conexao_id} where id = ${m.id}`
    await anotarSobra(b, tx, esc, m.id, a.id_externo!)
    return `${a.detalhe}: cobrança a mais no provedor, a cancelar`
  }
  const lerAntes = () => tx`select * from recebimento where id_externo = ${a.id_pagamento} and arquivado_em is null for update`
  let antes: L | undefined = (await lerAntes())[0]
  if (a.tipo === 'conferir') {
    // A cobrança apagada lá por nós mesmos (cancelamento, 2ª via) não é novidade.
    if (!m || (a.detalhe === 'PAYMENT_DELETED' && (outra && m.id_externo)) || (a.detalhe === 'PAYMENT_DELETED' && !['emitida', 'emitindo', 'em_duvida'].includes(m.situacao))) return `${a.detalhe}: nada a fazer`
    await avisar(tx, esc, { id: `fin-conferir-${m.id}-${a.detalhe}`, cliente_id: m.cliente_id, titulo: 'Confira uma cobrança no provedor', corpo: `${c?.numero ?? 'Uma cobrança'}: ${a.detalhe === 'PAYMENT_DELETED' ? 'foi apagada no painel do provedor' : a.detalhe === 'PAYMENT_PARTIALLY_REFUNDED' ? 'parte do pagamento foi devolvida' : 'o pagamento foi contestado'}. Nada mudou aqui: decida como fica.`, acao: { modulo: 'financeiro', cobranca_id: m.cobranca_id } })
    return `${a.detalhe}: foi para uma pessoa`
  }
  // A marca em dinheiro e o desfazer dela levam o mesmo id, e podem chegar trocados: vale a hora que o provedor deu a cada um.
  const daMarcaMesmo = (a.tipo === 'desfeito' || (a.tipo === 'pago' && !!a.em_dinheiro)) && (!antes || daMarca(antes))
  const ordem = daMarcaMesmo ? await ordemDosAvisos(tx, cx, a) : 'vale'
  if (ordem === 'velho' && (a.tipo === 'desfeito' || !antes)) return a.tipo === 'desfeito' ? `${a.detalhe}: é de antes da marca em dinheiro que vale, nada mudou` : 'marca em dinheiro que o provedor já desfez: não conta'
  if (ordem === 'incerta' && (a.tipo === 'desfeito' ? antes : !antes)) {
    const feito = a.tipo === 'desfeito' ? (await desfazerRecebimento(b, tx, esc, { antes: antes ?? null, m: m ?? null, c, detalhe: a.detalhe, valor: a.valor_centavos, evento_id: cx.id })).resultado : 'marca em dinheiro não registrada'
    await segurarPelaMarca(b, tx, esc, { m: m ?? null, c, id: a.id_pagamento, corpo: `no painel do provedor marcaram ${emReais(a.valor_centavos)} como recebidos em dinheiro e também desmarcaram, e os avisos não dizem o que veio por último. Aqui ele não conta como pago` })
    return `${feito}: sem como saber a ordem, foi para uma pessoa`
  }
  const registrarPago = (valor: Centavos, perguntar?: string) => {
    const base = { id: novoId('rc'), valor: paraReais(valor), moeda: 'BRL', pago_em: a.pago_em || hoje(), meio: a.meio, tarifa: paraReais(a.tarifa_centavos), pagador: a.pagador.nome ?? (c?.cliente_nome as string | undefined) ?? 'Não informado', pagador_documento: a.pagador.documento, origem: 'webhook', id_externo: a.id_pagamento, id_fonte: a.id_fonte, e2e_id: a.e2e_id, cliente_id: m?.cliente_id ?? null, conexao_id: cx.conexao_id, emissao_id: m?.id ?? null, entrou_por: a.em_dinheiro ? 'fora' : 'provedor' }
    return receber(b, tx, esc, { perguntar, em_dinheiro: !!a.em_dinheiro, recebimento: base, cobranca: c, fila, parcela_id: c?.id === m?.cobranca_id ? (m?.parcela_id ?? null) : null, valor: valor, emissao_id: m?.id ?? null })
  }
  /** O boleto foi mesmo pago (ou pago e devolvido), e o que está aqui com o id dele é a marca em dinheiro: ela sai, e o boleto entra pelo que é. */
  const trocarMarca = async (marca: L, nova = false): Promise<string | undefined> => {
    const { continua } = await desfazerRecebimento(b, tx, esc, { antes: marca, m: m ?? null, c, detalhe: a.detalhe, valor: a.valor_centavos, evento_id: cx.id, por: nova ? 'outra_marca' : a.tipo === 'pago' ? 'boleto_pago' : 'boleto_devolvido', novo: a.valor_centavos })
    if (m) {
      const de_novo = await travar(tx, m.cobranca_id)
      fila = a.tipo === 'pago' ? await seguir(tx, de_novo) : de_novo ? [de_novo] : []
      c = fila.at(-1) ?? null
    }
    return continua && c ? marca.id : undefined
  }
  if (a.tipo === 'pago') {
    // A ordem dos avisos não é garantida: marcado em dinheiro, desmarcado e pago pelo boleto podem chegar trocados, com o mesmo id.
    let perguntar: string | undefined
    // Marcaram de novo, com outro valor ou outro dia: vale a última marca, e a de antes sai.
    const de_novo = antes && daMarca(antes) && a.em_dinheiro && a.valor_centavos > 0 ? await outraMarca(tx, cx, a, ordem) : 'nao'
    if (de_novo === 'incerta') {
      await segurarPelaMarca(b, tx, esc, { m: m ?? null, c, id: a.id_pagamento, corpo: `no painel do provedor marcaram este recebimento em dinheiro mais de uma vez, com valor ou dia diferente (o último a chegar diz ${emReais(a.valor_centavos)} em ${dataCurta(a.pago_em || hoje())}), e os avisos não dizem qual vale. Aqui continua o de ${emReais(deReais(antes!.valor))}` })
      return 'outra marca em dinheiro, sem como saber qual vale: foi para uma pessoa'
    }
    if (antes && daMarca(antes) && (!a.em_dinheiro || de_novo === 'vale') && a.valor_centavos > 0) {
      perguntar = await trocarMarca(antes, a.em_dinheiro)
      antes = undefined
    }
    if (antes) {
      // Repetido, não muda nada. Mas pago depois de estornado pode ser dinheiro novo: nunca passa calado.
      if (antes.situacao === 'estornado' && !com_estorno) await avisar(tx, esc, { id: `fin-pago-estornado-${antes.id}-${a.pago_em}`, cliente_id: m?.cliente_id ?? antes.cliente_id ?? null, titulo: 'O provedor avisou um pagamento que aqui está estornado', corpo: `${c?.numero ?? 'Uma cobrança'}: ${emReais(a.valor_centavos)} pagos em ${dataCurta(a.pago_em || hoje())}, e esse pagamento está aqui como estornado em ${dataCurta(dia(antes.estornado_em))}. Nada mudou. Confira no painel do provedor: se o dinheiro voltou ao cliente, não há o que fazer; se ele está lá, dê a baixa manual, para não cobrar quem pagou.`, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
      return `pagamento já registrado (${antes.situacao})`
    }
    if (a.valor_centavos <= 0) return 'pagamento sem valor: ignorado'
    // O boleto foi pago, ou esta marca é mais nova do que tudo o que se sabe dela: acabou a dúvida, e sai a pausa que era dela.
    if (m && (!a.em_dinheiro || (ordem === 'vale' && ordemDaMarca(a.quando, (await outrasMarcas(tx, cx, a)).map((x) => x.quando as string | null)) === 'vale'))) await soltarPelaMarca(tx, esc, m.cliente_id, a.id_pagamento)
    if (m && outra) {
      if (m.situacao !== 'paga' || !m.id_externo) {
        await tx`update emissao_cobranca set id_externo = ${a.id_externo} where id = ${m.id} and not exists (select 1 from emissao_cobranca x where x.conexao_id = ${cx.conexao_id} and x.id_externo = ${a.id_externo})`
        if (m.id_externo && m.situacao !== 'cancelada') {
          await anotarSobra(b, tx, esc, m.id, m.id_externo)
          await avisar(tx, esc, { id: `fin-dois-pagos-${m.id}`, cliente_id: m.cliente_id, titulo: 'Havia dois boletos para a mesma cobrança', corpo: `${c?.numero ?? 'A cobrança'}: o cliente pagou ${a.id_externo}, e ${m.id_externo} também valia. O segundo está sendo cancelado no provedor.`, acao: { modulo: 'financeiro', cobranca_id: m.cobranca_id } })
        }
      }
      // O que ia ser cancelado foi pago: não há mais o que cancelar.
      await semSobra(tx, m.id, a.id_externo!)
    }
    return registrarPago(a.valor_centavos, perguntar)
  }
  // Sabe-se o que veio por último: não há mais dúvida.
  if (a.tipo === 'desfeito' && m && ordem === 'vale') await soltarPelaMarca(tx, esc, m.cliente_id, a.id_pagamento)
  if (a.tipo === 'desfeito') return (await desfazerRecebimento(b, tx, esc, { antes: antes ?? null, m: m ?? null, c, detalhe: a.detalhe, valor: a.valor_centavos, evento_id: cx.id })).resultado
  if (antes && daMarca(antes)) {
    // Marca em dinheiro não se devolve pelo provedor: o que voltou foi o boleto, pago depois dela.
    await trocarMarca(antes)
    antes = undefined
  }
  // Estorno
  if (!antes) {
    // Chegou antes do pagamento: guarda já estornado, e o pagamento que vier depois não baixa nada.
    const valor = a.valor_centavos || (m ? centavos((await tx`select valor_centavos from emissao_cobranca where id = ${m.id}`)[0]?.valor_centavos) : 0)
    if (valor <= 0) return 'estorno sem valor e sem pagamento: ignorado'
    // Há uma baixa manual que pode ser este dinheiro: o pagamento entra primeiro, para a devolução achar a baixa certa.
    const manual = c ? await tx`select 1 from recebimento where (cobranca_id = ${c.id} or sugestao_cobranca_id = ${c.id} or (cliente_id = ${c.cliente_id} and extras->>'veio_de' = ${c.id})) and situacao in ('confirmado','nao_localizado','estornado') and entrou_por is distinct from 'fora' and origem in ('manual','conciliacao') and id_externo is null and parte_de is null and arquivado_em is null limit 1` : []
    if (manual.length) {
      await registrarPago(valor)
      ;[antes] = await lerAntes()
    }
  }
  if (!antes) {
    const valor = a.valor_centavos || (m ? centavos((await tx`select valor_centavos from emissao_cobranca where id = ${m.id}`)[0]?.valor_centavos) : 0)
    await inserir(tx, esc, 'recebimento', [{ id: novoId('rc'), cobranca_id: null, sugestao_cobranca_id: m?.cobranca_id ?? null, valor: paraReais(valor), moeda: 'BRL', pago_em: a.pago_em || hoje(), meio: a.meio, tarifa: 0, pagador: a.pagador.nome ?? 'Não informado', origem: 'webhook', situacao: 'estornado', estornado_em: hoje(), motivo: `Estorno no provedor (${a.detalhe})`, id_externo: a.id_pagamento, id_fonte: a.id_fonte, e2e_id: a.e2e_id, cliente_id: m?.cliente_id ?? null, conexao_id: cx.conexao_id, emissao_id: m?.id ?? null }])
    // O pagamento nunca tinha sido avisado, e há uma baixa dita por fora: pode ser ela que voltou.
    const [porFora] = c ? await tx`select id, valor, pago_em from recebimento where cobranca_id = ${c.id} and situacao = 'confirmado' and origem in ('manual','conciliacao') and id_externo is null and parte_de is null and arquivado_em is null order by abs(valor - ${paraReais(valor)}), criado_em limit 1` : []
    if (porFora) await avisar(tx, esc, { id: `fin-estorno-solto-${m!.id}`, cliente_id: m!.cliente_id, titulo: 'O provedor devolveu um pagamento que não estava aqui', corpo: `${c!.numero}: o provedor estornou ${emReais(valor)}, e o pagamento dele nunca tinha chegado. Há uma baixa manual de ${emReais(deReais(porFora.valor))} de ${dataCurta(dia(porFora.pago_em))}, dita por fora do provedor: se era este dinheiro, estorne a baixa também.`, acao: { modulo: 'financeiro', recebimento_id: porFora.id } })
    return 'estorno antes do pagamento: guardado sem baixa'
  }
  if (antes.situacao === 'estornado') {
    // O escritório já tinha anotado a devolução dele, e agora o provedor devolveu tudo: o que ainda valia dele cai, e o que saiu passa a ser o pagamento inteiro.
    const partes = await tx`select situacao, valor from recebimento where parte_de = ${antes.id} and arquivado_em is null for update`
    const [bruto, das_partes] = [deReais(antes.valor), somar(partes.filter((p) => p.situacao === 'estornado').map((p) => deReais(p.valor)))]
    const saiu = deReais(antes.valor_estornado ?? antes.valor) + das_partes
    if (antes.talvez_igual_a || (a.valor_centavos > 0 && a.valor_centavos < bruto)) return 'estorno já registrado'
    // Se a resposta "mesmo" se trocar, o aviso volta a ser outro pagamento, e este já foi devolvido.
    const aviso = (antes.extras?.respondido as { aviso?: string } | undefined)?.aviso
    if (aviso && aviso !== antes.id) await tx`update recebimento set situacao = 'estornado', estornado_em = ${hoje()} where id = ${aviso} and arquivado_em is not null and situacao <> 'estornado'`
    if (saiu >= bruto && partes.every((p) => p.situacao === 'estornado')) return 'estorno já registrado'
    const { outras } = await derrubar(tx, { ...antes, cobranca_id: null }, encargosDe((await tx`select juros_mes, multa from politica_financeira where arquivado_em is null limit 1`)[0]), `O pagamento de origem (${antes.id}) foi estornado`)
    if (saiu < bruto) await inserir(tx, esc, 'recebimento', [parteQueOProvedorDevolveu(novoId('rc'), antes, bruto - saiu, hoje(), `Estorno no provedor (${a.detalhe})`)])
    await avisar(tx, esc, { id: `fin-devolucao-dupla-${antes.id}`, cliente_id: antes.cliente_id ?? null, titulo: 'Devolução anotada aqui e no provedor', corpo: `${c?.numero ?? 'Uma cobrança'}: o escritório anotou a devolução de ${emReais(saiu)}, e o provedor avisou que devolveu ${emReais(bruto)}. Contamos uma só. Confira no banco se o dinheiro não saiu duas vezes.${outras.length ? ` O que tinha sobrado dele pagava ${outras.join(' e ')}: confira, porque voltou a faltar.` : ''}`, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
    await evento(b, tx, esc, { nome: 'recebimento.estornar', ferramenta: 'cobranca.ajustar', cliente_id: antes.cliente_id ?? null, resultado_ref: antes.id, texto: `O provedor estornou ${emReais(bruto)}, que o escritório já tinha devolvido`, argumentos_resumo: { valor_centavos: bruto } })
    return 'estornado: o escritório já tinha devolvido'
  }
  if (a.valor_centavos > 0 && a.valor_centavos < deReais(antes.valor)) {
    await avisar(tx, esc, { id: `fin-devolucao-${antes.id}-${a.valor_centavos}`, cliente_id: m?.cliente_id ?? null, titulo: 'Devolução de parte de um pagamento', corpo: `O provedor devolveu ${emReais(a.valor_centavos)} de ${emReais(deReais(antes.valor))}. Decida como fica a cobrança.`, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
    return 'devolução parcial: foi para uma pessoa'
  }
  await tx`update recebimento set situacao = 'estornado', estornado_em = ${hoje()}, motivo = ${`Estorno no provedor (${a.detalhe})`} where id = ${antes.id}`
  if (antes.talvez_igual_a) {
    // Ninguém respondeu ainda se é a baixa manual: a pergunta continua, e trava o mês. A resposta leva o estorno para a baixa, se for ela.
    await avisar(tx, esc, { id: `fin-estorno-${antes.id}`, cliente_id: antes.cliente_id ?? null, titulo: 'Estornado um pagamento que espera resposta', corpo: `${c?.numero ?? 'Uma cobrança'}: o provedor devolveu ${emReais(deReais(antes.valor))}, e ainda não se sabe se era a baixa manual já feita. Responda: se era, a baixa cai e a cobrança volta a ficar em aberto; se eram dois pagamentos, a baixa fica. Até lá, o mês não fecha.`, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
    await evento(b, tx, esc, { nome: 'recebimento.estornar', ferramenta: 'cobranca.ajustar', cliente_id: antes.cliente_id ?? null, resultado_ref: antes.id, texto: `O provedor estornou ${emReais(deReais(antes.valor))}, que ainda espera a resposta se era a baixa manual`, argumentos_resumo: { valor_centavos: deReais(antes.valor), baixa_manual: antes.talvez_igual_a } })
    return 'estornado: segue esperando a resposta'
  }
  const politica = encargosDe((await tx`select juros_mes, multa from politica_financeira where arquivado_em is null limit 1`)[0])
  const { alvo, coberta, outras, devolvido } = await derrubar(tx, antes, politica, `O pagamento de origem (${antes.id}) foi estornado`)
  const renegociada = alvo?.sucessora_id ? `${alvo.numero} já tem outra cobrança no lugar, e o valor não voltou a ser cobrado: decida como cobrar` : alvo && !refazBaixa(alvo as never) ? `${alvo.numero} está ${String(alvo.situacao).replaceAll('_', ' ')}, e continua assim: decida como fica` : null
  const [contestada] = alvo ? await tx`select extras->'contestacao'->'resposta' as resposta from pausa_regua where cliente_id = ${alvo.cliente_id} and cobranca_id = ${alvo.id} and dono = 'contestada' and encerrada_em is null` : []
  await avisar(tx, esc, { id: `fin-estorno-${antes.id}`, cliente_id: alvo?.cliente_id ?? antes.cliente_id ?? null, titulo: 'Pagamento estornado', corpo: `${emReais(deReais(antes.valor))}${alvo ? ` de ${alvo.numero} voltaram: ${renegociada ?? (coberta ? 'outro pagamento dela ficou no lugar, e nada voltou a ser cobrado' : 'a cobrança está em aberto de novo')}` : ' estornados no provedor'}.${outras.length ? ` O que tinha sobrado dele pagava ${outras.join(' e ')}: confira, porque voltou a faltar.` : ''}${devolvido ? ` Atenção: ${emReais(devolvido)} dele já tinham sido devolvidos antes. Agora voltaram de novo, e o caixa conta as duas saídas: cobre a diferença do cliente ou do provedor.` : ''}${!contestada ? '' : contestada.resposta ? ` O cliente tinha razão na contestação de ${alvo!.numero}: cancele a cobrança, ou substitua. A régua segue parada.` : ` O cliente contestou ${alvo!.numero}, e ninguém respondeu ainda: a régua segue parada até a resposta.`}`, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
  await evento(b, tx, esc, { nome: 'recebimento.estornar', ferramenta: 'cobranca.ajustar', cliente_id: alvo?.cliente_id ?? null, resultado_ref: antes.id, texto: `O provedor estornou ${emReais(deReais(antes.valor))}${alvo ? ` de ${alvo.numero}` : ''}`, argumentos_resumo: { valor_centavos: deReais(antes.valor) } })
  return 'estornado'
}

/** Este dinheiro não vale mais: a cobrança que ele pagava reabre, e o que tinha sobrado dele cai junto. */
async function derrubar(tx: Tx, r: L, politica: { juros_mes: number; multa: number }, motivo: string, oque = 'estornado'): Promise<{ alvo: L | null; coberta: boolean; outras: string[]; devolvido: Centavos }> {
  // A cobrança do recebimento pode ser outra (uma pessoa pode ter ligado à mão).
  const alvo = r.cobranca_id ? await travar(tx, r.cobranca_id) : null
  const coberta = alvo ? await reabrirSemEle(tx, alvo, r, politica, oque) : false
  if (alvo && oque === 'desfeito') await anotarLacuna(tx, alvo, r, r.id_externo)
  // O que tinha sobrado dele era deste dinheiro: o crédito livre acaba, e o que já pagou outra cobrança a reabre.
  const partes = await tx`select * from recebimento where parte_de = ${r.id} and arquivado_em is null order by criado_em, id for update`
  const outras: string[] = []
  const caidas = partes.filter((x) => x.situacao !== 'estornado')
  // Todas caem antes: nenhuma cobre a falta da outra.
  for (const p of caidas) await mudar(tx, 'recebimento', p.id, { arquivado_em: agora().toISOString(), motivo })
  for (const p of caidas) {
    const dela = p.cobranca_id ? await travar(tx, p.cobranca_id) : null
    if (dela && !(await reabrirSemEle(tx, dela, p, politica, oque))) outras.push(`${dela.numero} (${emReais(deReais(p.valor))})`)
    // Na cobrança que não se refaz, o que a parte pagava fica sem dinheiro, também quando o pagamento foi devolvido.
    if (dela) await anotarLacuna(tx, dela, p, r.id_externo)
  }
  return { alvo, coberta, outras, devolvido: somar(partes.filter((x) => x.situacao === 'estornado').map((x) => deReais(x.valor))) }
}

/** A cobrança que não se refaz continua com o que este recebimento pagava, e ele não vale mais: fica anotado, para o próximo aviso do mesmo pagamento não virar crédito em cima disso. */
async function anotarLacuna(tx: Tx, c: L, r: L, id_pagamento: string | null) {
  if (refazBaixa(c as never) || !id_pagamento || !(somar(alocacaoDe(r).map((a) => a.centavos)) + Number(r.extras?.encargos_centavos ?? 0))) return
  await tx`update recebimento set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ ficou_pago: { id: id_pagamento, alocacao: alocacaoDe(r), encargos: Number(r.extras?.encargos_centavos ?? 0) } } as never)} where id = ${r.id}`
  await tx`update cobranca set historico = historico || ${historico(tx, semDinheiro(somar(alocacaoDe(r).map((a) => a.centavos)) + Number(r.extras?.encargos_centavos ?? 0)))} where id = ${c.id}`
}
/** O que este pagamento, quando era marca em dinheiro, deixou como pago em cobrança que não se refaz. */
async function lacunasDe(tx: Tx, cliente_id: string, id_pagamento: string): Promise<Lacuna[]> {
  const rs = await tx`select r.id, r.cobranca_id, c.numero, r.extras->'ficou_pago' as ficou from recebimento r join cobranca c on c.escritorio_id = r.escritorio_id and c.id = r.cobranca_id where r.cliente_id = ${cliente_id} and r.extras->'ficou_pago'->>'id' = ${id_pagamento} order by r.criado_em, r.id for update of r`
  return rs.map((r) => ({ id: r.id, cobranca_id: r.cobranca_id, numero: r.numero, alocacao: r.ficou.alocacao, encargos: Number(r.ficou.encargos) }))
}

/** A pausa mais longa que o Financeiro aceita: dá tempo de uma pessoa olhar, e ela retoma quando quiser. */
const PAUSA_DA_MARCA = 90
const motivoDaMarca = (id_pagamento: string) => `marca em dinheiro sem ordem no provedor (${id_pagamento})`
/** Guarda este aviso de marca no registro dele, e o compara com os contrários do mesmo pagamento que já chegaram. */
async function ordemDosAvisos(tx: Tx, cx: L, a: AvisoPagamento) {
  const marca = a.tipo === 'desfeito' ? 'desfeita' : 'feita'
  await tx`update evento_provedor set marca_de = ${a.id_pagamento}, extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ marca, quando: a.quando ?? null, valor: a.valor_centavos, pago_em: a.pago_em || null })} where id = ${cx.id}`
  const contrarios = await tx`select extras->>'quando' as quando from evento_provedor where marca_de = ${a.id_pagamento} and conexao_id = ${cx.conexao_id} and id <> ${cx.id} and extras->>'marca' <> ${marca}`
  return ordemDaMarca(a.quando, contrarios.map((x) => x.quando as string | null))
}
/** As outras vezes em que marcaram este mesmo pagamento, a mais nova primeiro. */
const outrasMarcas = (tx: Tx, cx: L, a: AvisoPagamento) => tx`select extras->>'quando' as quando, (extras->>'valor')::numeric as valor, extras->>'pago_em' as pago_em, extras->>'incerta' as incerta from evento_provedor where marca_de = ${a.id_pagamento} and conexao_id = ${cx.conexao_id} and id <> ${cx.id} and extras->>'marca' = 'feita' order by extras->>'quando' desc nulls last, criado_em desc, id desc`
/** Já há uma marca com este id. Esta diz outro valor ou outro dia do que a registrada, e é mais nova do que todas? A que ficou em dúvida não chegou a ser registrada. */
async function outraMarca(tx: Tx, cx: L, a: AvisoPagamento, ordem: 'vale' | 'velho' | 'incerta'): Promise<'nao' | 'vale' | 'incerta'> {
  const feitas = await outrasMarcas(tx, cx, a)
  const igual = (x: L) => centavos(x.valor) === a.valor_centavos && (x.pago_em ?? null) === (a.pago_em || null)
  const registrada = feitas.find((x) => !x.incerta)
  if (!registrada || igual(registrada) || ordem === 'velho') return 'nao'
  const entre = ordemDaMarca(a.quando, feitas.map((x) => x.quando as string | null))
  if (entre === 'velho') return 'nao'
  if (entre === 'vale' && ordem === 'vale') return 'vale'
  await tx`update evento_provedor set extras = extras || '{"incerta": true}'::jsonb where id = ${cx.id}`
  return 'incerta'
}

/* ---------- Pausas da régua ---------- */

/** O resumo que a tela mostra em cada cobrança aberta do cliente, refeito das pausas dele. A régua lê as pausas. A contestação não muda aqui: só a resposta da gestão, na API, a encerra. */
async function resumirPausas(tx: Tx, cliente_id: string) {
  await tx`
    update cobranca c set regua_pausada_ate = x.ate, regua_pausa_motivo = x.motivo from (
      select k.escritorio_id, k.id, p.ate, p.motivo from cobranca k left join lateral (
        select v.ate, v.motivo from pausa_regua v where v.escritorio_id = k.escritorio_id and v.cliente_id = k.cliente_id and v.encerrada_em is null and (v.dono = 'contestada' or v.ate >= ${hoje()}) and (v.dono = 'marca' or v.cobranca_id = k.id) order by v.ate desc, v.id limit 1
      ) p on k.situacao in ('emitida','paga_parcial') where k.cliente_id = ${cliente_id} and k.situacao <> 'em_acordo'
    ) x where c.escritorio_id = x.escritorio_id and c.id = x.id and (c.regua_pausada_ate, c.regua_pausa_motivo) is distinct from (x.ate, x.motivo)`
}
/** A pausa gravada só na cobrança é da pessoa: ganha dono antes que outra mexa no resumo. */
async function darDono(tx: Tx, esc: string, cliente_id: string) {
  await tx`
    insert into pausa_regua (escritorio_id, cliente_id, cobranca_id, dono, motivo, ate)
    select ${esc}, c.cliente_id, c.id, 'pessoa', coalesce(c.regua_pausa_motivo, 'sem motivo'), c.regua_pausada_ate from cobranca c
    where c.cliente_id = ${cliente_id} and c.situacao in ('emitida','paga_parcial') and c.regua_pausada_ate is not null
      and not exists (select 1 from pausa_regua p where p.escritorio_id = c.escritorio_id and p.cliente_id = c.cliente_id and p.ate = c.regua_pausada_ate and (p.dono = 'marca' or p.cobranca_id = c.id))
    on conflict do nothing`
}
async function encerrarPausas(tx: Tx, esc: string, cliente_id: string, o: { cobranca_id: string } | { ref: string }, por: string) {
  await darDono(tx, esc, cliente_id)
  await tx`update pausa_regua set encerrada_em = now(), encerrada_por = ${por} where cliente_id = ${cliente_id} and encerrada_em is null and ${'ref' in o ? tx`dono = 'marca' and ref = ${o.ref}` : tx`dono in ('marca','informado') and cobranca_id = ${o.cobranca_id}`}`
  await resumirPausas(tx, cliente_id)
}
/** Não há mais dúvida sobre a marca deste pagamento: sai a pausa dela, e só ela. */
const soltarPelaMarca = (tx: Tx, esc: string, cliente_id: string, id_pagamento: string) => encerrarPausas(tx, esc, cliente_id, { ref: id_pagamento }, 'o provedor disse o que valeu')

/** Marcaram e desmarcaram (ou marcaram duas vezes), e não dá para saber o que veio por último: ninguém deste cliente é cobrado, nem pelo que já esperava aprovação, e uma pessoa confere no painel. */
async function segurarPelaMarca(b: Base, tx: Tx, esc: string, o: { m: L | null; c: L | null; id: string; corpo: string }) {
  const ate = somarDias(hoje(), PAUSA_DA_MARCA)
  if (o.m) {
    await darDono(tx, esc, o.m.cliente_id)
    await tx`insert into pausa_regua (escritorio_id, id, cliente_id, cobranca_id, dono, motivo, ref, ate) values (${esc}, ${novoId('pu')}, ${o.m.cliente_id}, ${o.m.cobranca_id}, 'marca', ${motivoDaMarca(o.id)}, ${o.id}, ${ate})
      on conflict (escritorio_id, dono, cobranca_id, (coalesce(ref, ''))) where encerrada_em is null do update set ate = greatest(pausa_regua.ate, excluded.ate)`
    await resumirPausas(tx, o.m.cliente_id)
    for (const p of await tx`select distinct cobranca_id from passo_regua where cliente_id = ${o.m.cliente_id} and situacao = 'cartao'`) await cancelarCartoes(b, tx, esc, p.cobranca_id, 'O cliente pode já ter pagado: a régua espera alguém conferir no provedor.', 'expirado')
  }
  await avisar(tx, esc, { id: `fin-marca-ordem-${o.m?.id ?? o.id}`, cliente_id: o.m?.cliente_id ?? null, titulo: 'Confira um recebimento em dinheiro no provedor', corpo: `${o.c?.numero ?? 'Uma cobrança'}: ${o.corpo}${o.m ? `, e nenhum lembrete sai para este cliente até ${dataCurta(ate)}` : ''}. Confira no painel: se o dinheiro entrou, dê a baixa manual; se não entrou, retome a régua: ela volta para todas as cobranças dele.`, acao: { modulo: 'financeiro', cobranca_id: o.m?.cobranca_id ?? null } })
}

/** Este registro tem o id do provedor porque alguém o marcou como recebido em dinheiro no painel: o boleto não foi pago. */
const daMarca = (r: L): boolean => !!r.extras?.em_dinheiro
const SEM_PROVEDOR = { id_externo: null, id_fonte: null, e2e_id: null, conexao_id: null, emissao_id: null }
/**
 * O recebimento em dinheiro foi marcado no painel do provedor e depois desmarcado: nenhum dinheiro voltou. O registro que
 * só existia pelo aviso sai (em mês fechado, estornado), e o id fica livre: a mesma cobrança ainda pode ser paga. O que uma
 * pessoa registrou, ou o banco mostrou, tem prova própria: só perde a ligação com o provedor. `por`: quem tira a marca não
 * é o desfazer, é o aviso de que o boleto foi pago (ou pago e devolvido) depois dela.
 */
async function desfazerRecebimento(b: Base, tx: Tx, esc: string, o: { antes: L | null; m: L | null; c: L | null; detalhe: string; valor: Centavos; evento_id: string; por?: 'boleto_pago' | 'boleto_devolvido' | 'outra_marca'; novo?: Centavos }): Promise<{ resultado: string; continua: boolean }> {
  const { antes, m, c } = o
  const nome = c?.numero ?? 'Uma cobrança'
  if (!antes) {
    // Se o pagamento chegar depois do desfazer, ele entra: a gestão já sabe que não valia.
    if (m) await avisar(tx, esc, { id: `fin-desfeito-${m.id}`, cliente_id: m.cliente_id, prioridade: 'normal', titulo: 'Recebimento em dinheiro desfeito no provedor', corpo: `${nome}: desmarcaram no painel do provedor um recebimento em dinheiro que não estava aqui. Nada mudou.`, acao: { modulo: 'financeiro', cobranca_id: m.cobranca_id } })
    return { resultado: `${o.detalhe}: não havia pagamento, nada guardado`, continua: false }
  }
  if (!daMarca(antes)) {
    // O que está aqui é o boleto pago, e não a marca: os avisos chegaram trocados.
    await avisar(tx, esc, { id: `fin-desfeito-${antes.id}`, cliente_id: antes.cliente_id ?? m?.cliente_id ?? null, prioridade: 'normal', titulo: 'Recebimento em dinheiro desfeito no provedor', corpo: `${nome}: desmarcaram no painel do provedor um recebimento em dinheiro. O pagamento de ${emReais(deReais(antes.valor))} que está aqui foi feito pelo boleto ou Pix, e nada mudou.`, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
    return { resultado: `${o.detalhe}: o pagamento daqui não é o em dinheiro, nada mudou`, continua: true }
  }
  const valor = emReais(deReais(antes.valor))
  const fica = antes.origem !== 'webhook' || !!antes.lancamento_id || antes.situacao === 'estornado'
  const extras = { ...(antes.extras ?? {}), em_dinheiro: undefined, id_desfeito: antes.id_externo }
  let corpo: string
  let volta: Volta = { voltou: true }
  // "São dois", dito sobre a marca, pôs a origem de outras baixas em `fora`. Sem ela, não se sabe por onde entraram. Se o extrato mostrou este dinheiro, a resposta continua valendo.
  if (antes.origem !== 'webhook' || !antes.lancamento_id) await soltarOrigens(tx, antes)
  if (fica) {
    volta = await voltarAoQueEra(b, tx, esc, antes, extras)
    corpo = antes.situacao === 'estornado' ? `${nome}: desmarcaram no painel do provedor o recebimento em dinheiro de ${valor}, que já estava estornado aqui.` : `${nome}: desmarcaram no painel do provedor o recebimento em dinheiro de ${valor}. ${antes.lancamento_id ? 'O extrato mostra este dinheiro' : 'A baixa manual tem o comprovante dela'}, e ela continua valendo. Se o dinheiro não entrou, estorne a baixa.`
  } else {
    const [f] = await tx`select public.mes_financeiro_fechado(${esc}, ${antes.competencia_caixa}) as fechado`
    const motivo = `Recebimento em dinheiro desfeito no provedor (${o.detalhe})`
    // O crédito que ele tinha criado, e que já voltou ao cliente, saiu do caixa de verdade: nada entrou para cobrir, e a gestão lê quanto.
    const [saiu] = await tx`select coalesce(sum(round(valor * 100)), 0)::int as c from recebimento where parte_de = ${antes.id} and situacao = 'estornado' and arquivado_em is null`
    volta = { voltou: true, passou: saiu!.c }
    await mudar(tx, 'recebimento', antes.id, f?.fechado ? { ...SEM_PROVEDOR, situacao: 'estornado', estornado_em: hoje(), motivo, extras } : { arquivado_em: agora().toISOString(), motivo })
    const { alvo, coberta, outras } = await derrubar(tx, antes, encargosDe((await tx`select juros_mes, multa from politica_financeira where arquivado_em is null limit 1`)[0]), motivo, 'desfeito')
    corpo = `${nome}: desmarcaram no painel do provedor o recebimento em dinheiro de ${valor}, e ele deixou de contar${f?.fechado ? ', neste mês, porque o dele já fechou' : ''}. ${!alvo ? '' : coberta ? 'Outro pagamento da cobrança ficou no lugar.' : refazBaixa(alvo as never) ? 'A cobrança está em aberto de novo.' : `${alvo.numero} já saiu do contas a receber.`}${outras.length ? ` O que tinha sobrado dele pagava ${outras.join(' e ')}: confira.` : ''}`.trim()
  }
  if (m) await reviver(b, tx, esc, m.id)
  const { voltou } = volta
  if (o.por === 'outra_marca') corpo = `${nome}: no painel do provedor trocaram o recebimento em dinheiro de ${valor} por outro, de ${emReais(o.novo ?? 0)}. ${fica ? 'O que já estava registrado continua, sem a ligação com o provedor, e a marca nova espera resposta.' : 'O de antes saiu, e vale o último.'}`
  else if (o.por) corpo = `${nome}: havia aqui um recebimento em dinheiro de ${valor}, marcado no painel do provedor, e o provedor avisou que o boleto foi ${o.por === 'boleto_pago' ? 'pago' : 'pago e devolvido'}. ${fica ? 'O que já estava registrado continua, sem a ligação com o provedor.' : 'A marca saiu, e vale o boleto.'}`
  // Sem outro aviso a caminho, o que uma cobrança já fora do contas a receber tem como pago ficou sem dinheiro: a gestão lê quanto.
  const faltam = o.por === 'boleto_pago' || o.por === 'outra_marca' ? [] : await lacunasDe(tx, antes.cliente_id ?? m?.cliente_id, antes.id_externo)
  if (faltam.length) corpo += ` Sobre ${[...new Set(faltam.map((x) => x.numero))].join(' e ')}:${textoDaFalta(somar(faltam.map((x) => somar(x.alocacao.map((a) => a.centavos)) + x.encargos)))}`
  if (!voltou) corpo += ` O valor da baixa tinha mudado com a marca, e não deu para voltar ao de antes: o mês fechou, a cobrança já tem outra no lugar, ou o crédito dela já foi usado. ${faltam.length ? 'Fora isso, nada' : 'Nada'} mudou. Se o valor está errado, estorne a baixa e lance de novo.`
  if (volta.retido) corpo += ` ${emReais(volta.retido)} de crédito só existiam pela marca: ficam retidos, e não abatem cobrança nem voltam ao cliente até a gestão dizer se entraram.`
  if (volta.passou) corpo += ` Atenção: voltaram ao cliente ${emReais(volta.passou)} a mais do que entrou, e o caixa mostra essa diferença: decida como cobrar.`
  if (volta.ficou) corpo += ` Do que entrou, ${emReais(volta.ficou)} não voltaram ao cliente: são crédito dele, para abater ou devolver.`
  if (volta.usado) corpo += ` Atenção: ${emReais(volta.usado)} que só existiam pela marca já pagaram cobrança ou voltaram ao cliente. Confira se entraram: se não, decida como acertar.`
  await avisar(tx, esc, { id: `fin-${o.por === 'outra_marca' ? 'outra-marca' : o.por ? 'marca' : 'desfeito'}-${antes.id}${voltou && o.por !== 'outra_marca' ? '' : `-${o.evento_id}`}`, cliente_id: antes.cliente_id ?? m?.cliente_id ?? null, titulo: o.por === 'outra_marca' ? 'Recebimento em dinheiro marcado de novo no provedor' : o.por ? 'O boleto marcado em dinheiro foi pago' : 'Recebimento em dinheiro desfeito no provedor', corpo, acao: { modulo: 'financeiro', recebimento_id: antes.id } })
  await evento(b, tx, esc, { nome: 'recebimento.desfazer', ferramenta: 'cobranca.ajustar', cliente_id: antes.cliente_id ?? null, resultado_ref: antes.id, texto: `${nome}: ${o.por === 'outra_marca' ? 'veio outra marca, e saiu a de antes,' : o.por ? 'o boleto foi pago, e saiu a marca' : 'o provedor desfez o recebimento'} em dinheiro de ${valor}${fica ? ', e o registro daqui continua' : ''}`, argumentos_resumo: { valor_centavos: deReais(antes.valor), continua: fica } })
  return { resultado: fica ? 'recebimento desfeito: o registro continua, sem o id' : 'recebimento desfeito', continua: fica }
}
/** `retido`: o crédito que só a marca tinha criado e ainda está livre; `usado`: o que dele já pagou cobrança ou voltou ao cliente. */
type Volta = { voltou: boolean; retido?: Centavos; usado?: Centavos; /** Já devolvida: quanto voltou ao cliente além do que entrou. */ passou?: Centavos; /** Já devolvida: quanto do que entrou não voltou, e virou crédito. */ ficou?: Centavos }
/** O retido desta baixa e dos créditos separados dela passa a ser `total`, no que ainda está livre. Devolve o que já não estava. */
async function acertarRetido(tx: Tx, id: string, total: Centavos): Promise<Centavos> {
  const rs = await tx`select * from recebimento where (id = ${id} or (parte_de = ${id} and situacao = 'nao_localizado')) and arquivado_em is null order by parte_de nulls first, criado_em, id for update`
  const { retido, resta } = repartirRetido(total, rs)
  for (const x of retido) if (deReais(rs.find((r) => r.id === x.id)!.credito_retido) !== x.centavos) await mudar(tx, 'recebimento', x.id, { credito_retido: paraReais(x.centavos) })
  return resta
}
/** O que só a marca somou a esta baixa, e ainda está livre, fica à espera da gestão. */
async function reter(tx: Tx, r: L, so_da_marca: Centavos): Promise<Volta> {
  const total = Math.max(0, so_da_marca)
  const usado = await acertarRetido(tx, r.id, total)
  return total ? { voltou: false, retido: total - usado, usado } : { voltou: false }
}
/** Com a marca sai o que ela cobria em cobrança já fora do contas a receber, e a falta volta a ficar anotada. Devolve a baixa sem isso; o valor se grava uma vez só, ao soltá-la. */
async function semOQueCobriu(tx: Tx, r: L): Promise<L> {
  const partes = await tx`select * from recebimento where parte_de = ${r.id} and arquivado_em is null and situacao = 'confirmado' and extras ? 'cobriu_antes' order by criado_em, id for update`
  if (!partes.length) return r
  for (const p of partes) {
    await mudar(tx, 'recebimento', p.id, { arquivado_em: agora().toISOString(), motivo: 'A marca em dinheiro foi desfeita no provedor' })
    await anotarLacuna(tx, (await travar(tx, p.cobranca_id))!, p, r.id_externo)
  }
  return { ...r, valor: paraReais(deReais(r.valor) - somar(partes.map((p) => deReais(p.valor)))) }
}
/** A baixa que uma pessoa juntou à marca volta ao valor e à origem que ela tinha escrito, se o mês e o que sobrou dela ainda deixam. */
async function voltarAoQueEra(b: Base, tx: Tx, esc: string, ligada: L, extras: L): Promise<Volta> {
  const [f] = await tx`select public.mes_financeiro_fechado(${esc}, ${ligada.competencia_caixa}) as fechado`
  const r = f?.fechado ? ligada : await semOQueCobriu(tx, ligada)
  const era: L = comoEra<L>({ ...r, extras })
  // Renegociada, substituída ou dada por perdida, a cobrança não se refaz: solta, a baixa viraria crédito e contaria duas vezes.
  const [dela] = r.cobranca_id ? await tx`select situacao, sucessora_id from cobranca where id = ${r.cobranca_id} for update` : []
  const refazer = (!r.cobranca_id || (!!dela && refazBaixa(dela as never))) && (r.situacao === 'confirmado' || r.situacao === 'nao_localizado') && deReais(era.valor) !== deReais(r.valor) && !f?.fechado && !(await tx`select 1 from recebimento where parte_de = ${r.id} and arquivado_em is null and situacao <> 'nao_localizado' and (situacao = 'estornado' or lancamento_id is not null or cobranca_id is distinct from ${r.cobranca_id}) limit 1`).length
  if (!refazer) {
    const mudou = deReais(era.valor) !== deReais(r.valor)
    // Já devolvida, antes da resposta ou depois: o que entrou volta a ser o que a pessoa escreveu, o crédito que a resposta criou sai, e o que voltou ao cliente fica como foi.
    const devolvida = mudou && r.situacao === 'estornado' && !f?.fechado ? await semOCreditoDaResposta(tx, r) : false
    const saiu = deReais(ligada.valor_estornado ?? ligada.valor)
    // A sobra dela já foi usada, mas a de antes da marca cobre o que se usou: só o que a marca somou sai.
    const excedente = mudou && r.situacao === 'confirmado' && era.situacao === 'confirmado' && !f?.fechado ? await sobraDeAntes(tx, r, era) : null
    if (mudou && !devolvida && excedente === null) {
      // Não dá para voltar: valor, sobra, o que ela paga e a resposta ficam como estão. Sai só a ligação com o provedor, e a origem que a marca tinha dito.
      await mudar(tx, 'recebimento', r.id, { ...SEM_PROVEDOR, valor: r.valor, entrou_por: era.entrou_por, extras })
      return reter(tx, r, deReais(r.valor) - deReais(era.valor))
    }
    // No mesmo valor, o que ela paga é o de agora: outro pagamento pode ter caído depois da resposta.
    const paga = mudou ? {} : { alocacao: r.extras?.alocacao, encargos_centavos: r.extras?.encargos_centavos }
    await mudar(tx, 'recebimento', r.id, { ...SEM_PROVEDOR, entrou_por: era.entrou_por, extras: { ...era.extras, ...paga }, ...(devolvida ? { valor: era.valor, tarifa: era.tarifa, valor_estornado: era.situacao === 'estornado' ? era.valor_estornado : saiu === deReais(era.valor) ? null : paraReais(saiu) } : excedente !== null ? { valor: era.valor, tarifa: era.tarifa, excedente: paraReais(excedente) } : { valor: r.valor }) })
    await acertarRetido(tx, r.id, deReais(era.credito_retido))
    if (!devolvida) return { voltou: true }
    const [agora_] = await tx`select * from recebimento where id = ${r.id}`
    const resto = restoDaDevolvida(agora_, await tx`select valor from recebimento where parte_de = ${r.id} and arquivado_em is null`)
    if (resto) {
      await inserir(tx, esc, 'recebimento', [parteLivre(novoId('rc'), agora_, (r.cobranca_id ?? r.sugestao_cobranca_id ?? null) as string | null, resto)])
      await nasceuCredito(b, tx, esc, r.cliente_id)
    }
    const [x] = await tx`select coalesce(sum(round(coalesce(valor_estornado, valor) * 100)), 0)::int as saiu from recebimento where (id = ${r.id} or parte_de = ${r.id}) and situacao = 'estornado' and arquivado_em is null`
    return { voltou: true, passou: Math.max(0, x!.saiu - deReais(era.valor)), ficou: resto }
  }
  const [pol] = await tx`select juros_mes, multa, nfse from politica_financeira where arquivado_em is null limit 1`
  // Ela inteira sai, e volta como era: a sobra de agora não pode cobrir o que cai.
  await mudar(tx, 'recebimento', r.id, { excedente: 0, credito_retido: 0 })
  const { alvo } = await derrubar(tx, r, encargosDe(pol), 'A marca em dinheiro foi desfeita no provedor', 'refeito')
  const solto = { ...SEM_PROVEDOR, valor: era.valor, tarifa: era.tarifa, entrou_por: era.entrou_por, situacao: 'nao_localizado', cobranca_id: null, sugestao_cobranca_id: alvo?.id ?? era.sugestao_cobranca_id ?? r.sugestao_cobranca_id ?? null, excedente: 0, credito_retido: era.credito_retido ?? 0, parcela_id: null, extras: { ...era.extras, alocacao: undefined, encargos_centavos: undefined } }
  await mudar(tx, 'recebimento', r.id, solto)
  const c = alvo ? await travar(tx, alvo.id) : null
  const plano = c && aceitaPagamento(c as { situacao: string }) ? planejarBaixa({ parcelas: c.parcelas, parcela_id: era.parcela_id, acordo: c.acordo, valor: deReais(era.valor), pago_em: dia(r.pago_em), politica: encargosDe(pol), encargos_da_via: 0 }) : null
  if (!plano || !c) return { voltou: true }
  await mudar(tx, 'recebimento', r.id, recebimentoUsado(solto, c.id, plano))
  await aplicarNaCobranca(b, tx, esc, c, plano, { pago_em: r.pago_em, texto: `Desfeita a marca em dinheiro no provedor: a baixa volta a ${emReais(deReais(era.valor))}`, nfse: pol?.nfse })
  return { voltou: true }
}
/** O que sobra da baixa no valor de antes, se ela paga na cobrança o mesmo que pagava e o que já se usou da sobra cabe nela. Senão, nulo, e nada muda. */
async function sobraDeAntes(tx: Tx, r: L, era: L): Promise<Centavos | null> {
  const paga = (x: L) => JSON.stringify([x.cobranca_id, alocacaoDe(x).map((a) => [a.parcela_id, a.centavos]), Number(x.extras?.encargos_centavos ?? 0)])
  if (paga(r) !== paga(era)) return null
  const partes = await tx`select id, valor, situacao from recebimento where parte_de = ${r.id} and arquivado_em is null order by criado_em, id for update`
  // Sobre o que ela paga, e não sobre a sobra: numa cobrança que não se refaz, um aviso de antes pode ter diminuído só o valor.
  const x = ajustarPartes(deReais(era.valor) - somar(alocacaoDe(r).map((a) => a.centavos)) - Number(r.extras?.encargos_centavos ?? 0), partes.map((p) => ({ id: p.id, valor: deReais(p.valor), livre: p.situacao === 'nao_localizado' })))
  if (x.falta) return null
  for (const p of x.mudar) await mudar(tx, 'recebimento', p.id, p.valor ? { valor: paraReais(p.valor) } : { arquivado_em: agora().toISOString(), motivo: 'A marca em dinheiro foi desfeita no provedor' })
  return x.excedente
}
/** O crédito que nasceu ao juntar a marca a uma baixa já devolvida. Se ele já pagou outra cobrança, ou a dela não se refaz mais, nada muda. O que já voltou ao cliente saiu mesmo, e fica: a gestão lê quanto passou do que entrou. */
async function semOCreditoDaResposta(tx: Tx, r: L): Promise<boolean> {
  const dela = (r.cobranca_id ?? r.sugestao_cobranca_id) as string | null
  const partes = partesDaResposta(r, await tx<L[]>`select * from recebimento where parte_de = ${r.id} and arquivado_em is null and situacao <> 'estornado' order by criado_em, id for update`)
  const usadas = partes.filter((p) => p.cobranca_id)
  if (usadas.some((p) => p.cobranca_id !== dela) || partes.some((p) => p.lancamento_id)) return false
  const c = usadas.length ? await travar(tx, dela!) : null
  if (usadas.length && (!c || !refazBaixa(c as never))) return false
  const motivo = 'A marca em dinheiro foi desfeita no provedor'
  for (const p of partes) await mudar(tx, 'recebimento', p.id, { arquivado_em: agora().toISOString(), motivo })
  const politica = encargosDe((await tx`select juros_mes, multa from politica_financeira where arquivado_em is null limit 1`)[0])
  for (const p of usadas) await reabrirSemEle(tx, (await travar(tx, dela!))!, p, politica, 'desfeito')
  return true
}
/** As baixas cuja origem a resposta sobre a marca mudou voltam a não dizer por onde entraram. As respostas dadas antes de "mesmo" estão no registro do aviso, arquivado. */
async function soltarOrigens(tx: Tx, marca: L) {
  const aviso = (marca.extras?.respondido as { aviso?: string } | undefined)?.aviso
  const [guardado] = aviso ? await tx`select extras from recebimento where id = ${aviso}` : []
  const ids = [marca.extras, guardado?.extras].flatMap((x) => ((x as { origens?: string[] } | null | undefined)?.origens ?? []))
  if (ids.length) await tx`update recebimento set entrou_por = null where id = any(${ids}) and entrou_por = 'fora' and id_externo is null and arquivado_em is null`
}
/** O boleto que tinha sido dado por pago volta a valer no provedor: vale aqui também, se ainda há o que receber por ele; se não, é cancelado lá. */
async function reviver(b: Base, tx: Tx, esc: string, emissao_id: string) {
  const [v] = await tx`
    update emissao_cobranca e set erro = null, erro_codigo = null, situacao = case when exists (select 1 from parcela p join cobranca c on c.escritorio_id = p.escritorio_id and c.id = p.cobranca_id where p.escritorio_id = e.escritorio_id and p.id = e.parcela_id and p.situacao = 'aberta' and round((p.valor - coalesce(p.valor_pago, 0)) * 100) >= e.valor_centavos - coalesce((e.extras->>'encargos_centavos')::numeric, 0) and c.sucessora_id is null and c.situacao in ('emitida','paga_parcial','em_acordo'))
      and not exists (select 1 from emissao_cobranca x where x.escritorio_id = e.escritorio_id and x.parcela_id = e.parcela_id and x.id <> e.id and x.situacao in ('pendente','emitindo','em_duvida','emitida')) then 'emitida' else 'cancelar' end
    where e.id = ${emissao_id} and (e.situacao = 'paga' or e.erro_codigo = 'ESTORNADA') returning e.situacao`
  if (v?.situacao === 'cancelar') await enfileirar(b.boss, tx, FILAS_FIN.emitir, { escritorio_id: esc, emissao_id })
}

/** O pagamento `r` não vale mais nesta cobrança. Devolve se outro pagamento de pé cobre o que ele cobria. */
async function reabrirSemEle(tx: Tx, alvo: L, r: L, politica: { juros_mes: number; multa: number }, oque = 'estornado'): Promise<boolean> {
  if (!refazBaixa(alvo as never)) return false
  const alocacao = alocacaoDe(r).map((x) => ({ ...x, parcela_id: x.parcela_id ?? alvo.parcelas[0]?.id ?? null }))
  // Outro pagamento desta cobrança continua de pé: o que ele tinha a mais cobre a parcela antes de ela reabrir.
  const rs = await tx`select * from recebimento where cliente_id = ${alvo.cliente_id} and (cobranca_id = ${alvo.id} or sugestao_cobranca_id = ${alvo.id}) and arquivado_em is null order by pago_em, id for update`
  const pl = estornarComOutros({ parcelas: alvo.parcelas, alocacao, acordo: alvo.acordo, outros: outrosPagamentos(rs, alvo.id, r.id), politica })
  for (const u of pl.usados) await mudar(tx, 'recebimento', u.id, recebimentoUsado(rs.find((x) => x.id === u.id)!, alvo.id, { ...u, excedente: u.excedente + retidoDe(rs.find((x) => x.id === u.id)!) }))
  for (const p of pl.parcelas) if (p.id) await mudar(tx, 'parcela', p.id, { valor_pago: paraReais(p.pago), situacao: p.situacao })
  const texto = `Pagamento de ${emReais(deReais(r.valor))} ${oque} no provedor${pl.usados.length ? ': outro pagamento desta cobrança ficou no lugar' : ''}`
  await tx`update cobranca set situacao = ${pl.situacao}, valor_pago = ${paraReais(pl.pago_total)}, paga_em = ${pl.situacao === 'paga' ? alvo.paga_em : null}, historico = historico || ${historico(tx, texto)} where id = ${alvo.id}`
  await resumirPausas(tx, alvo.cliente_id)
  const coberta = !pl.parcelas.some((p) => p.situacao === 'aberta' && alocacao.some((x) => x.parcela_id === p.id))
  if (pl.situacao !== 'paga') await tx`update despesa_adiantada set situacao = 'na_fatura' where cobranca_id = ${alvo.id} and situacao = 'reembolsada'`
  if (!coberta) await tx`update emissao_cobranca set situacao = 'falhou', erro_codigo = 'ESTORNADA', erro = 'O pagamento foi estornado: emita a 2ª via para cobrar de novo.' where id = ${r.emissao_id ?? ''} and situacao = 'paga'`
  return coberta
}

/** Esta cobrança e as que vieram no lugar dela: a última é a que vale (a antiga trava primeiro, como nas operações). */
async function seguir(tx: Tx, c: L | null): Promise<L[]> {
  const fila = c ? [c] : []
  for (let i = 0; fila.at(-1)?.sucessora_id && i < 20; i++) {
    const x = await travar(tx, fila.at(-1)!.sucessora_id)
    if (!x) break
    fila.push(x)
  }
  return fila
}

async function travar(tx: Tx, cobranca_id: string) {
  const [c] = await tx`select c.*, k.nome as cliente_nome from cobranca c left join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id where c.id = ${cobranca_id} for update of c`
  if (!c) return null
  const ps = await tx`select * from parcela where cobranca_id = ${cobranca_id} order by numero for update`
  const parcelas = ps.length ? ps.map(paraParcela) : [{ id: null, numero: 1, vencimento: dia(c.vencimento), valor: deReais(c.valor), pago: deReais(c.valor_pago), situacao: c.situacao === 'paga' ? 'paga' : 'aberta' }]
  return { ...c, parcelas, acordo: ehAcordo(c as never) } as L
}

/** A baixa do worker: o mesmo plano da baixa manual (`planejarBaixa`), aplicado em SQL. */
async function receber(b: Base, tx: Tx, esc: string, o: { /** O recebimento que pode ser este: pergunta, sem procurar outro. */ perguntar?: string; em_dinheiro: boolean; recebimento: L; cobranca: L | null; fila: L[]; parcela_id: string | null; valor: Centavos; emissao_id: string | null }): Promise<string> {
  const { cobranca: c } = o
  const marca = o.em_dinheiro ? { em_dinheiro: true } : {}
  const [pol] = await tx`select juros_mes, multa, nfse from politica_financeira where arquivado_em is null limit 1`
  const [via] = o.emissao_id ? await tx`select cobranca_id, parcela_id, extras from emissao_cobranca where id = ${o.emissao_id}` : []
  // Uma cobrança que já saiu do contas a receber tem como pago o que a marca deste pagamento pagava: isso se cobre primeiro, e só entra a diferença.
  const antigas = cobrirLacunas(o.valor, via && c ? await lacunasDe(tx, c.cliente_id, o.recebimento.id_externo) : [])
  const plano = c && aceitaPagamento(c as { situacao: string }) ? planejarBaixa({ parcelas: c.parcelas, parcela_id: o.parcela_id, acordo: c.acordo, valor: antigas.resto, pago_em: dia(o.recebimento.pago_em), politica: encargosDe(pol), encargos_da_via: Number(via?.extras?.encargos_centavos ?? 0) }) : null
  // A via paga encerra, haja ou não cobrança em aberto: não se cancela no provedor o que já foi pago.
  if (o.emissao_id) await tx`update emissao_cobranca set situacao = 'paga' where id = ${o.emissao_id} and situacao in ('emitida','emitindo','em_duvida','cancelar')`
  // Uma pessoa já tinha dado baixa: por onde ela disse que o dinheiro entrou decide se este aviso é ele ou outro.
  const manuais = o.perguntar ? await tx`select * from recebimento where id = ${o.perguntar} for update` : via ? await tx`select *, (select l.descricao_extrato from lancamento l where l.escritorio_id = recebimento.escritorio_id and l.id = recebimento.lancamento_id) as no_extrato from recebimento where ((cobranca_id = any(${o.fila.map((x) => x.id as string)}) and situacao = 'confirmado')
    or (cliente_id = ${c?.cliente_id ?? null} and extras->>'veio_de' = any(${o.fila.map((x) => x.id as string)}) and situacao = 'confirmado' and entrou_por is distinct from 'fora')
    or (sugestao_cobranca_id = any(${o.fila.map((x) => x.id as string)}) and situacao = 'nao_localizado' and entrou_por is distinct from 'fora')
    or ((cobranca_id = any(${o.fila.map((x) => x.id as string)}) or sugestao_cobranca_id = any(${o.fila.map((x) => x.id as string)}) or (cliente_id = ${c?.cliente_id ?? null} and extras->>'veio_de' = any(${o.fila.map((x) => x.id as string)}))) and situacao = 'estornado' and entrou_por is distinct from 'fora')) and origem in ('manual','conciliacao') and id_externo is null and parte_de is null and arquivado_em is null order by criado_em, id for update` : []
  const [k] = manuais.some((r) => !r.entrou_por && r.no_extrato) ? await tx`select nome, documento from cliente where id = ${c!.cliente_id}` : []
  const titular = k ? { cliente_nome: String(k.nome), documento: normalizarDocumento(k.documento) } : null
  const e = o.perguntar ? { e: 'perguntar' as const, id: o.perguntar } : via ? deQuemEOAviso({ manuais: manuais.map((r) => paraManual(r, titular)), cobranca_id: via.cobranca_id, parcela_id: via.parcela_id, valor: antigas.resto, liquido: antigas.resto - deReais(o.recebimento.tarifa), pago_em: dia(o.recebimento.pago_em), em_dinheiro: o.em_dinheiro }) : { e: 'novo' as const }
  // Se o que passa disso pode ser uma baixa já feita, uma pessoa responde antes, e o que falta se cobre com a resposta: o dinheiro do provedor conta inteiro, ou espera inteiro.
  if (antigas.cobre.length && (e.e === 'novo' || !antigas.resto)) return cobrirAntes(b, tx, esc, { ...o, c: c!, plano: e.e === 'novo' ? plano : null, antigas, nfse: pol?.nfse })
  if (e.e !== 'novo') {
    const manual = manuais.find((r) => r.id === e.id)!
    const devolvida = manual.situacao === 'estornado'
    const dela = o.fila.find((x) => x.id === (manual.cobranca_id ?? manual.sugestao_cobranca_id)) ?? c!
    const impede = e.e === 'mesmo' && !antigas.cobre.length ? await confirmarManual(b, tx, esc, { manual, cobranca: dela, via: via!, recebimento: o.recebimento, valor: o.valor, pol }) : null
    if (e.e === 'mesmo' && !antigas.cobre.length && !impede) return `${dela.numero}: é a baixa manual`
    await inserir(tx, esc, 'recebimento', [{ ...o.recebimento, cobranca_id: null, situacao: 'nao_localizado', sugestao_cobranca_id: c!.id, talvez_igual_a: manual.id, extras: { ...marca, duvida_desde: hoje() } }])
    // O que a régua já tinha pedido espera a resposta; o passo volta depois, se ainda houver o que cobrar.
    await cancelarCartoes(b, tx, esc, c!.id, 'Entrou um pagamento que espera resposta.', 'expirado')
    await avisar(tx, esc, { id: `fin-duvida-${o.recebimento.id}`, cliente_id: c!.cliente_id, titulo: devolvida ? 'É o pagamento que já foi devolvido?' : 'É o mesmo pagamento ou são dois?', corpo: impede ?? (devolvida ? perguntaDoDevolvido(c!.numero, o.valor, dia(o.recebimento.pago_em), manual) : `${c!.numero}: o provedor avisou ${emReais(o.valor)} pagos em ${dataCurta(dia(o.recebimento.pago_em))}, e há uma baixa manual de ${emReais(deReais(manual.valor))} de ${dataCurta(dia(manual.pago_em))}. Responda se é o mesmo dinheiro: até lá, ele não conta no caixa, e o mês não fecha.${antigas.cobre.length ? ` Dele, ${emReais(o.valor - antigas.resto)} são o que ${[...new Set(antigas.cobre.map((x) => x.numero))].join(' e ')} já tinha como pago, com qualquer resposta.` : ''}`), acao: { modulo: 'financeiro', recebimento_id: o.recebimento.id } })
    await evento(b, tx, esc, { nome: 'recebimento.em_duvida', ferramenta: 'recebimento.baixar', cliente_id: c!.cliente_id, resultado_ref: o.recebimento.id, texto: `${c!.numero}: o provedor avisou ${emReais(o.valor)}, que pode ser ${devolvida ? 'o pagamento já devolvido ao cliente' : 'a baixa manual já feita'}: uma pessoa responde`, argumentos_resumo: { valor_centavos: o.valor, baixa_manual: manual.id } })
    return 'pode ser a baixa manual: foi para uma pessoa'
  }
  if (!plano || !c) {
    // A pessoa disse que a baixa deste valor entrou por fora. Se a origem foi declarada errada, devolver este seria devolver o que não entrou.
    const [porFora] = c ? await tx`select valor, pago_em from recebimento where cobranca_id = any(${o.fila.map((x) => x.id as string)}) and situacao = 'confirmado' and entrou_por = 'fora' and id_externo is null and parte_de is null and arquivado_em is null and valor in (${paraReais(o.valor)}, ${paraReais(o.valor - deReais(o.recebimento.tarifa))}) order by abs(pago_em - ${dia(o.recebimento.pago_em)}::date), id limit 1` : []
    await inserir(tx, esc, 'recebimento', [{ ...o.recebimento, cobranca_id: null, situacao: 'nao_localizado', sugestao_cobranca_id: c?.id ?? null, extras: marca }])
    await nasceuCredito(b, tx, esc, o.recebimento.cliente_id)
    await avisar(tx, esc, { id: `fin-solto-${o.recebimento.id}`, cliente_id: c?.cliente_id ?? null, titulo: c ? 'Outro pagamento da mesma cobrança' : 'Recebimento sem cobrança', corpo: c ? `Entrou ${emReais(o.valor)} para ${c.numero}, que está ${String(c.situacao).replaceAll('_', ' ')}. É crédito do cliente: devolva ou abata em outra cobrança.${porFora ? ` Antes, confira: a baixa de ${emReais(deReais(porFora.valor))} de ${dataCurta(dia(porFora.pago_em))} foi dita por fora do provedor. Se ela era este boleto, estorne a baixa de ${dataCurta(dia(porFora.pago_em))}, e não devolva este dinheiro.` : ''}` : `Entrou ${emReais(o.valor)} sem cobrança correspondente.`, acao: { modulo: 'financeiro', recebimento_id: o.recebimento.id } })
    await evento(b, tx, esc, { nome: 'recebimento.nao_localizado', ferramenta: 'recebimento.baixar', cliente_id: c?.cliente_id ?? null, resultado_ref: o.recebimento.id, texto: `Entrou ${emReais(o.valor)} sem cobrança em aberto: foi para uma pessoa` })
    return 'recebimento sem cobrança em aberto'
  }
  await inserir(tx, esc, 'recebimento', [{ ...o.recebimento, cobranca_id: c.id, parcela_id: plano.alocacao[0]?.parcela_id ?? null, situacao: 'confirmado', excedente: paraReais(plano.excedente), extras: { ...marca, alocacao: plano.alocacao, encargos_centavos: plano.encargos, ...(plano.encargos_faltando ? { encargos_faltando_centavos: plano.encargos_faltando } : {}) } }])
  const paga = plano.situacao === 'paga'
  const texto = `Recebido ${emReais(o.valor)} (${o.recebimento.meio}): ${paga ? 'paga' : plano.situacao === 'em_acordo' ? 'parcela do acordo' : 'paga em parte'}${plano.excedente ? `, ${emReais(plano.excedente)} a mais` : ''}`
  await aplicarNaCobranca(b, tx, esc, c, plano, { pago_em: o.recebimento.pago_em, texto, nfse: pol?.nfse })
  if (plano.excedente > 0) await nasceuCredito(b, tx, esc, c.cliente_id)
  if (plano.excedente > 0) await avisar(tx, esc, { id: `fin-excedente-${o.recebimento.id}`, cliente_id: c.cliente_id, titulo: 'Pagamento a mais', corpo: `${c.numero} recebeu ${emReais(plano.excedente)} além do devido: devolva ou abata na próxima.`, acao: { modulo: 'financeiro', recebimento_id: o.recebimento.id } })
  // A 2ª via já traz os encargos até a data dela, e o provedor não soma outros. Paga depois, falta a diferença: quem decide cobrar é uma pessoa.
  if (plano.encargos_faltando > 0 && via?.extras?.sem_encargos) await avisar(tx, esc, { id: `fin-encargos-${o.recebimento.id}`, cliente_id: c.cliente_id, prioridade: 'normal', titulo: '2ª via paga depois da data dela', corpo: `${c.numero} foi quitada, e faltaram ${emReais(plano.encargos_faltando)} de multa e juros até ${dataCurta(dia(o.recebimento.pago_em))}. Se for cobrar, faça uma cobrança avulsa.`, acao: { modulo: 'financeiro', recebimento_id: o.recebimento.id } })
  await evento(b, tx, esc, { nome: 'recebimento.confirmar', ferramenta: 'recebimento.baixar', cliente_id: c.cliente_id, resultado_ref: o.recebimento.id, texto: `${c.numero}: ${texto.charAt(0).toLowerCase()}${texto.slice(1)}`, argumentos_resumo: { valor_centavos: o.valor, principal_centavos: plano.principal, encargos_centavos: plano.encargos, excedente_centavos: plano.excedente } })
  return `${c.numero}: ${plano.situacao}`
}

/**
 * O pagamento cobre o que cobranças já fora do contas a receber tinham como pago, sem mexer nelas, e o resto segue o caminho de
 * sempre. O dinheiro é um só: o que paga mais de uma cobrança se divide em partes dele.
 */
async function cobrirAntes(b: Base, tx: Tx, esc: string, o: { recebimento: L; em_dinheiro: boolean; valor: Centavos; c: L; plano: PlanoBaixa | null; antigas: ReturnType<typeof cobrirLacunas>; nfse?: { envio?: string } | null }): Promise<string> {
  const { c, plano, recebimento: r, antigas } = o
  const cobertas = antigas.cobre.filter((x) => x.centavos > 0)
  const [primeira, ...outras] = plano ? [null, ...cobertas] : cobertas
  const livre = plano ? plano.excedente : antigas.resto
  await inserir(tx, esc, 'recebimento', [{ ...r, situacao: 'confirmado', cobranca_id: primeira?.cobranca_id ?? c.id, parcela_id: (primeira ?? plano)!.alocacao[0]?.parcela_id ?? null, excedente: paraReais(livre), extras: { ...(o.em_dinheiro ? { em_dinheiro: true } : {}), alocacao: (primeira ?? plano)!.alocacao, encargos_centavos: (primeira ?? plano)!.encargos } }])
  if (outras.length) await inserir(tx, esc, 'recebimento', outras.map((x) => ({ id: novoId('rc'), parte_de: r.id, cobranca_id: x!.cobranca_id, cliente_id: r.cliente_id, valor: paraReais(x!.centavos), moeda: 'BRL', pago_em: r.pago_em, meio: r.meio, tarifa: 0, pagador: r.pagador, origem: r.origem, entrou_por: r.entrou_por, situacao: 'confirmado', parcela_id: x!.alocacao[0]?.parcela_id ?? null, excedente: 0, extras: { cobriu_antes: true, alocacao: x!.alocacao, encargos_centavos: x!.encargos } })))
  for (const x of antigas.cobre) {
    await tx`update recebimento set extras = (extras - 'ficou_pago') || ${tx.json((x.falta ? { ficou_pago: { id: r.id_externo, ...x.falta } } : {}) as never)} where id = ${x.id}`
    await tx`update cobranca set historico = historico || ${historico(tx, `${emReais(x.centavos)} do que ela já tinha como pago são do pagamento de ${emReais(o.valor)} que o provedor avisou`)} where id = ${x.cobranca_id}`
  }
  if (plano) await aplicarNaCobranca(b, tx, esc, c, plano, { pago_em: r.pago_em, texto: `Recebido ${emReais(antigas.resto)} (${r.meio}), a diferença do pagamento de ${emReais(o.valor)}`, nfse: o.nfse })
  if (livre > 0) await nasceuCredito(b, tx, esc, c.cliente_id)
  const numeros = [...new Set(antigas.cobre.map((x) => x.numero))].join(' e ')
  const resto = !antigas.resto ? '' : plano ? ` Os outros ${emReais(antigas.resto)} foram para ${c.numero}${livre ? `, e sobraram ${emReais(livre)}: devolva ou abata` : ''}.` : ` Os outros ${emReais(antigas.resto)} são crédito do cliente: devolva ou abata.`
  await avisar(tx, esc, { id: `fin-cobriu-${r.id}`, cliente_id: c.cliente_id, titulo: 'Pagamento de uma cobrança que já saiu do contas a receber', corpo: `${numeros}: o provedor avisou ${emReais(o.valor)}, e ${emReais(somar(cobertas.map((x) => x.centavos)))} são o que ela já tinha como pago.${resto}${textoDaFalta(antigas.falta)}`, acao: { modulo: 'financeiro', recebimento_id: r.id } })
  await evento(b, tx, esc, { nome: 'recebimento.confirmar', ferramenta: 'recebimento.baixar', cliente_id: c.cliente_id, resultado_ref: r.id, texto: `${numeros}: o pagamento de ${emReais(o.valor)} cobre o que já constava como pago${plano ? `, e o resto foi para ${c.numero}` : ''}`, argumentos_resumo: { valor_centavos: o.valor, ja_constava_centavos: o.valor - antigas.resto, falta_centavos: antigas.falta, excedente_centavos: livre } })
  return `${numeros}: cobre o que já constava como pago`
}

/** Um recebimento já devolvido ao cliente, e o aviso do provedor chegou depois. */
const perguntaDoDevolvido = (numero: string, valor: Centavos, pago_em: string, r: L) => perguntaDeDevolvido({ numero, valor, pago_em, devolvido: deReais(r.valor_estornado ?? r.valor), entrou_em: dia(r.pago_em), saiu_em: dia(r.estornado_em) })
const encargosDe = (p?: L) => ({ juros_mes: Number(p?.juros_mes ?? 0), multa: Number(p?.multa ?? 0) })
type Alocacao = { parcela_id: string | null; centavos: Centavos }[]
const alocacaoDe = (r: L): Alocacao => (r.extras as { alocacao?: Alocacao } | null)?.alocacao ?? [{ parcela_id: r.parcela_id ?? null, centavos: deReais(r.valor) - deReais(r.excedente) }]
const paraManual = (r: L, titular: { cliente_nome: string; documento: string | null } | null) => ({ id: r.id as string, cobranca_id: (r.cobranca_id ?? r.sugestao_cobranca_id) as string, devolvida: r.situacao === 'estornado', parcelas: r.cobranca_id ? alocacaoDe(r).map((a) => a.parcela_id) : [null], // Sem a informação, o extrato decide: crédito em nome do cliente não veio pelo provedor.
  entrou_por: (r.entrou_por ?? (titular && r.no_extrato && creditoDoCliente({ descricao: r.no_extrato }, titular) ? 'fora' : null)) as EntrouPor | null, conciliada: !!r.lancamento_id || r.origem === 'conciliacao', valor: deReais(r.valor), pago_em: dia(r.pago_em) })

/** O aviso é o dinheiro de uma baixa manual: ela passa a valer pelo bruto dele, com a tarifa, na parcela da via. Devolve o que impede, se algo impede. */
async function confirmarManual(b: Base, tx: Tx, esc: string, o: { manual: L; cobranca: L; via: L; recebimento: L; valor: Centavos; pol?: L }): Promise<string | null> {
  const { manual: m, cobranca: c, recebimento: r } = o
  const [f] = await tx`select public.mes_financeiro_fechado(${esc}, ${m.competencia_caixa}) as fechado`
  // Crédito sem cobrança (o repasse conciliado antes do aviso): nada a desfazer.
  const credito = m.situacao === 'nao_localizado'
  const alocacao = credito ? [] : alocacaoDe(m).map((a) => ({ ...a, parcela_id: a.parcela_id ?? c.parcelas[0]?.id ?? null }))
  const { dela: dentro, outras: partes, ...soma } = separarAsDela<L>(m, await tx<L[]>`select * from recebimento where parte_de = ${m.id} and arquivado_em is null order by criado_em, id for update`, refazBaixa(c as never) && !f?.fechado)
  const x = planejarMesmo({ manual: { credito, valor: deReais(m.valor), excedente: credito ? 0 : somar([m, ...partes].map((p) => deReais(p === m ? m.excedente : p.valor))), usado: somar(partes.filter((p) => p.situacao !== 'nao_localizado').map((p) => deReais(p.valor))), encargos: Number(m.extras?.encargos_centavos ?? 0) + soma.encargos, alocacao: [...alocacao, ...soma.alocacao] }, aviso: { valor: o.valor, tarifa: deReais(r.tarifa), pago_em: dia(r.pago_em), parcela_id: o.via.parcela_id }, parcelas: c.parcelas, acordo: c.acordo, aberta: refazBaixa(c as never), mes_fechado: !!f?.fechado, politica: encargosDe(o.pol), encargos_da_via: Number(o.via.extras?.encargos_centavos ?? 0) })
  if ('impede' in x) return x.impede
  for (const p of dentro) await mudar(tx, 'recebimento', p.id, { arquivado_em: agora().toISOString(), motivo: `Voltou para dentro de ${m.id}` })
  // A baixa agora é deste aviso. O que se respondeu sobre outro (a marca em dinheiro que veio antes) não vale para ele, e o que estava retido por ela entrou.
  const extras = { ...(m.extras ?? {}), ...SEM_RESPOSTA }
  await tx`update recebimento set credito_retido = 0 where parte_de = ${m.id} and credito_retido > 0 and arquivado_em is null`
  if (credito) {
    // Conta uma vez só, pelo bruto. Se a cobrança voltou a ter o que receber, ele a paga.
    const plano = aceitaPagamento(c as { situacao: string }) ? planejarBaixa({ parcelas: c.parcelas, parcela_id: o.via.parcela_id, acordo: c.acordo, valor: x.valor, pago_em: dia(r.pago_em), politica: encargosDe(o.pol), encargos_da_via: Number(o.via.extras?.encargos_centavos ?? 0) }) : null
    await mudar(tx, 'recebimento', m.id, { valor: paraReais(x.valor), tarifa: paraReais(x.tarifa), id_externo: r.id_externo, id_fonte: r.id_fonte, e2e_id: r.e2e_id, conexao_id: r.conexao_id, emissao_id: r.emissao_id, credito_retido: 0, extras, ...(plano ? recebimentoUsado({ ...m, extras }, c.id, { alocacao: plano.alocacao, encargos: plano.encargos, excedente: plano.excedente }) : {}) })
    if (plano) await aplicarNaCobranca(b, tx, esc, c, plano, { pago_em: r.pago_em, texto: `O provedor confirmou o repasse já conciliado: ${emReais(o.valor)}`, nfse: o.pol?.nfse })
    await evento(b, tx, esc, { nome: 'recebimento.confirmar', ferramenta: 'recebimento.baixar', cliente_id: c.cliente_id, resultado_ref: m.id, texto: `${c.numero}: o aviso do provedor (${emReais(o.valor)}) é o repasse já conciliado, e não entrou outro dinheiro`, argumentos_resumo: { valor_centavos: x.valor, tarifa_centavos: x.tarifa } })
    return null
  }
  const { excedente, mudar: partesQueMudam, falta } = ajustarPartes(x.excedente, partes.map((p) => ({ id: p.id, valor: deReais(p.valor), livre: p.situacao === 'nao_localizado' })))
  for (const p of partesQueMudam) await mudar(tx, 'recebimento', p.id, p.valor ? { valor: paraReais(p.valor) } : { arquivado_em: agora().toISOString(), motivo: 'O provedor confirmou um valor sem sobra' })
  if (excedente > 0) await nasceuCredito(b, tx, esc, c.cliente_id)
  if (falta) await avisar(tx, esc, { id: `fin-credito-a-mais-${m.id}`, cliente_id: c.cliente_id, titulo: 'O crédito usado passou do que sobrou', corpo: `${c.numero}: o provedor avisou ${emReais(o.valor)}, menos que a baixa manual. Do que tinha sobrado, ${emReais(falta)} já foram usados ou devolvidos: decida como cobrar.`, acao: { modulo: 'financeiro', recebimento_id: m.id } })
  if (x.faltou) await avisar(tx, esc, avisoDoQueFaltou({ id: m.id, numero: c.numero, valor: x.valor, faltou: x.faltou, cliente_id: c.cliente_id, recebimento_id: m.id }))
  // Juntou, como a pessoa declarou; mas datas tão distantes costumam ser dois pagamentos.
  if (Math.abs(diasEntre(dia(m.pago_em), dia(r.pago_em))) > DIAS_PARECIDOS) await avisar(tx, esc, { id: `fin-datas-${m.id}`, cliente_id: c.cliente_id, titulo: 'Confira: são mesmo o mesmo pagamento?', corpo: `${c.numero}: a baixa manual de ${dataCurta(dia(m.pago_em))}, dita pelo provedor, foi juntada ao pagamento que ele avisou em ${dataCurta(dia(r.pago_em))}. Se foram dois, o outro está no extrato: concilie-o em nome do cliente.`, acao: { modulo: 'financeiro', recebimento_id: m.id } })
  await mudar(tx, 'recebimento', m.id, { valor: paraReais(x.valor), tarifa: paraReais(x.tarifa), excedente: paraReais(excedente), id_externo: r.id_externo, id_fonte: r.id_fonte, e2e_id: r.e2e_id, conexao_id: r.conexao_id, emissao_id: r.emissao_id, credito_retido: 0, extras: { ...extras, pago_no_provedor: dia(r.pago_em), ...(x.plano ? { alocacao: x.plano.alocacao, encargos_centavos: x.plano.encargos, valor_da_baixa_centavos: deReais(m.valor) } : {}) }, ...(x.plano ? { parcela_id: x.plano.alocacao[0]?.parcela_id ?? null } : {}) })
  const texto = `O provedor confirmou a baixa manual de ${dataCurta(dia(m.pago_em))}: ${emReais(o.valor)}`
  if (x.plano) await aplicarNaCobranca(b, tx, esc, c, x.plano, { pago_em: r.pago_em, texto, nfse: o.pol?.nfse })
  // O comprovante dizia outro valor: nem o bruto, nem o que o provedor repassa.
  if (![o.valor, o.valor - deReais(r.tarifa)].includes(deReais(m.valor)) || x.excedente > deReais(m.excedente)) await avisar(tx, esc, { id: `fin-manual-${m.id}`, cliente_id: c.cliente_id, titulo: 'O provedor confirmou outro valor', corpo: `${c.numero}: a baixa manual era de ${emReais(deReais(m.valor))} e o provedor avisou ${emReais(o.valor)}. Vale o do provedor${x.excedente ? `, e sobraram ${emReais(x.excedente)}: devolva ou abata` : ''}.`, acao: { modulo: 'financeiro', recebimento_id: m.id } })
  await evento(b, tx, esc, { nome: 'recebimento.confirmar', ferramenta: 'recebimento.baixar', cliente_id: c.cliente_id, resultado_ref: m.id, texto: `${c.numero}: o aviso do provedor (${emReais(o.valor)}) é a baixa manual, e não entrou outro dinheiro`, argumentos_resumo: { valor_centavos: x.valor, valor_da_baixa_centavos: deReais(m.valor), tarifa_centavos: x.tarifa } })
  return null
}

/** Como a cobrança fica depois de um pagamento: parcelas, vias que sobraram, régua, reembolso e nota. */
async function aplicarNaCobranca(b: Base, tx: Tx, esc: string, c: L, plano: PlanoBaixa, o: { pago_em: unknown; texto: string; nfse?: { envio?: string } | null }) {
  for (const p of plano.parcelas) if (p.id) await mudar(tx, 'parcela', p.id, { valor_pago: paraReais(p.pago), situacao: p.situacao })
  const paga = plano.situacao === 'paga'
  await tx`update cobranca set situacao = ${plano.situacao}, valor_pago = ${paraReais(plano.pago_total)}, paga_em = ${paga ? (o.pago_em as string) : c.situacao === 'paga' ? null : (c.paga_em ?? null)}, historico = historico || ${historico(tx, o.texto)} where id = ${c.id}`
  // Paga inteira, não se espera mais o banco nem o painel do provedor por ela. Em parte, a espera continua; a pausa combinada é de quem a pôs, e a contestação espera a gestão.
  if (paga) await encerrarPausas(tx, esc, c.cliente_id, { cobranca_id: c.id }, 'a cobrança foi paga')
  else if (plano.situacao === 'em_acordo') await tx`update cobranca set regua_pausada_ate = null, regua_pausa_motivo = 'acordo' where id = ${c.id}`
  else await resumirPausas(tx, c.cliente_id)
  await tx`update recebimento set arquivado_em = now(), cobranca_id = null, situacao = 'nao_localizado', motivo = 'Confirmado por outro recebimento' where cobranca_id = ${c.id} and situacao = 'informado'`
  // Outra via viva da mesma parcela sai do provedor.
  const mexidas = plano.alocacao.map((a) => a.parcela_id).filter((x): x is string => !!x)
  await tx`update emissao_cobranca set situacao = 'cancelada' where parcela_id = any(${mexidas}) and situacao = 'pendente' and tentativas = 0 and conexao_id is null`
  for (const e of await tx`update emissao_cobranca set situacao = 'cancelar' where parcela_id = any(${mexidas}) and situacao in ('pendente','emitindo','em_duvida','emitida') returning id`) await enfileirar(b.boss, tx, FILAS_FIN.emitir, { escritorio_id: esc, emissao_id: e.id })
  if (!paga) return void (await tx`update despesa_adiantada set situacao = 'na_fatura' where cobranca_id = ${c.id} and situacao = 'reembolsada'`)
  await cancelarCartoes(b, tx, esc, c.id, 'A cobrança foi paga.')
  await tx`update despesa_adiantada set situacao = 'reembolsada' where cobranca_id = ${c.id} and situacao = 'na_fatura'`
  if (o.nfse?.envio === 'apos_liquidacao') await criarNotas(b, tx, esc, c)
}

/** Nasceu crédito do cliente: o que a régua já tinha pedido para cobrá-lo cai, em todas as cobranças dele. */
async function nasceuCredito(b: Base, tx: Tx, esc: string, cliente_id: string | null | undefined) {
  if (!cliente_id) return
  for (const p of await tx`select distinct cobranca_id from passo_regua where cliente_id = ${cliente_id} and situacao = 'cartao'`) await cancelarCartoes(b, tx, esc, p.cobranca_id, 'O cliente tem crédito no escritório: abata ou devolva antes de cobrar.', 'expirado')
}

/** O passo cancelado já basta para o cartão não rodar; cancelar o cartão tira da fila de quem decide. */
async function cancelarCartoes(b: Base, tx: Tx, esc: string, cobranca_id: string, motivo: string, passo: 'cancelado' | 'expirado' = 'cancelado') {
  const ps = await tx`update passo_regua set situacao = ${passo} where cobranca_id = ${cobranca_id} and situacao = 'cartao' returning cartao_id`
  await b.cartoes?.cancelar(tx, esc, ps.flatMap((p) => (p.cartao_id ? [p.cartao_id as string] : [])), motivo)
}

async function criarNotas(b: Base, tx: Tx, esc: string, c: L) {
  // Num acordo quitado, a nota é dos serviços da cobrança que deu origem a ele.
  for (let de = c.extras?.acordo?.de; de; de = c.extras?.acordo?.de) c = (await tx`select * from cobranca where id = ${de}`)[0]!
  if ((await tx`select 1 from nota_servico_escritorio where cobranca_id = ${c.id} and situacao <> 'cancelada' limit 1`).length) return
  const [k] = c.contrato_id ? await tx`select retencoes from contrato_honorarios where id = ${c.contrato_id}` : []
  const notas = gruposDeNota(c.linhas as Linha[]).map((g) => ({
    id: novoId('ne'), cobranca_id: c.id, cliente_id: c.cliente_id, numero: 'a emitir', competencia: c.competencia, servico: g.servico, codigo: g.codigo, iss: g.iss, valor: paraReais(g.valor), moeda: 'BRL', retencoes: k?.retencoes ?? [], situacao: 'rascunho', emissao: 'pendente', chave_emissao: `${c.id}:${g.codigo}:1`,
  }))
  await inserir(tx, esc, 'nota_servico_escritorio', notas)
  for (const n of notas) await enfileirar(b.boss, tx, FILAS_FIN.nota, { escritorio_id: esc, nota_id: n.id })
}

/* ---------- Faturamento do mês ---------- */

/** O que um cliente vai pagar na competência, lido agora. O lote guarda, e a emissão confere. */
export async function faturasDaCompetencia(tx: Tx, competencia: string, clientes?: string[]) {
  const contratos = await tx`
    select k.*, c.nome as cliente_nome, c.documento from contrato_honorarios k join cliente c on c.escritorio_id = k.escritorio_id and c.id = k.cliente_id
    where (k.situacao = 'ativo' or (k.situacao = 'encerrado' and k.vigente_ate > ${competencia})) and k.arquivado_em is null and k.vigente_de <= ${competencia} and (k.vigente_ate is null or k.vigente_ate > ${competencia}) ${clientes ? tx`and k.cliente_id = any(${clientes})` : tx``} order by c.nome, k.id limit 5000`
  const ids = contratos.map((k) => k.id as string)
  const donos = contratos.map((k) => k.cliente_id as string)
  const [itens, avulsos, despesas, existentes] = await Promise.all([
    tx`select * from item_contrato where contrato_id = any(${ids}) and arquivado_em is null order by criado_em, id`,
    tx`select id, cliente_id, descricao, valor from servico_avulso where cliente_id = any(${donos}) and situacao in ('a_faturar','aceito') and cobranca_id is null and arquivado_em is null order by criado_em, id`,
    tx`select id, cliente_id, descricao, valor from despesa_adiantada where cliente_id = any(${donos}) and situacao = 'conferida' and comprovante is not null and cobranca_id is null and arquivado_em is null order by criado_em, id`,
    tx`select cliente_id, numero, origem, linhas from cobranca where cliente_id = any(${donos}) and competencia = ${competencia} and origem in ('lote','avulsa') and situacao not in ('cancelada','substituida') order by criado_em, id`,
  ])
  const primeiro = new Map((await tx`select cliente_id, min(vigente_de) as de from contrato_honorarios where cliente_id = any(${donos}) and situacao in ('ativo','suspenso','encerrado') and arquivado_em is null group by 1`).map((x) => [x.cliente_id as string, x.de as string]))
  const [pi, pa, pd, pe] = [agrupar(itens, 'contrato_id'), agrupar(avulsos, 'cliente_id'), agrupar(despesas, 'cliente_id'), agrupar(existentes.filter((x) => x.origem === 'lote'), 'cliente_id')]
  const px = agrupar(existentes.filter((x) => x.origem === 'avulsa'), 'cliente_id')
  const porCliente = agrupar(contratos, 'cliente_id')
  // Uma fatura por cliente. Dois contratos no mesmo mês não somam nem se escolhe um: uma pessoa resolve.
  return [...porCliente.values()].map((ks) => {
    const k = ks.find((x) => x.situacao === 'ativo') ?? ks[0]!
    const f = montarFatura({ competencia, itens: (pi.get(k.id) ?? []) as never, politica_13o: k.politica_13o, entrada: { vigente_de: primeiro.get(k.cliente_id) ?? k.vigente_de, regra: k.decimo_na_entrada }, avulsos: (pa.get(k.cliente_id) ?? []) as never, despesas: (pd.get(k.cliente_id) ?? []) as never })
    // Alguém pode ter cobrado o honorário à mão: a mesma linha fica de fora; outro honorário entra, com o aviso.
    const avulsas = (px.get(k.cliente_id) ?? []).map((x) => ({ numero: x.numero as string, linhas: x.linhas as Linha[] })).filter((x) => honorarioParecido(f.linhas, x.linhas))
    const repetida = avulsas.find((x) => repeteHonorario(f.linhas, x.linhas) === 'linha')
    const aviso = avulsas.length ? `Confira: já há cobrança avulsa de honorário neste mês (${avulsas.map((x) => x.numero).join(', ')}).` : null
    const vencimento = `${competencia}-${String(k.dia_vencimento).padStart(2, '0')}`
    const problema = ks.length > 1 ? `Há ${ks.length} contratos valendo neste mês (${ks.map((x) => x.numero).join(' e ')}): encerre um deles antes de cobrar.` : pe.has(k.cliente_id) ? `Já existe a cobrança ${pe.get(k.cliente_id)![0]!.numero} para este mês.` : repetida ? `O honorário deste mês já foi cobrado na avulsa ${repetida.numero}: cancele uma das duas, ou cobre a outra à mão, com a confirmação.` : f.total <= 0 ? 'Não há item de contrato valendo neste mês.' : !normalizarDocumento(k.documento) ? 'O cadastro do cliente está sem CPF ou CNPJ.' : !documentoServe(k.documento) ? 'O CNPJ do cadastro do cliente não é válido: corrija antes de cobrar.' : null
    return { contrato: k as L, linhas: f.linhas, total: f.total, vencimento, problema, aviso, hash: hashDasLinhas(f.linhas) }
  })
}

/** Lote aprovado: uma transação por cliente. Cair no meio e voltar não cobra ninguém duas vezes. */
export async function faturarLote(b: Base, j: { escritorio_id: string; lote_id: string }) {
  const esc = j.escritorio_id
  const l = await comEscritorio(b.sql, esc, async (tx) => (await tx`select * from lote_faturamento where id = ${j.lote_id}`)[0])
  if (!l || l.situacao !== 'aprovado') return
  for (;;) {
    const itens = await comEscritorio(b.sql, esc, (tx) => tx`select id from lote_item where lote_id = ${l.id} and situacao = 'incluido' order by id limit 50`)
    if (!itens.length) break
    for (const { id } of itens)
      await comEscritorio(b.sql, esc, (tx) => faturarItem(b, tx, esc, l, id)).catch(async (x) => {
        if (!(x instanceof JaCobrado)) throw x
        // A cobrança deste cliente foi desfeita inteira: outra levou a linha entre a leitura e a gravação.
        await comEscritorio(b.sql, esc, (tx) => tx`update lote_item set situacao = 'excecao', motivo = ${x.message} where id = ${id} and situacao = 'incluido'`)
      })
  }
  await comEscritorio(b.sql, esc, async (tx) => {
    const [x] = await tx`select situacao from lote_faturamento where id = ${l.id} for update`
    if (x?.situacao !== 'aprovado') return
    const [n] = await tx`select count(*) filter (where situacao = 'emitido')::int as emitidos, count(*) filter (where situacao = 'excecao')::int as fora from lote_item where lote_id = ${l.id}`
    await tx`update lote_faturamento set situacao = ${n!.fora ? 'parcial' : 'emitido'} where id = ${l.id}`
    await evento(b, tx, esc, { nome: 'faturamento.emitir_lote', ferramenta: 'aprovacao.decidir_lote', resultado_ref: l.id, aprovacao_id: l.cartao_id, texto: `Faturamento de ${l.competencia}: ${n!.emitidos} cobranças criadas${n!.fora ? `, ${n!.fora} fora do lote` : ''}` })
  })
}

class JaCobrado extends Error {}
async function faturarItem(b: Base, tx: Tx, esc: string, l: L, item_id: string) {
  const [i] = await tx`select * from lote_item where id = ${item_id} and situacao = 'incluido' for update`
  if (!i) return
  await tx`select 1 from contrato_honorarios where id = ${i.contrato_id} for update`
  const [f] = await faturasDaCompetencia(tx, l.competencia, [i.cliente_id])
  const [fechado] = await tx`select 1 from fechamento_financeiro where competencia = ${l.competencia} and situacao = 'fechado'`
  // A pessoa aprovou um valor: se o contrato, um avulso ou um reembolso mudou, não sai com outro.
  const motivo = fechado ? 'O mês foi fechado.' : !f ? 'O contrato não está mais ativo.' : (f.problema ?? (f.hash !== i.extras?.hash ? 'O valor mudou depois da aprovação: prepare o lote de novo.' : null))
  if (motivo || !f) {
    await tx`update lote_item set situacao = 'excecao', motivo = ${motivo} where id = ${i.id}`
    return
  }
  const [num] = await tx`insert into numerador (escritorio_id, id, ultimo) values (${esc}, ${`fatura:${l.competencia}`}, 1) on conflict (escritorio_id, id) do update set ultimo = numerador.ultimo + 1 returning ultimo`
  // O lote pode ter esperado (aprovação, fila parada): os cinco dias valem também aqui.
  const vencimento = comPrazo(dia(i.vencimento))
  const c = { id: novoId('cb'), cliente_id: i.cliente_id, numero: `FAT-${l.competencia.replace('-', '')}-A${String(num!.ultimo).padStart(4, '0')}`, competencia: l.competencia, origem: 'lote', linhas: f.linhas, valor: paraReais(f.total), moeda: 'BRL', vencimento, meio: i.meio, situacao: 'emitida', lote_id: l.id, contrato_id: i.contrato_id, solicitada_por: l.extras?.aprovado_por ?? null, historico: [{ quando: agora().toISOString(), texto: `Criada pelo faturamento de ${l.competencia}, aprovado por ${l.extras?.aprovado_por ?? 'uma pessoa'}` }] }
  const p = { id: novoId('pc'), cobranca_id: c.id, numero: 1, vencimento, valor: c.valor, situacao: 'aberta' }
  const e = { id: novoId('em'), cobranca_id: c.id, parcela_id: p.id, cliente_id: i.cliente_id, chave: chaveDeEmissao(esc, p.id, 1), via: 1, meio: i.meio, valor_centavos: f.total, moeda: 'BRL', vencimento, situacao: 'pendente' }
  await inserir(tx, esc, 'cobranca', [c])
  // A pausa que vale para o cliente inteiro vale para a cobrança que nasce.
  await resumirPausas(tx, c.cliente_id)
  await inserir(tx, esc, 'parcela', [p])
  await inserir(tx, esc, 'emissao_cobranca', [e])
  await enfileirar(b.boss, tx, FILAS_FIN.emitir, { escritorio_id: esc, emissao_id: e.id })
  const refs = (t: string) => f.linhas.filter((x) => x.tipo === t).map((x) => x.id)
  const avulsos = await tx`update servico_avulso set situacao = 'faturado', cobranca_id = ${c.id} where id = any(${refs('avulso')}) and cobranca_id is null and situacao in ('a_faturar','aceito') returning id`
  const despesas = await tx`update despesa_adiantada set situacao = 'na_fatura', cobranca_id = ${c.id} where id = any(${refs('reembolso')}) and cobranca_id is null and situacao = 'conferida' returning id`
  if (avulsos.length !== refs('avulso').length || despesas.length !== refs('reembolso').length) throw new JaCobrado('Um serviço avulso ou reembolso deste cliente entrou em outra cobrança durante a emissão: prepare o lote de novo.')
  await tx`update lote_item set situacao = 'emitido', cobranca_id = ${c.id} where id = ${i.id}`
  const [pol] = await tx`select nfse from politica_financeira where arquivado_em is null limit 1`
  if (pol?.nfse?.envio === 'com_a_cobranca') await criarNotas(b, tx, esc, c)
  await evento(b, tx, esc, { nome: 'cobranca.criar', ferramenta: 'aprovacao.decidir_lote', cliente_id: i.cliente_id, resultado_ref: c.id, aprovacao_id: l.cartao_id, texto: `Cobrança ${c.numero} criada: ${emReais(f.total)}, vence ${dataCurta(vencimento)}` })
}

/* ---------- NFS-e ---------- */

/** Emite ou cancela pela porta de notas. Sem porta (E4-A), a intenção fica gravada e à vista. */
export async function tratarNota(b: Base, j: { escritorio_id: string; nota_id: string }) {
  const esc = j.escritorio_id
  if (!b.notas) return
  const r = await comEscritorio(b.sql, esc, async (tx) => {
    const [n] = await tx`select n.*, (n.atualizado_em < now() - ${ARRENDAMENTO}::interval) as velha, c.nome, c.documento from nota_servico_escritorio n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id where n.id = ${j.nota_id} for update of n`
    if (!n) return null
    if (n.emissao === 'cancelando') return n
    if (n.emissao !== 'pendente' && n.emissao !== 'em_duvida' && !(n.emissao === 'emitindo' && n.velha)) return null
    await tx`update nota_servico_escritorio set emissao = 'emitindo', tentativas = tentativas + 1 where id = ${n.id}`
    return n
  })
  if (!r) return
  const marcar = (l: L, ev?: string) =>
    comEscritorio(b.sql, esc, async (tx) => {
      const [n] = await tx`select emissao from nota_servico_escritorio where id = ${r.id} for update`
      // Pediram o cancelamento durante a emissão: guarda o número, e a fila cancela.
      const desistiu = r.emissao !== 'cancelando' && n!.emissao === 'cancelando'
      await mudar(tx, 'nota_servico_escritorio', r.id, desistiu ? { ...l, emissao: 'cancelando' } : l)
      if (desistiu) await enfileirar(b.boss, tx, FILAS_FIN.nota, j)
      if (l.situacao === 'rejeitada') await avisar(tx, esc, { id: `fin-nota-${r.id}-${r.tentativas}`, cliente_id: r.cliente_id, titulo: 'NFS-e rejeitada', corpo: String(l.motivo), acao: { modulo: 'financeiro', cobranca_id: r.cobranca_id } })
      if (ev) await evento(b, tx, esc, { nome: l.situacao === 'cancelada' ? 'nfse.escritorio.cancelada' : 'nfse.escritorio.emitida', ferramenta: 'nfse.escritorio.emitir', cliente_id: r.cliente_id, resultado_ref: r.id, texto: ev })
    })
  try {
    if (r.emissao === 'cancelando') {
      const id = r.id_externo ?? (await b.notas.consultar({ escritorio_id: esc, chave: r.chave_emissao }))?.id_externo
      if (id) await b.notas.cancelar({ escritorio_id: esc, id_externo: id, motivo: r.motivo ?? 'Cancelada pelo escritório' })
      await marcar({ situacao: 'cancelada', emissao: 'cancelada' }, `NFS-e ${r.numero} cancelada`)
      return
    }
    const antes = r.emissao === 'pendente' ? null : await b.notas.consultar({ escritorio_id: esc, chave: r.chave_emissao }).catch((x: unknown) => {
      throw new ConsultaFalhou(x)
    })
    if (!antes && !documentoServe(r.documento)) throw new ErroConector('ENTRADA_INVALIDA', 'O CPF ou CNPJ do cliente está faltando ou não é válido: corrija o cadastro e emita de novo.')
    const n = antes ?? (await b.notas.emitir({ escritorio_id: esc, chave: r.chave_emissao, tomador: { nome: r.nome, documento: normalizarDocumento(r.documento) ?? '' }, competencia: r.competencia, codigo_servico: r.codigo, descricao: `${r.servico} ${r.competencia}`, valor_centavos: deReais(r.valor), moeda: 'BRL', retencoes: r.retencoes }))
    await marcar({ situacao: 'emitida', emissao: 'emitida', numero: n.numero, id_externo: n.id_externo, motivo: null }, `NFS-e ${n.numero} emitida: ${emReais(deReais(r.valor))}`)
  } catch (x) {
    if (r.emissao !== 'cancelando' && x instanceof ErroConector && (x.codigo === 'RECUSADO' || x.codigo === 'ENTRADA_INVALIDA')) {
      await marcar({ situacao: 'rejeitada', emissao: 'rejeitada', motivo: mensagemDe(x) })
      return
    }
    if (r.emissao !== 'cancelando') await marcar({ emissao: 'em_duvida', motivo: mensagemDe(x) })
    throw x
  }
}

/* ---------- Régua ---------- */

/** Nenhuma pausa segura a cobrança em `d`: nem a dela, nem a do cliente. */
const semPausa = (tx: Tx, d: string) => tx`and not exists (select 1 from pausa_regua p where p.escritorio_id = cobranca.escritorio_id and p.cliente_id = cobranca.cliente_id and p.encerrada_em is null and (p.dono = 'contestada' or p.ate >= ${d}) and (p.dono = 'marca' or p.cobranca_id = cobranca.id))`
/** Anda a régua de um escritório. Só depois de aprovada uma vez; um passo por cobrança, nunca em rajada. */
export async function andarRegua(b: Base, j: { escritorio_id: string }) {
  const esc = j.escritorio_id
  // Feriado e fim de semana: ninguém paga, e ninguém é cobrado. O passo sai no próximo dia útil.
  if (!diaUtil(hoje())) return 0
  const cfg = await comEscritorio(b.sql, esc, async (tx) => {
    const [p] = await tx`select regua, regua_aprovada_em from politica_financeira where arquivado_em is null limit 1`
    return p?.regua_aprovada_em ? { regua: p.regua as PassoRegua[], aprovadores: await aprovadoresSql(tx) } : null
  })
  if (!cfg) return 0
  if (!b.cartoes) throw new Error('A régua precisa do executor para pedir cartão (extensaoFinanceiro com `cartoes`).')
  const d = hoje()
  const limite = new Date(Date.parse(`${d}T12:00:00Z`) - Math.min(0, ...cfg.regua.map((p) => p.dias)) * 864e5).toISOString().slice(0, 10)
  let feitos = 0
  let apos = { v: '0001-01-01', id: '' }
  for (;;) {
    const cs = await comEscritorio(b.sql, esc, (tx) => tx`
      select id, vencimento::text as vencimento from cobranca where situacao in ('emitida','paga_parcial','em_acordo') and vencimento <= ${limite} and (vencimento, id) > (${apos.v}::date, ${apos.id})
      and situacao <> 'em_acordo' and (regua_pausada_ate is null or regua_pausada_ate < ${d}) ${semPausa(tx, d)} order by vencimento, id limit 200`)
    if (!cs.length) break
    for (const c of cs) if (passoDeHoje(cfg.regua, c.vencimento, d)) feitos += await comEscritorio(b.sql, esc, (tx) => darPasso(b, tx, esc, c.id, d, cfg)).catch((e) => passoRecusado(b, esc, c.id, d, e))
    apos = { v: cs.at(-1)!.vencimento, id: cs.at(-1)!.id }
  }
  return feitos
}

/** Cartão da régua que ninguém decidiu no prazo: sai como expirado, o passo volta para a régua e a gestão fica sabendo. */
export async function vencerCartoes(b: Base, j: { escritorio_id: string }): Promise<number> {
  const esc = j.escritorio_id
  return comEscritorio(b.sql, esc, async (tx) => {
    const ps = await tx`select p.id, p.passo, p.dias, p.cartao_id, p.cliente_id, c.id as cobranca_id, c.numero, k.nome from passo_regua p join cobranca c on c.escritorio_id = p.escritorio_id and c.id = p.cobranca_id join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id where p.situacao = 'cartao' and p.cartao_id is not null order by p.criado_em, p.id limit 1000 for update of p`
    const vencidos = new Set((await b.cartoes?.vencer(tx, esc, ps.map((p) => p.cartao_id as string), agora())) ?? [])
    const fora = ps.filter((p) => vencidos.has(p.cartao_id))
    for (const p of fora) {
      await mudar(tx, 'passo_regua', p.id, { situacao: 'expirado' })
      await evento(b, tx, esc, { nome: 'cobranca.regua_expirou', ferramenta: 'cobranca.pausar_regua', cliente_id: p.cliente_id, resultado_ref: p.cobranca_id, texto: `Régua de ${p.numero}: a aprovação do passo D${p.dias >= 0 ? '+' : ''}${p.dias} venceu sem resposta`, argumentos_resumo: { passo: p.passo, cartao_id: p.cartao_id } })
    }
    // Um aviso por volta, com todos: a régua roda uma vez por dia.
    const um = fora[0]
    if (um) await avisar(tx, esc, { id: `fin-regua-expirou-${um.id}`, cliente_id: fora.length === 1 ? um.cliente_id : null, titulo: fora.length === 1 ? 'Aprovação da régua venceu sem resposta' : `${fora.length} aprovações da régua venceram sem resposta`, corpo: `Esperaram cinco dias e ninguém decidiu: ${fora.slice(0, 10).map((p) => `${p.nome}, ${p.numero} (D${p.dias >= 0 ? '+' : ''}${p.dias})`).join('; ')}${fora.length > 10 ? `; e mais ${fora.length - 10}` : ''}. A régua pede de novo enquanto a cobrança estiver em aberto.`, acao: { modulo: 'financeiro', cobranca_id: um.cobranca_id } })
    return fora.length
  })
}

/** Dias úteis para a gestão responder se o pagamento é a baixa manual; depois, a cobrança da resposta sobe ao Administrador. */
const DIAS_DA_RESPOSTA = 2
/** Pagamento sem resposta no prazo: um aviso por dia útil ao Administrador, com todos os que esperam, até alguém responder. */
export async function cobrarRespostas(b: Base, j: { escritorio_id: string }): Promise<number> {
  if (!diaUtil(hoje())) return 0
  return comEscritorio(b.sql, j.escritorio_id, async (tx) => {
    const rs = (await tx`select r.id, r.valor, r.pago_em, r.cliente_id, r.pagador, r.extras->>'duvida_desde' as desde, k.nome from recebimento r left join cliente k on k.escritorio_id = r.escritorio_id and k.id = r.cliente_id where r.a_confirmar_em is not null order by r.pago_em, r.id limit 1000`).filter((r) => hoje() >= somarDiasUteis(r.desde ?? dia(r.pago_em), DIAS_DA_RESPOSTA))
    if (!rs.length) return 0
    const lista = rs.slice(0, 10).map((r) => `${r.nome ?? r.pagador}, ${emReais(deReais(r.valor))} em ${dataCurta(dia(r.pago_em))} (${r.id})`).join('; ')
    await avisar(tx, j.escritorio_id, { id: `fin-duvidas-${hoje()}`, ao_administrador: true, cliente_id: rs.length === 1 ? rs[0]!.cliente_id : null, titulo: rs.length === 1 ? 'Pagamento sem resposta há dois dias úteis' : `${rs.length} pagamentos sem resposta há dois dias úteis`, corpo: `Ninguém respondeu se é a baixa manual já feita ou outro pagamento. Até a resposta, não conta no caixa e o mês não fecha: ${lista}${rs.length > 10 ? `; e mais ${rs.length - 10}` : ''}.`, acao: { modulo: 'financeiro', recebimento_id: rs[0]!.id } })
    return rs.length
  })
}

/** Dias úteis que o aviso do provedor tem para chegar depois de uma baixa dita por ele. */
const DIAS_DO_AVISO = 3
/** Baixa dita pelo provedor, e ele não avisou: ou a origem está errada, ou o aviso se perdeu. A gestão sabe uma vez por baixa, e a régua daquela cobrança espera. */
export async function cobrarAvisos(b: Base, j: { escritorio_id: string }): Promise<number> {
  let avisadas = 0
  let apos = { t: '-infinity', id: '' }
  for (;;) {
    const rs = await comEscritorio(b.sql, j.escritorio_id, async (tx) => {
      const ls = await tx`select r.id, r.criado_em, r.criado_em::text as t, r.valor, r.pago_em, r.lancamento_id, r.cobranca_id, r.cliente_id, c.numero, k.nome, exists (select 1 from notificacao n where n.escritorio_id = r.escritorio_id and n.id = 'fin-sem-aviso-' || r.id) as ja from recebimento r join cobranca c on c.escritorio_id = r.escritorio_id and c.id = r.cobranca_id join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id where r.entrou_por = 'provedor' and r.id_externo is null and r.situacao = 'confirmado' and r.parte_de is null and r.arquivado_em is null and (r.criado_em, r.id) > (${apos.t}::text::timestamptz, ${apos.id}) order by r.criado_em, r.id limit 200`
      for (const r of ls) {
        if (r.ja || hoje() < somarDiasUteis(diaLocal(new Date(r.criado_em).toISOString()), DIAS_DO_AVISO)) continue
        await avisar(tx, j.escritorio_id, { id: `fin-sem-aviso-${r.id}`, cliente_id: r.cliente_id, titulo: 'O provedor não avisou este pagamento', corpo: `${r.nome}, ${r.numero}: a baixa de ${emReais(deReais(r.valor))} de ${dataCurta(dia(r.pago_em))} foi dita pelo provedor, e em três dias úteis ele não avisou nada. ${r.lancamento_id ? 'O repasse está no extrato: peça ao provedor para reenviar o aviso' : 'Confira no painel dele: se o pagamento está lá, peça para reenviar o aviso; se o dinheiro entrou por fora, concilie com o extrato, ou estorne e baixe de novo como "por fora"'}. Até lá, a régua não cobra o que falta.`, acao: { modulo: 'financeiro', recebimento_id: r.id } })
        avisadas++
      }
      return ls
    })
    if (rs.length < 200) return avisadas
    apos = { t: rs.at(-1)!.t, id: rs.at(-1)!.id }
  }
}

/** Parcela de acordo vencida: a régua não cobra acordo, e nada se quebra sozinho. A gestão é avisada uma vez por parcela. */
export async function avisarAcordosVencidos(b: Base, j: { escritorio_id: string }): Promise<number> {
  let avisados = 0
  for (;;) {
    const n = await comEscritorio(b.sql, j.escritorio_id, async (tx) => {
      if (!(await aprovadoresSql(tx)).length) return 0
      const ps = await tx`
        select p.id, p.numero, p.vencimento, p.valor, p.valor_pago, c.id as cobranca_id, c.numero as fatura, c.cliente_id, k.nome from parcela p
        join cobranca c on c.escritorio_id = p.escritorio_id and c.id = p.cobranca_id join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id
        where c.situacao = 'em_acordo' and c.sucessora_id is null and c.arquivado_em is null and p.situacao = 'aberta' and p.vencimento < ${atrasadoAntesDe(hoje())}
        and not exists (select 1 from notificacao n where n.escritorio_id = p.escritorio_id and n.id = 'fin-acordo-' || p.id) order by p.vencimento, p.id limit 100`
      for (const p of ps) {
        const falta = emReais(deReais(p.valor) - deReais(p.valor_pago))
        await avisar(tx, j.escritorio_id, { id: `fin-acordo-${p.id}`, cliente_id: p.cliente_id, titulo: 'Parcela de acordo vencida', corpo: `${p.nome}, acordo ${p.fatura}: a parcela ${p.numero} (${falta}) venceu em ${dataCurta(dia(p.vencimento))}. Fale com o cliente, renegocie ou quebre o acordo.`, acao: { modulo: 'financeiro', cobranca_id: p.cobranca_id } })
        await evento(b, tx, j.escritorio_id, { nome: 'acordo.parcela_vencida', ferramenta: 'cobranca.pausar_regua', cliente_id: p.cliente_id, resultado_ref: p.cobranca_id, texto: `Acordo ${p.fatura}: a parcela ${p.numero} (${falta}) venceu, e a gestão foi avisada`, argumentos_resumo: { parcela_id: p.id } })
      }
      return ps.length
    })
    avisados += n
    if (n < 100) return avisados
  }
}

const O_QUE_ESPERA = {
  resposta: { titulo: 'Contestação sem resposta', texto: (n: string) => `contestou ${n} e ainda espera a resposta. A régua dela está parada. Responda, ou cancele a cobrança` },
  desfecho: { titulo: 'Contestação aceita: decidir o que fazer com o valor', texto: (n: string) => `tinha razão sobre ${n}, e ninguém registrou o que foi feito com o valor. Decida e registre o desfecho` },
  cancelamento: { titulo: 'Contestação aceita, e a cobrança segue em aberto', texto: (n: string) => `tinha razão sobre ${n}, que está em aberto. A régua dela está parada. Cancele a cobrança, ou substitua` },
}
/** Contestação que espera a gestão não fica esquecida: lembra em passos fixos, uma vez em cada. Nada sai ao cliente. */
export async function lembrarContestacoes(b: Base, j: { escritorio_id: string }): Promise<number> {
  let lembradas = 0
  let apos = ''
  for (;;) {
    const ps = await comEscritorio(b.sql, j.escritorio_id, async (tx) => {
      if (!(await aprovadoresSql(tx)).length) return []
      const ls = await tx`
        select p.id, p.extras->'contestacao' as contestacao, c.id as cobranca_id, c.numero, c.situacao, c.extras, c.cliente_id, k.nome from pausa_regua p
        join cobranca c on c.escritorio_id = p.escritorio_id and c.id = p.cobranca_id join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id
        where p.dono = 'contestada' and p.encerrada_em is null and p.id > ${apos} order by p.id limit 200`
      const devidos = ls.flatMap((p) => {
        const espera = esperaDaGestao(p.contestacao, p as never)
        const dias = espera ? diasEntre(diaLocal(espera.desde), hoje()) : 0
        const etapa = etapaDoLembrete(dias)
        return espera && etapa ? [{ p, espera, dias, id: `fin-contestacao-espera-${p.id}-${espera.de}-${etapa}` }] : []
      })
      const ja = new Set(devidos.length ? (await tx`select id from notificacao where id in ${tx(devidos.map((x) => x.id))}`).map((x) => x.id) : [])
      for (const { p, espera, dias, id } of devidos) {
        if (ja.has(id)) continue
        const q = O_QUE_ESPERA[espera.de]
        await avisar(tx, j.escritorio_id, { id, cliente_id: p.cliente_id, titulo: q.titulo, corpo: `Há ${dias} dias: ${p.nome} ${q.texto(p.numero)}.`, acao: { modulo: 'financeiro', cobranca_id: p.cobranca_id } })
        lembradas++
      }
      return ls
    })
    if (ps.length < 200) return lembradas
    apos = ps.at(-1)!.id
  }
}

class PassoRecusado extends Error {}
/** O passo volta inteiro e tenta de novo na próxima rodada; uma cobrança recusada não para as outras. */
async function passoRecusado(b: Base, esc: string, cobranca_id: string, d: string, e: unknown): Promise<number> {
  if (!(e instanceof PassoRecusado)) throw e
  await comEscritorio(b.sql, esc, (tx) => avisar(tx, esc, { id: `fin-regua-recusada-${cobranca_id}-${d}`, titulo: 'A régua não conseguiu pedir aprovação', corpo: e.message, prioridade: 'normal', acao: { modulo: 'financeiro', cobranca_id } }))
  return 0
}

async function darPasso(b: Base, tx: Tx, esc: string, cobranca_id: string, d: string, cfg: { regua: PassoRegua[]; aprovadores: { id: string; papel: string }[] }): Promise<number> {
  const [c] = await tx`select c.*, k.nome as cliente_nome from cobranca c join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id where c.id = ${cobranca_id} for update of c`
  // Pagou, pausou ou virou acordo entre a lista e agora.
  if (!c || (c.situacao !== 'emitida' && c.situacao !== 'paga_parcial') || (c.regua_pausada_ate && dia(c.regua_pausada_ate) >= d) || ehAcordo(c as never)) return 0
  if (!(await tx`select 1 from cobranca where id = ${c.id} ${semPausa(tx, d)}`).length) return 0
  // Há um pagamento esperando a resposta de uma pessoa: ninguém é cobrado enquanto isso.
  // Nem quando a baixa foi dita pelo provedor e ele ainda não avisou: o que falta pode ser só a tarifa.
  if ((await tx`select 1 from recebimento where arquivado_em is null and ((talvez_igual_a is not null and sugestao_cobranca_id = ${c.id}) or (cobranca_id = ${c.id} and entrou_por = 'provedor' and id_externo is null and situacao = 'confirmado' and parte_de is null)) limit 1`).length) return 0
  const vencimento = dia(c.vencimento)
  const p = passoDeHoje(cfg.regua, vencimento, d)
  if (!p) return 0
  // Sem quem decida, o passo não é gravado: gravado, ele nunca mais sairia. Fica para quando houver.
  const adms = cfg.aprovadores.filter((a) => a.papel === 'administrador').map((a) => a.id)
  const pausar = p.quem === 'administrador' && p.tom === 'pausa' && !!c.aviso_formal_em
  if (!cfg.aprovadores.length || (p.quem === 'administrador' && (!adms.length || (!pausar && !!c.aviso_formal_em)))) return 0
  // O aviso formal aprovado e ainda não entregue não conta como dado: nem outro se pede, nem a pausa parcial se propõe em cima dele.
  if (p.quem === 'administrador' && !c.aviso_formal_em && (await tx`select 1 from passo_regua where cobranca_id = ${c.id} and situacao = 'a_escrever' and extras->>'tipo' = 'aviso_formal' limit 1`).length) {
    await avisar(tx, esc, { id: `fin-regua-formal-${c.id}-${p.id}`, cliente_id: c.cliente_id, titulo: 'Aviso formal aprovado e ainda não entregue', corpo: `${c.cliente_nome}, ${c.numero}: entregue o aviso formal ao cliente e registre, ou dispense. A pausa parcial só vem depois dele.`, acao: { modulo: 'financeiro', cobranca_id: c.id } })
    return 0
  }
  // Quem tem crédito aqui não é cobrado: a régua espera uma pessoa abater ou devolver, e avisa uma vez por cobrança.
  const credito = creditoLivre(await tx`select situacao, excedente, valor, credito_retido, cliente_id, talvez_igual_a, arquivado_em from recebimento where cliente_id = ${c.cliente_id} and arquivado_em is null and situacao in ('confirmado','nao_localizado')`)
  if (credito > 0) {
    await avisar(tx, esc, { id: `fin-regua-credito-${c.id}`, cliente_id: c.cliente_id, titulo: 'A régua espera: o cliente tem crédito', corpo: `${c.cliente_nome} tem ${emReais(credito)} de crédito, e ${c.numero} tem ${emReais(deReais(c.valor) - deReais(c.valor_pago))} em aberto. Abata o crédito ou devolva: até lá, nenhum lembrete sai.`, acao: { modulo: 'financeiro', cobranca_id: c.id } })
    return 0
  }
  const passo: L = { id: novoId('pr'), cobranca_id: c.id, cliente_id: c.cliente_id, passo: p.id, dias: p.dias, vencimento }
  const [novo] = await tx`insert into passo_regua (escritorio_id, id, cobranca_id, cliente_id, passo, dias, vencimento, situacao) values (${esc}, ${passo.id}, ${c.id}, ${c.cliente_id}, ${p.id}, ${p.dias}, ${vencimento}, 'avisado') on conflict (escritorio_id, cobranca_id, passo, vencimento) where situacao <> 'expirado' do nothing returning id`
  if (!novo) return 0
  // O passo novo toma o lugar do que ainda esperava decisão.
  await cancelarCartoes(b, tx, esc, c.id, 'A régua andou para o passo seguinte.')

  const falta = deReais(c.valor) - deReais(c.valor_pago)
  const contar = (situacao: string, l: L = {}) => mudar(tx, 'passo_regua', passo.id, { situacao, ...l })
  /** A operação roda no executor em nome do sistema e para na alçada: quem decide e o resumo saem da regra dela. */
  const pedirCartao = async (operacao: 'suspensao.aplicar' | 'cobranca.enviar_lembrete', entrada: L) => {
    await contar('cartao')
    const r = await b.cartoes!.pedir(tx, esc, operacao, entrada)
    if ('recusa' in r) throw new PassoRecusado(`${c.numero}: ${r.recusa}`)
    await contar('cartao', { cartao_id: r.cartao_id })
    return r.cartao_id
  }
  const registrar = (texto: string, dados: L = {}) => evento(b, tx, esc, { nome: 'cobranca.regua', ferramenta: 'cobranca.pausar_regua', cliente_id: c.cliente_id, resultado_ref: c.id, texto: `Régua de ${c.numero} (${p.dias >= 0 ? `D+${p.dias}` : `D${p.dias}`}): ${texto}`, argumentos_resumo: { passo: p.id, ...dados } })
  const aviso = (titulo: string, corpo: string) => avisar(tx, esc, { id: `fin-regua-${passo.id}`, cliente_id: c.cliente_id, titulo, corpo, prioridade: 'normal', acao: { modulo: 'financeiro', cobranca_id: c.id } })
  await tx`update cobranca set regua_etapa = ${p.id} where id = ${c.id}`

  if (p.quem === 'administrador') {
    // A pausa parcial só depois do aviso formal; se ele não saiu, é ele que se propõe de novo.
    const medida = pausar ? 'pausa_parcial' : 'aviso_formal'
    const cartao = await pedirCartao('suspensao.aplicar', { cobranca_id: c.id, medida })
    await registrar(`${medida === 'pausa_parcial' ? 'pausa parcial' : 'aviso formal'} esperando o Administrador`, { cartao_id: cartao })
    return 1
  }
  if (p.tom === 'gestor') {
    await aviso(`${c.cliente_nome} está com atraso`, `${c.numero}: ${emReais(falta)} em aberto desde ${dataCurta(vencimento)}.`)
    await registrar('aviso à gestão')
    return 1
  }
  const [cv] = await tx`select id, canal_resposta_atual, pessoa_id, canal_id from conversa where cliente_id = ${c.cliente_id} and arquivado_em is null and motivo_resolucao is distinct from 'transferida' order by ultima_mensagem_em desc, id limit 1`
  const [pc] = await tx`select case when e.id is not null then e.linha_digitavel when not exists (select 1 from emissao_cobranca x where x.escritorio_id = p.escritorio_id and x.parcela_id = p.id) then p.linha_digitavel end as linha_digitavel, case when e.id is not null then e.pix_copia_cola when not exists (select 1 from emissao_cobranca x where x.escritorio_id = p.escritorio_id and x.parcela_id = p.id) then p.pix_copia_cola end as pix_copia_cola, e.url from parcela p left join emissao_cobranca e on e.escritorio_id = p.escritorio_id and e.parcela_id = p.id and e.situacao = 'emitida' where p.cobranca_id = ${c.id} and p.situacao = 'aberta' order by p.numero limit 1`
  // Sozinha, só para os clientes-piloto: para os outros, vale o cartão.
  const daCategoria = await modoDeEnvioPara(tx, CATEGORIA_COBRANCA, c.cliente_id)
  const modo = p.quem === 'gestor' && daCategoria === 'automatico' ? 'cartao' : daCategoria
  const naoSai = lembreteNaoSai(cv)
  const parado = modo === 'desligado' ? 'desligado' : naoSai ? naoSai.situacao : !(pc?.linha_digitavel || pc?.pix_copia_cola || pc?.url) ? 'a_escrever' : null
  const [pessoa] = cv?.pessoa_id ? await tx`select nome from pessoa where id = ${cv.pessoa_id}` : []
  const contato = primeiroNome(pessoa?.nome ?? c.cliente_nome)
  const texto = textoDoPasso({ texto: p.texto, contato, competencia: c.competencia, vencimento })
  if (parado) {
    const porque = parado === 'desligado' ? 'o envio desta categoria está desligado' : naoSai ? naoSai.porque : 'ainda não há boleto nem Pix emitido'
    // O cliente não foi avisado: o passo guarda o texto, e a cobrança o mostra até alguém escrever ou dispensar.
    await contar(parado, parado === 'a_escrever' ? { extras: { tipo: 'lembrete', texto, porque } } : {})
    await aviso(`Lembrete de cobrança não enviado a ${c.cliente_nome}`, `${c.numero}: ${porque}.`)
    await registrar(`sem envio: ${porque}`)
    return 1
  }
  if (modo === 'cartao') {
    // O cartão mostra a mensagem com o boleto e o Pix de agora; se uma 2ª via os trocar antes da decisão, nasce outro cartão.
    // Se quem recebe mudar até a decisão, a saudação se refaz deste texto, no cartão novo: nunca no que já foi aprovado.
    await contar('cartao', { extras: { modelo: p.texto } })
    const cartao = await pedirCartao('cobranca.enviar_lembrete', { cobranca_id: c.id, passo_id: passo.id, texto })
    await registrar('mensagem esperando aprovação', { cartao_id: cartao })
    return 1
  }
  const m = { id: novoId('ms'), conversa_id: cv!.id, direcao: 'saida', canal: canalDe(cv!.canal_resposta_atual), autor_tipo: 'sistema', autor_id: null, corpo: comDadosParaPagar(texto, pc as never), extras: { tipo: 'mensagem_padronizada', categoria: CATEGORIA_COBRANCA, modo, cobranca_id: c.id } }
  await inserir(tx, esc, 'mensagem', [m])
  await contar('enviado', { mensagem_id: m.id })
  await registrar('mensagem enviada na conversa do cliente', { mensagem_id: m.id })
  return 1
}

/* ---------- Varredura ---------- */

/** O que ficou para trás num escritório (fila fora, conexão ligada depois, queda no meio) volta à fila. */
export async function varrerEscritorio(b: Base, j: { escritorio_id: string }) {
  const esc = j.escritorio_id
  await comEscritorio(b.sql, esc, async (tx) => {
    const emissoes = await tx`
      select m.id from emissao_cobranca m where (
        (m.situacao = 'pendente' and exists (select 1 from conexao_cobranca c where c.situacao = 'ativa'))
        or (m.situacao = 'emitindo' and coalesce(m.reivindicada_em, m.atualizado_em) < now() - ${ARRENDAMENTO}::interval)
        or (m.situacao in ('em_duvida','cancelar') and (m.erro_codigo is null or m.erro_codigo in ('SEM_CONEXAO','NAO_VALE_NO_PROVEDOR','CONSULTA_FALHOU'))))
        and m.atualizado_em < now() - interval '1 minute' order by m.criado_em limit 500`
    for (const e of emissoes) await enfileirar(b.boss, tx, FILAS_FIN.emitir, { escritorio_id: esc, emissao_id: e.id })
    for (const e of await tx`select m.id from emissao_cobranca m join conexao_cobranca x on x.escritorio_id = m.escritorio_id and x.id = m.conexao_id where m.extras ? 'sobrando' and x.situacao <> 'desligada' and m.atualizado_em < now() - interval '5 minutes' order by m.criado_em limit 100`) await enfileirar(b.boss, tx, FILAS_FIN.sobra, { escritorio_id: esc, emissao_id: e.id })
    // Cancelamento que não anda (o provedor fora, sem credencial): o cliente ainda pode pagar o que não se quer mais.
    await tx`update emissao_cobranca set cancelar_desde = case when situacao = 'cancelar' then now() end where (situacao = 'cancelar') <> (cancelar_desde is not null)`
    const presas = await tx`select m.id, m.cobranca_id, m.cliente_id, m.erro, m.id_externo, m.valor_centavos, c.numero from emissao_cobranca m join cobranca c on c.escritorio_id = m.escritorio_id and c.id = m.cobranca_id where m.situacao = 'cancelar' and m.cancelar_desde < now() - ${CANCELAR_PARADO}::interval and not exists (select 1 from notificacao n where n.escritorio_id = m.escritorio_id and n.id = 'fin-cancelar-parado-' || m.id) order by m.cancelar_desde limit 100`
    for (const m of presas) await avisar(tx, esc, { id: `fin-cancelar-parado-${m.id}`, cliente_id: m.cliente_id, titulo: 'Cancelamento parado no provedor', corpo: `${m.numero}: ${emReais(centavos(m.valor_centavos))}${m.id_externo ? ` (${m.id_externo})` : ''} ainda pode estar valendo lá, e o cliente pode pagar. O cancelamento continua sendo tentado: confira no painel do provedor.${m.erro ? ` Último erro: ${m.erro}` : ''}`, acao: { modulo: 'financeiro', cobranca_id: m.cobranca_id } })
    const avisos = await tx`select id from evento_provedor where situacao in ('recebido','falhou') and atualizado_em < now() - interval '1 minute' and criado_em > now() - interval '7 days' order by criado_em limit 500`
    for (const e of avisos) await enfileirar(b.boss, tx, FILAS_FIN.aviso, { escritorio_id: esc, evento_id: e.id })
    // Depois de sete dias a varredura para de insistir: alguém precisa saber.
    const desistidos = await tx`select v.id, v.tipo, v.resultado, x.nome from evento_provedor v join conexao_cobranca x on x.escritorio_id = v.escritorio_id and x.id = v.conexao_id where v.situacao in ('recebido','falhou') and v.criado_em <= now() - interval '7 days' and not exists (select 1 from notificacao n where n.escritorio_id = v.escritorio_id and n.id = 'fin-aviso-parado-' || v.id) order by v.criado_em limit 100`
    for (const v of desistidos) await avisar(tx, esc, { id: `fin-aviso-parado-${v.id}`, titulo: 'Aviso do provedor sem tratamento', corpo: `${v.nome}: o aviso ${v.tipo} não foi processado em sete dias e não será tentado de novo. Confira o pagamento no painel do provedor.${v.resultado ? ` Último erro: ${v.resultado}` : ''}`, acao: { modulo: 'financeiro', evento_id: v.id } })
    const lotes = await tx`select id from lote_faturamento where situacao = 'aprovado' and atualizado_em < now() - interval '5 minutes' limit 5`
    for (const l of lotes) await enfileirar(b.boss, tx, FILAS_FIN.lote, { escritorio_id: esc, lote_id: l.id })
    if (b.notas) {
      const notas = await tx`select id from nota_servico_escritorio where emissao in ('pendente','emitindo','em_duvida','cancelando') and atualizado_em < now() - interval '2 minutes' order by criado_em limit 500`
      for (const n of notas) await enfileirar(b.boss, tx, FILAS_FIN.nota, { escritorio_id: esc, nota_id: n.id })
    }
  })
}

/** Um job por escritório com trabalho: um não atrasa o outro. */
export async function distribuir(b: Base, fila: string) {
  const es = await b.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select escritorio_id from heild_interno.escritorios_do_financeiro()`
  })
  for (const e of es) await b.boss.send(fila, { escritorio_id: e.escritorio_id })
  return es.length
}
