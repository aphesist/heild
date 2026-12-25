import { randomUUID } from 'node:crypto'
import { cartaoAutoriza } from '@heild/cofre'
import { ErroAindaSaindo, ErroForaDaVez, ErroRegra, hashDe, nomeDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { avisarDoQueConsta, avisarSemEnvio, pessoaDa, quemCuida } from './avisos.ts'
import { acharCapacidade, comEscritorio, confirmarCredencial, contexto, ctxSistema, ESPERAS_SEGUNDOS, escolherCredencial, exigirEnsaiado, facilidades, lerCliente, mais, traduzirErro, type Dependencias, type Escolhida, type Linha } from './base.ts'
import { acharConexao } from './conexoes.ts'
import { ErroConector, RESPOSTAS_DE_NEGOCIO, type Capacidade, type Cliente, type CodigoConector, type Consulta, type DefinicaoConector, type Envio, type PedidoChamada, type RespostaChamada } from './contrato.ts'
import { cobrado, consumirRitmo, devolverCusto, reservarCusto } from './limites.ts'
import { anotarFalha, anotarSucesso, avisarFilaMorta } from './saude.ts'

interface Preparo {
  def: DefinicaoConector
  cap: Consulta | Envio
  conexao: Linha
  cliente: Cliente | null
  credencial: Escolhida | null
  execucao_id: string
  custo: number
  tentativa: number
  cartao: { id: string; entrada: Record<string, unknown> } | null
}

/** Falha que garante que o efeito NÃO saiu: pode repetir sem perguntar a ninguém. */
const NAO_SAIU = new Set(['CREDENCIAL', 'LIMITE_EXTERNO', 'TETO_CUSTO', 'RECUSADO', 'CAPTCHA', 'DA_CIENCIA', 'AGUARDANDO_ENSAIO', 'CONEXAO_INATIVA', 'ENTRADA_INVALIDA', 'CONECTOR_DESCONHECIDO', ...RESPOSTAS_DE_NEGOCIO])

/** Consulta ou envio, na hora. Captura não passa por aqui: ela tem cursor e fila. */
export async function chamar<S = unknown>(d: Dependencias, p: PedidoChamada, ctx?: ContextoExec): Promise<RespostaChamada<S>> {
  const { def, cap } = acharCapacidade(d, p.conector, p.capacidade)
  if (cap.tipo === 'captura') throw new ErroConector('ENTRADA_INVALIDA', `${cap.nome} é captura: roda pela agenda, não por chamada.`)
  exigirEnsaiado(d, def)
  const v = cap.entrada.safeParse(p.entrada)
  if (!v.success) throw new ErroConector('ENTRADA_INVALIDA', v.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; '))
  // Daqui em diante vale a entrada conferida: é ela que sai, e é dela que o cartão tem de ser.
  const q = { ...p, entrada: v.data as Record<string, unknown> }
  const r = cap.tipo === 'consulta' ? await consultar(d, def, cap, q.entrada, q, ctx) : await enviar(d, def, cap, q.entrada, q, ctx)
  return r as RespostaChamada<S>
}

/**
 * Ciência e ato irreversível só com o cartão aprovado por uma pessoa, desta ferramenta e com esta
 * mesma entrada, conferido no banco (C7). O cofre confere de novo antes de usar o certificado.
 */
const cartaoServe = async (d: Dependencias, tx: Tx, cap: Capacidade, p: PedidoChamada) => {
  if (!cap.cartao) return true
  if (!(await cartaoAutoriza(tx, { cartao_id: p.cartao_id, ferramenta: cap.cartao.ferramenta, cliente_id: p.cliente_id ?? null, entrada: p.entrada, chaves_do_selo: d.chaves_do_selo }))) return false
  // O que vem do motor já passou pela conferência dele, e passa de novo na porta de saída.
  return p.ao_sair ? true : !(await recusaDoMotor(d, tx, p.cartao_id!, false))
}

/** Por que o motor não deixaria este ato sair agora, ou nulo. */
const recusaDoMotor = (d: Dependencias, tx: Tx, cartao_id: string, revalidar: boolean) =>
  d.conferir_ato(tx, { cartao_id, revalidar }).then(
    () => null,
    (e: unknown) => {
      if (e instanceof ErroRegra) return e
      throw e
    },
  )

async function exigirCartao(d: Dependencias, tx: Tx, cap: Capacidade, p: PedidoChamada) {
  if (await cartaoServe(d, tx, cap, p)) return
  throw new ErroConector('DA_CIENCIA', cap.da_ciencia ? 'Esta consulta conta como ciência no órgão e precisa da aprovação de uma pessoa, para estes mesmos dados.' : 'Este envio não tem volta e precisa da aprovação de uma pessoa, para estes mesmos dados.')
}

/**
 * A reserva do motor ainda é desta execução? O job expirado na fila põe a execução em `falhou` com o worker
 * ainda vivo, e uma pessoa pode desistir dela nesse meio tempo. A linha fica presa até a posse gravar
 * `pode_ter_saido`. Quem desiste (`desistirDaExecucaoParada`) prende as mesmas duas, na mesma ordem: a do
 * envio e depois esta. O pedido da fila não tem reserva de quem conferir, e a do envio basta para ele.
 */
async function exigirReserva(tx: Tx, p: PedidoChamada, chave: string) {
  if (!p.reserva) return
  if (p.reserva.chave !== chave) throw new ErroConector('ENTRADA_INVALIDA', 'A chave do passo não é a deste envio.')
  const [f] = await tx`select 1 from efeito_externo where chave = ${chave} and execucao_id = ${p.reserva.execucao_id} and estado = 'reservado' for update`
  if (!f) throw new ErroConector('ENTRADA_INVALIDA', 'Este envio não está mais reservado para esta execução: alguém desistiu dele ou pediu outro. Nada saiu.')
}

/**
 * A última conferência, logo antes de mandar. O pedido do motor passa pela porta dele; o da fila
 * (`rotina.reprocessar`), pela mesma conferência do cartão e do que o procedimento confere no banco.
 */
async function abrirPorta(d: Dependencias, cap: Envio, p: PedidoChamada) {
  if (p.ao_sair) {
    // O motor sabe o que a recusa dele quer dizer; aqui basta que nada saiu, e que a culpa não é do órgão.
    await p.ao_sair().catch((e: unknown) => {
      if (e instanceof ErroRegra || e instanceof ErroForaDaVez || e instanceof ErroAindaSaindo) throw new ErroConector('ENTRADA_INVALIDA', e instanceof ErroRegra ? e.message : 'Este envio não é mais desta tentativa. Nada saiu.')
      throw e
    })
  } else if (cap.cartao && p.cartao_id) {
    const recusa = await comEscritorio(d.sql, p.escritorio_id, (tx) => recusaDoMotor(d, tx, p.cartao_id!, true))
    if (recusa) throw new ErroConector('DA_CIENCIA', recusa.message)
  }
}

const motivoDe = (p: PedidoChamada) => p.acima_do_teto?.motivo ?? p.forcar?.motivo ?? null

async function preparar(d: Dependencias, tx: Tx, def: DefinicaoConector, cap: Consulta | Envio, conexao: Linha, p: PedidoChamada, execucao: { id: string; tentativa: number }, so_pergunta = false): Promise<Preparo> {
  if (!so_pergunta) await exigirCartao(d, tx, cap, p)
  const cliente = await lerCliente(tx, p.cliente_id ?? null)
  const credencial = await escolherCredencial(d, tx, def, cap, conexao, cliente?.id ?? null)
  const custo = await reservarCusto(d, tx, def, cap, conexao, cliente?.id ?? null, Boolean(p.acima_do_teto))
  await consumirRitmo(d, tx, def, cap, conexao, cliente)
  return { def, cap, conexao, cliente, credencial, execucao_id: execucao.id, custo, tentativa: execucao.tentativa, cartao: cap.cartao && p.cartao_id ? { id: p.cartao_id, entrada: p.entrada } : null }
}

const contextoDe = (d: Dependencias, x: Preparo, ao_pedir?: (metodo: string) => void) => contexto(d, { ao_pedir, def: x.def, cap: x.cap, conexao: x.conexao, execucao_id: x.execucao_id, cliente: x.def.escopo === 'global' ? null : x.cliente, credencial: x.credencial, tempo_ms: x.cap.tempo_ms ?? 60_000, cartao: x.cartao })

/** O teto recusa DEPOIS de gravar o aviso dele: a transação fecha, e só então o erro sobe. */
async function ateOTeto<T>(f: () => Promise<T>): Promise<T | { recusa: ErroConector }> {
  try {
    return await f()
  } catch (e) {
    if (e instanceof ErroConector && e.codigo === 'TETO_CUSTO') return { recusa: e }
    throw e
  }
}

/** Confere a saída contra o esquema: fora dele é mudança do outro lado, nunca dado (08, 2.5). */
function conferirSaida(x: Pick<Preparo, 'def' | 'cap'>, bruto: unknown) {
  const v = x.cap.saida.safeParse(bruto)
  if (!v.success) throw new ErroConector('ESQUEMA_EXTERNO', `${x.def.nome} respondeu num formato que não conhecemos (${v.error.issues.slice(0, 3).map((i) => i.path.join('.') || 'resposta').join(', ')}).`)
  return v.data as unknown
}

/** Falha da fonte: só ela abre a porta para a resposta vencida. Credencial, teto e recusa, não. */
const FONTE_CAIU = new Set<CodigoConector>(['INDISPONIVEL', 'LIMITE_EXTERNO', 'ESQUEMA_EXTERNO', 'CAPTCHA'])

interface Guardada {
  dados: unknown
  execucao_id: string | null
  guardada_em: Date
  expira_em: Date
}

/** A resposta guardada: por escritório, ou da plataforma quando o conector é global (dado público). */
function guardaDe(d: Dependencias, def: DefinicaoConector, cap: Consulta, chave: string, escritorio_id: string) {
  const global = def.escopo === 'global'
  return {
    ler: async (tx: Tx, vencida = false): Promise<Guardada | null> => {
      const ate = vencida ? tx`servir_ate` : tx`expira_em`
      const [c] = global
        ? await tx`select resposta, guardada_em, expira_em from conector_cache_global where conector_id = ${def.id} and capacidade = ${cap.nome} and chave = ${chave} and ${ate} > ${d.agora()}`
        : await tx`select resposta, guardada_em, expira_em from conexao_cache where conector_id = ${def.id} and capacidade = ${cap.nome} and chave = ${chave} and ${ate} > ${d.agora()}`
      if (!c) return null
      const r = c.resposta as { dados: unknown; execucao_id?: string }
      return { dados: r.dados, execucao_id: r.execucao_id ?? null, guardada_em: new Date(c.guardada_em as string), expira_em: new Date(c.expira_em as string) }
    },
    gravar: async (tx: Tx, dados: unknown, execucao_id: string, em: Date) => {
      if (!cap.cache_segundos) return
      const expira = mais(em, cap.cache_segundos)
      const servir = mais(expira, cap.dado_vencido?.ate_segundos ?? 0)
      // Na guarda comum não fica rastro de quem perguntou: nem o id da execução do escritório.
      if (global)
        await tx`
          insert into conector_cache_global (conector_id, capacidade, chave, resposta, guardada_em, expira_em, servir_ate) values (${def.id}, ${cap.nome}, ${chave}, ${tx.json({ dados } as never)}, ${em}, ${expira}, ${servir})
          on conflict (conector_id, capacidade, chave) do update set resposta = excluded.resposta, guardada_em = excluded.guardada_em, expira_em = excluded.expira_em, servir_ate = excluded.servir_ate`
      else
        await tx`
          insert into conexao_cache (escritorio_id, conector_id, capacidade, chave, resposta, guardada_em, expira_em, servir_ate) values (${escritorio_id}, ${def.id}, ${cap.nome}, ${chave}, ${tx.json({ dados, execucao_id } as never)}, ${em}, ${expira}, ${servir})
          on conflict (escritorio_id, conector_id, capacidade, chave) do update set resposta = excluded.resposta, guardada_em = excluded.guardada_em, expira_em = excluded.expira_em, servir_ate = excluded.servir_ate`
    },
  }
}

/** Consultas globais em andamento neste processo: quem pede o mesmo enquanto isso espera a mesma resposta. */
const emVoo = new WeakMap<Dependencias, Map<string, Promise<unknown>>>()
async function juntar(d: Dependencias, chave: string, f: () => Promise<unknown>): Promise<{ dados: unknown; carona: boolean }> {
  const voos = emVoo.get(d) ?? new Map<string, Promise<unknown>>()
  emVoo.set(d, voos)
  const voo = voos.get(chave)
  if (voo) return { dados: await voo, carona: true }
  const meu = f()
  voos.set(chave, meu)
  try {
    return { dados: await meu, carona: false }
  } finally {
    voos.delete(chave)
  }
}

async function consultar(d: Dependencias, def: DefinicaoConector, cap: Consulta, entrada: Record<string, unknown>, p: PedidoChamada, ctx?: ContextoExec): Promise<RespostaChamada> {
  const global = def.escopo === 'global'
  // O ambiente entra na chave: a resposta fictícia do ambiente de teste não pode ser servida em produção.
  const chaveDe = (conexao: Linha) => hashDe({ v: def.versao_adaptador, a: conexao.ambiente, c: global || cap.mesmo_para_todos ? null : (p.cliente_id ?? null), e: entrada })
  const guardaDa = (conexao: Linha) => guardaDe(d, def, cap, chaveDe(conexao), p.escritorio_id)
  const inicio = Date.now()
  const anotar = (tx: Tx, id: string, conexao: Linha, o: { situacao: 'ok' | 'em_andamento'; custo: number; do_cache: boolean }) => tx`
    insert into conexao_execucao (escritorio_id, id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, situacao, tentativas, custo_centavos, tabela_ref, cartao_id, pedido_por, motivo, do_cache, terminado_em)
    values (${p.escritorio_id}, ${id}, ${d.agora()}, ${conexao.id}, ${def.id}, ${cap.nome}, 'consulta', ${def.versao_adaptador}, ${p.cliente_id ?? null}, ${o.situacao}, 1, ${o.custo}, ${cap.custo?.tabela_ref ?? null}, ${p.cartao_id ?? null}, ${ctx ? nomeDoAtor(ctx.ator) : 'Sistema'}, ${motivoDe(p)}, ${o.do_cache}, ${o.situacao === 'ok' ? d.agora() : null})`
  /** A resposta guardada também conta quem perguntou, quando a guarda é de todos. */
  const servir = async (tx: Tx, conexao: Linha, g: Guardada, vencido: RespostaChamada['vencido']): Promise<RespostaChamada> => {
    const execucao_id = global || !g.execucao_id ? randomUUID() : g.execucao_id
    if (global) await anotar(tx, execucao_id, conexao, { situacao: 'ok', custo: 0, do_cache: true })
    return { dados: g.dados, cache: true, obtido_em: g.guardada_em, vencido, repetido: false, custo_centavos: 0, execucao_id }
  }
  /** Última resposta da fonte, marcada, se a consulta deixa e quem pediu aceita. */
  const seAceitaVencido = async (erro: ErroConector, conexao?: Linha): Promise<RespostaChamada | null> => {
    if (!p.aceita_vencido || p.forcar || !cap.dado_vencido || !FONTE_CAIU.has(erro.codigo)) return null
    return comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      const daVez = conexao ?? (await acharConexao(d, tx, def, p.escritorio_id, p.conexao_id))
      const g = await guardaDa(daVez).ler(tx, true)
      return g && servir(tx, daVez, g, g.expira_em > d.agora() ? null : { desde: g.expira_em, motivo: erro.codigo })
    })
  }
  let passo: { pronta: RespostaChamada } | { recusa: ErroConector } | { x: Preparo }
  try {
    passo = await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      const conexao = await acharConexao(d, tx, def, p.escritorio_id, p.conexao_id)
      if (cap.cache_segundos && !p.forcar) {
        const g = await guardaDa(conexao).ler(tx)
        if (g) return { pronta: await servir(tx, conexao, g, null) }
      }
      const id = randomUUID()
      const x = await ateOTeto(() => preparar(d, tx, def, cap, conexao, p, { id, tentativa: 1 }))
      if ('recusa' in x) return x
      await anotar(tx, id, conexao, { situacao: 'em_andamento', custo: x.custo, do_cache: false })
      return { x }
    })
  } catch (e) {
    // O ritmo da fonte acabou antes de sair daqui.
    const vencida = e instanceof ErroConector ? await seAceitaVencido(e) : null
    if (vencida) return vencida
    throw e
  }
  if ('recusa' in passo) throw passo.recusa
  if ('pronta' in passo) return passo.pronta
  const { x } = passo
  const buscar = async () => conferirSaida(x, await cap.executar(entrada as never, contextoDe(d, x)))
  try {
    const { dados, carona } = global ? await juntar(d, `${def.id}|${cap.nome}|${chaveDe(x.conexao)}`, buscar) : { dados: await buscar(), carona: false }
    const em = d.agora()
    const custo = carona ? 0 : x.custo
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      if (carona) await devolverCusto(d, tx, def, x.conexao, x.cliente?.id ?? null, x.custo)
      else await guardaDa(x.conexao).gravar(tx, dados, x.execucao_id, em)
      await tx`update conexao_execucao set situacao = 'ok', do_cache = ${carona}, custo_centavos = ${custo}, duracao_ms = ${Date.now() - inicio}, terminado_em = ${em} where id = ${x.execucao_id}`
      await anotarSucesso(d, tx, def, x.conexao)
    })
    await confirmar(d, x)
    return { dados, cache: carona, obtido_em: em, vencido: null, repetido: false, custo_centavos: custo, execucao_id: x.execucao_id }
  } catch (e) {
    const erro = traduzirErro(e)
    d.registrar({ conector: def.id, capacidade: cap.nome, codigo: erro.codigo, externo: erro.codigo_externo })
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      // "Não existe" e "ainda não saiu" são respostas: a chamada deu certo, e o código diz o quê.
      const respondeu = RESPOSTAS_DE_NEGOCIO.has(erro.codigo)
      await fecharComErro(d, tx, x, erro, respondeu ? 'ok' : 'falhou', Date.now() - inicio)
      if (respondeu) await anotarSucesso(d, tx, def, x.conexao)
    })
    const vencida = await seAceitaVencido(erro, x.conexao)
    if (vencida) return vencida
    throw erro
  }
}

async function fecharComErro(d: Dependencias, tx: Tx, x: Preparo, erro: ErroConector, situacao: 'ok' | 'falhou' | 'em_duvida' | 'na_fila' | 'morta', duracao_ms: number, proxima_em: Date | null = null) {
  const devolve = !cobrado(erro)
  if (devolve) await devolverCusto(d, tx, x.def, x.conexao, x.cliente?.id ?? null, x.custo)
  await tx`
    update conexao_execucao set situacao = ${situacao}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, codigo_externo = ${erro.codigo_externo}, duracao_ms = ${duracao_ms},
      custo_centavos = ${devolve ? 0 : x.custo}, proxima_em = ${proxima_em}, em_execucao_ate = null, terminado_em = ${situacao === 'na_fila' ? null : d.agora()}
    where id = ${x.execucao_id}`
  if (erro.codigo === 'INDISPONIVEL' || erro.codigo === 'ESQUEMA_EXTERNO') await anotarFalha(d, tx, x.def, x.conexao, erro)
}

type Posse = { recusa: ErroConector } | { pronto: { dados: unknown; execucao_id: string; em: Date; envio?: { cartao_id: string | null }; aprovacao_a_conferir?: string } } | { x: Preparo; conferir: boolean; duvida: boolean; negada: boolean; vista: string | null; informado: string | null; decisao: Linha | null; so_pergunta: boolean; automatica: boolean; aprovada: boolean; pedido: Pedido; desde: Date | null; pessoa_id: string | null; ultima: Resposta | null; antes: Linha }

/** O que está sendo enviado, ou perguntado: na pergunta, é o que a linha do envio guarda. */
type Pedido = { entrada: Record<string, unknown>; cliente_id: string | null; cartao_id: string | null }

/** Perguntado, o órgão não mostra o envio, e nada mais sai desta vez. Para o motor é o "lá não chegou". */
export class NaoAparece extends ErroConector {
  constructor(mensagem: string) {
    super('EM_DUVIDA', mensagem)
  }
}

/** O que o órgão respondeu à última pergunta, se nada saiu depois. Sem código: ele não mostra o envio. */
interface Resposta {
  em: string
  codigo: CodigoConector | null
  texto: string | null
  codigo_externo: string | null
}
/** O órgão conta pergunta repetida da mesma nota como consumo indevido: entre uma resposta e outra pergunta, no mínimo isto. */
export const ENTRE_PERGUNTAS_SEGUNDOS = 600
/**
 * Para enviar por cima do "não aparece", ele tem de ser desta mesma retomada (quem retoma pergunta e envia em
 * seguida). Mais velho que isto, alguém pode ter registrado o contrário por fora, e o órgão é perguntado.
 */
const MESMA_RETOMADA_SEGUNDOS = 60
/** A resposta que ainda vale por uma pergunta nova. Pergunta que ficou sem resposta não conta: pode ser refeita. */
const recente = (r: unknown, agora: Date): Resposta | null => (r && new Date((r as Resposta).em) > mais(agora, -ENTRE_PERGUNTAS_SEGUNDOS) ? (r as Resposta) : null)
const RESPOSTA_DO_ORGAO = new Set<CodigoConector>(['RECUSADO', 'ESQUEMA_EXTERNO', 'LIMITE_EXTERNO', 'NAO_ENCONTRADO', 'DADO_NAO_PUBLICADO', 'PRAZO_ENCERRADO'])
const horaEm = (em: string) => new Date(em).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })

/** A ordem que estava na fila quando a pergunta automática passou na frente: volta para lá depois dela. */
interface Ordem {
  resolucao: Linha | null
  em: string | null
  tentativas: number
}
/** Da decisão guardada, só o protocolo informado continua valendo sozinho. O "não saiu" vale para a ordem que o trouxe. */
export const soProtocolo = (r: Linha | null | undefined): Linha | null => {
  if (r?.saiu !== true) return null
  const { so_perguntar: _, ordem: __, ...resto } = r
  return resto
}
const soProtocoloJson = (tx: Tx, r: Linha | null | undefined) => {
  const fica = soProtocolo(r)
  return fica ? tx.json(fica as never) : null
}

/** Um envio que foi para fora (`conexao_execucao.saidas`), gravado antes de sair. */
export interface Saida {
  /** Nula: saiu antes de a Heild guardar isto, e não há como reconhecê-lo. */
  marca: string | null
  cartao_id: string | null
  entrada: Record<string, unknown>
  em: string
}
/** Qual dos envios nossos tem esta marca. Nulo: nenhum, ou não se sabe a marca. */
export const saidaDaMarca = (saidas: unknown, marca: string | null | undefined): Saida | null => (marca && Array.isArray(saidas) ? ((saidas as Saida[]).findLast((s) => s.marca === marca) ?? null) : null)
/**
 * De quem é o envio que o órgão tem: do cartão tal, ou (nulo) de fora. Nada, quando não se sabe: a resposta não
 * o identifica, ou algum envio nosso saiu sem deixar a marca. Não saber não é o mesmo que "de fora".
 */
export const donoDoEnvio = (saidas: unknown, marca: string | null | undefined): { envio?: { cartao_id: string | null } } => {
  const nossa = saidaDaMarca(saidas, marca)
  if (!marca || (!nossa && Array.isArray(saidas) && (saidas as Saida[]).some((s) => s.marca === null))) return {}
  return { envio: { cartao_id: nossa?.cartao_id ?? null } }
}
/**
 * As aprovações a conferir quando o órgão tem o ato: a de quem enviou, ou nenhuma, se veio de fora. Sem saber de qual
 * envio é, a de cada um que saiu: a linha guarda só o último pedido, e o que chegou pode ser o de antes dele.
 */
export const aprovacoesDoEnvio = (saidas: unknown, marca: string | null | undefined, pedido: string | null): { cartoes: (string | null)[]; incerto: boolean } => {
  const { envio } = donoDoEnvio(saidas, marca)
  if (envio) return { cartoes: [envio.cartao_id], incerto: false }
  const sairam = Array.isArray(saidas) ? [...new Set((saidas as Saida[]).map((s) => s.cartao_id))] : []
  return sairam.length ? { cartoes: sairam, incerto: true } : { cartoes: [pedido], incerto: false }
}

/**
 * Dois envios que se contradizem (confirmar e desconhecer a mesma nota) nunca saem os dois: o primeiro
 * que saiu, ou que pode ter saído, fecha a porta do outro. A trava é uma só para o grupo inteiro.
 */
async function exigirSemContrario(tx: Tx, cap: Envio, entrada: Record<string, unknown>, conexao: Linha, chave: string) {
  const grupo = cap.excludentes?.(entrada as never)
  if (!grupo) return
  await tx`select pg_advisory_xact_lock(hashtextextended(${[conexao.escritorio_id, conexao.id, cap.nome, ...[...grupo].sort()].join('|')}, 0))`
  const [outro] = await tx`
    select situacao from conexao_execucao
    where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and chave = any(${grupo.filter((c) => c !== chave)}) and (situacao in ('ok', 'na_fila', 'em_andamento') or pode_ter_saido) limit 1`
  if (outro) throw new ErroConector('RECUSADO', outro.situacao === 'ok' ? 'Este documento já tem um registro contrário a este. Nada foi enviado.' : 'Um envio contrário a este já saiu e o órgão ainda não confirmou. Resolva aquele primeiro; nada foi enviado.')
}

/**
 * A pessoa viu esta recusa ao mandar repetir? O banco e o órgão podem não ter a mesma lista (o órgão do
 * estado recebe depois), então basta que cada registro desta esteja no que ela viu. Um a mais é recusa nova.
 */
const jaVista = (codigo: string | null, vista: string | null) => Boolean(codigo && vista) && codigo!.split(',').every((c) => vista!.split(',').includes(c))

/** O banco já tem o registro contrário: a mesma recusa do órgão, e a mesma saída para quem já a viu. */
async function exigirSemImpedimento(tx: Tx, cap: Envio, entrada: Record<string, unknown>, cliente_id: string | null, vista: string | null, agora: Date) {
  const erro = await cap.impedimento?.(tx, { entrada: entrada as never, cliente_id, agora })
  if (erro && !(jaVista(erro.codigo_externo, vista) && cap.recusaVencivel?.(erro.codigo_externo!))) throw erro
}

/**
 * Envio: a linha da chave natural é a trava. Quem chega com a mesma chave recebe a resposta já dada,
 * ou espera, ou (se o anterior caiu no meio) pergunta ao fornecedor antes de repetir.
 *
 * O envio em dúvida cuja aprovação não vale mais (o selo saiu da lista, a execução foi cancelada) ainda se
 * resolve: perguntar não envia nada, então não pede cartão. Chegou, conclui; não aparece, para e diz. É o
 * mesmo caminho de quem só quer saber: a ronda, o motor e o pedido novo da mesma nota.
 */
async function enviar(d: Dependencias, def: DefinicaoConector, cap: Envio, entrada: Record<string, unknown>, p: PedidoChamada, ctx?: ContextoExec, naFila = false, perguntar = false): Promise<RespostaChamada> {
  const chave = cap.chave(entrada as never)
  if (!chave || chave.length > 300) throw new ErroConector('ENTRADA_INVALIDA', 'O envio não tem uma chave válida.')
  const inicio = Date.now()
  const tempo = cap.tempo_ms ?? 60_000
  const posse = await comEscritorio(d.sql, p.escritorio_id, async (tx): Promise<Posse> => {
    const conexao = await acharConexao(d, tx, def, p.escritorio_id, p.conexao_id)
    const agora = d.agora()
    await tx`
      insert into conexao_execucao (escritorio_id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, chave, entrada, situacao, cartao_id, pedido_por, motivo)
      values (${p.escritorio_id}, ${agora}, ${conexao.id}, ${def.id}, ${cap.nome}, 'envio', ${def.versao_adaptador}, ${p.cliente_id ?? null}, ${chave}, ${tx.json(entrada as never)}, 'na_fila', ${p.cartao_id ?? null}, ${ctx ? nomeDoAtor(ctx.ator) : 'Sistema'}, ${motivoDe(p)})
      on conflict (escritorio_id, conexao_id, capacidade, chave) where chave is not null do nothing`
    const [l] = await tx`select * from conexao_execucao where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and chave = ${chave} for update`
    const linha = l!
    await exigirReserva(tx, p, chave)
    if (linha.situacao === 'ok') return { pronto: { dados: linha.resposta, execucao_id: linha.id, em: new Date(linha.terminado_em ?? agora), ...(linha.resposta?.envio ? { envio: linha.resposta.envio as { cartao_id: string | null } } : {}), ...(linha.aprovacao_a_conferir ? { aprovacao_a_conferir: linha.aprovacao_a_conferir as string } : {}) } }
    // Uma pessoa conferiu no portal que entrou. Sem a quem perguntar, conclui com o protocolo dela; havendo,
    // o órgão é perguntado, e só ele conclui. De um jeito ou de outro, não sai de novo.
    const informado = linha.resolucao?.saiu ? String(linha.resolucao.protocolo ?? 'sem número') : null
    if (informado && cap.conferidoPorPessoa && !cap.consultar) {
      const dados = conferirSaida({ def, cap }, cap.conferidoPorPessoa({ protocolo: informado }))
      await concluirEnvio(d, tx, { def, cap, conexao, entrada: linha.entrada, cartao_id: linha.cartao_id, cliente_id: linha.cliente_id, execucao_id: linha.id, dados, duracao_ms: null })
      return { pronto: { dados, execucao_id: linha.id, em: agora } }
    }
    // Só perguntar não registra nada: um ato contrário não impede saber se este entrou.
    const soPediuPergunta = perguntar || (naFila && linha.resolucao?.so_perguntar === true)
    if (!soPediuPergunta) await exigirSemContrario(tx, cap, entrada, conexao, chave)
    // A recusa que a pessoa viu e mandou passar por cima está na decisão dela, e não na linha: quem só
    // disse que não saiu, sem dizer que recusa viu, não autoriza nada por cima do que há lá.
    // E a pergunta automática não usa decisão nenhuma: a de antes foi sobre o que havia antes.
    const negada = !soPediuPergunta && linha.resolucao?.saiu === false
    const agoraVista = negada && typeof linha.resolucao.recusa_vista === 'string' ? (linha.resolucao.recusa_vista as string) : null
    // O banco e o órgão podem mostrar contrários diferentes, um de cada vez: o que ela já viu neste envio
    // soma, senão as duas recusas se revezam e ele nunca sai da lista do que parou.
    const soma = agoraVista && cap.recusaVencivel?.(agoraVista) ? [...new Set([...(linha.recusas_vistas as string[]), ...agoraVista.split(',')])].sort() : null
    const vista = soma?.join(',') ?? agoraVista
    if (linha.situacao === 'em_andamento' && new Date(linha.em_execucao_ate).getTime() > agora.getTime()) throw new ErroConector('INDISPONIVEL', 'Este mesmo envio já está em andamento.', { tentar_de_novo_em: new Date(linha.em_execucao_ate), codigo_externo: 'EM_ANDAMENTO' })
    // Em andamento com o prazo vencido: o processo caiu no meio. É dúvida, como o tempo esgotado.
    const duvida = linha.pode_ter_saido as boolean
    // Sem quem perguntar, vale a palavra de quem conferiu. Com, a pergunta é feita do mesmo jeito.
    if (duvida && !cap.consultar && !negada) {
      if (linha.situacao !== 'em_duvida') {
        await tx`update conexao_execucao set situacao = 'em_duvida', em_execucao_ate = null, proxima_em = null where id = ${linha.id}`
        await avisarFilaMorta(d, tx, def, conexao, { chave: linha.id, oque: cap.descricao.toLowerCase(), erro: 'O envio pode ter saído antes de uma queda e não há como conferir daqui.', cliente_id: linha.cliente_id })
      }
      return { pronto: { dados: EM_DUVIDA, execucao_id: linha.id, em: agora } }
    }
    // Nada nosso saiu: com o contrário já no banco, nem se pergunta. Em dúvida, o órgão é perguntado antes,
    // porque só ele a encerra; o banco é conferido de novo logo antes de sair.
    if (!informado && !duvida) await exigirSemImpedimento(tx, cap, entrada, (p.cliente_id ?? null) as string | null, vista, agora)
    const aprovada = duvida || informado ? await cartaoServe(d, tx, cap, p) : true
    // O envio pode ter chegado, e só se repete sozinho onde repetir não faz dois atos. Nos outros, só a pergunta sai.
    const esperaPessoa = duvida && !negada && !informado && !cap.repetir_e_seguro && !cap.repetivel
    const so_pergunta = Boolean(cap.consultar) && (soPediuPergunta || !aprovada || esperaPessoa)
    const pedido: Pedido = so_pergunta ? { entrada: linha.entrada, cliente_id: linha.cliente_id, cartao_id: linha.cartao_id } : { entrada, cliente_id: p.cliente_id ?? null, cartao_id: p.cartao_id ?? linha.cartao_id }
    const x = await ateOTeto(() => preparar(d, tx, def, cap, conexao, { ...p, ...pedido }, { id: linha.id, tentativa: Number(linha.tentativas) + 1 }, so_pergunta))
    if ('recusa' in x) {
      if (!naFila) await tx`update conexao_execucao set situacao = ${duvida ? 'em_duvida' : 'falhou'}, erro_codigo = ${duvida ? linha.erro_codigo : x.recusa.codigo}, erro_texto = ${x.recusa.message}, terminado_em = ${(duvida && linha.terminado_em) || agora} where id = ${linha.id}`
      return x
    }
    // O ato que tem contrário nunca sai sem perguntar: outro programa pode ter registrado o oposto.
    const guardada = duvida || informado ? recente(linha.ultima_resposta, agora) : null
    // Se daqui pode sair um envio, o "não aparece" só vale fresco. E quem manda passar por cima de uma recusa
    // pede a lista de agora: outro registro pode ter entrado depois da que a pessoa viu.
    const podeSair = !so_pergunta && !informado
    const velha = guardada && (guardada.codigo === null ? podeSair && new Date(guardada.em) <= mais(agora, -MESMA_RETOMADA_SEGUNDOS) : negada && guardada.codigo === 'RECUSADO')
    const ultima = velha ? null : guardada
    const conferir = so_pergunta || ((duvida || Boolean(cap.excludentes) || Boolean(informado)) && Boolean(cap.consultar))
    // Guardada na linha, e não só aqui: se o processo cair durante a pergunta, a ordem não se perde.
    const ordem: Ordem | null = !so_pergunta ? null : ((linha.resolucao?.ordem as Ordem | undefined) ?? (linha.situacao === 'na_fila' && !linha.resolucao?.so_perguntar ? { resolucao: linha.resolucao, em: linha.proxima_em, tentativas: Number(linha.tentativas) } : null))
    const resolucao = so_pergunta ? { ...(soPediuPergunta ? soProtocolo(linha.resolucao) : linha.resolucao), so_perguntar: true, ...(ordem ? { ordem } : {}) } : (soProtocolo(linha.resolucao) ?? (naFila && pessoaDa(linha.resolucao) ? { por: linha.resolucao.por, por_id: linha.resolucao.por_id, em: linha.resolucao.em } : null))
    // Pode ter saído, e não há registro do quê: é de antes de a Heild guardar isto.
    const semMarca = cap.marca && (duvida || linha.duvida_encerrada) && !(linha.saidas as Saida[]).length ? [{ marca: null, cartao_id: linha.cartao_id, entrada: linha.entrada, em: linha.criado_em } as Saida] : []
    // A resposta guardada sai da linha enquanto se tenta, e só volta se nada sair: se o processo cair, ela
    // pode ser de antes do envio, e "não chegou" seria falso.
    await tx`
      update conexao_execucao set situacao = 'em_andamento', ultima_resposta = null, tentativas = tentativas + 1, em_execucao_ate = ${mais(agora, tempo / 1000 + 30)}, custo_centavos = ${x.custo}, tabela_ref = ${cap.custo?.tabela_ref ?? null}, pode_ter_saido = true,
        entrada = ${tx.json(pedido.entrada as never)}, cartao_id = ${pedido.cartao_id}, proxima_em = null, saidas = saidas || ${tx.json(semMarca as never)}::jsonb, resolucao = ${resolucao ? tx.json(resolucao as never) : null}, perguntado_em = case when ${conferir && !ultima} then ${agora} else perguntado_em end, recusas_vistas = coalesce(${soma}::text[], recusas_vistas) where id = ${linha.id}`
    return { x, conferir, so_pergunta, automatica: soPediuPergunta, ultima, antes: linha, pessoa_id: pessoaDa(linha.resolucao) ?? pessoaDa(ordem?.resolucao), aprovada, pedido, duvida: duvida || Boolean(informado), negada, informado, vista, desde: linha.terminado_em ? new Date(linha.terminado_em) : null, decisao: negada ? (linha.resolucao as Linha) : null }
  })
  if ('recusa' in posse) throw posse.recusa
  if ('pronto' in posse) {
    if (posse.pronto.dados === EM_DUVIDA) throw new ErroConector('EM_DUVIDA', `O envio anterior pode ter chegado a ${def.nome} e não há como conferir daqui. Confira lá e decida.`)
    return { dados: posse.pronto.dados, cache: false, obtido_em: posse.pronto.em, vencido: null, repetido: true, custo_centavos: 0, execucao_id: posse.pronto.execucao_id, ...(posse.pronto.envio ? { envio: posse.pronto.envio } : {}), ...(posse.pronto.aprovacao_a_conferir ? { aprovacao_a_conferir: posse.pronto.aprovacao_a_conferir } : {}) }
  }
  const { x, pedido } = posse
  // Só conta como enviado quando o pedido que tem efeito começa a sair: se a assinatura ou o cofre
  // falham antes, nada foi lá para fora.
  let executando = false
  let enviou = false
  // A pessoa disse que o anterior não saiu e o órgão, perguntado agora, também: a dúvida acabou.
  let afastada = !posse.duvida || (posse.negada && !posse.conferir)
  // A recusa que não se vence, e que a pessoa já tinha visto: acabou, sem nada na lista do que parou.
  let encerrada = false
  // Gravada antes de sair, e fora da transação de quem envia: se a resposta se perder, é por ela que se sabe.
  const anotar = async (marca: string) => {
    const saida: Saida = { marca, cartao_id: pedido.cartao_id, entrada: pedido.entrada, em: d.agora().toISOString() }
    const [l] = await comEscritorio(d.sql, p.escritorio_id, (tx) => tx`update conexao_execucao set saidas = saidas || ${tx.json([saida] as never)}::jsonb, perguntado_em = null, ultima_resposta = null where id = ${x.execucao_id} and situacao = 'em_andamento' returning id`)
    if (!l) throw new ErroConector('ENTRADA_INVALIDA', 'Este envio já foi resolvido por outro caminho. Nada saiu.')
  }
  const visto: { resposta: Resposta | null } = { resposta: null }
  /** Pergunta, ou aproveita o que o órgão acabou de responder: repetir em seguida é consumo indevido. */
  const consultar = async (): Promise<unknown> => {
    const u = posse.ultima
    if (u) {
      if (!u.codigo) return null
      if (u.codigo === 'RECUSADO') throw new ErroConector(u.codigo, u.texto ?? 'O órgão recusou.', { codigo_externo: u.codigo_externo })
      throw new ErroConector('LIMITE_EXTERNO', `O órgão foi perguntado às ${horaEm(u.em)}, e perguntar de novo em seguida é consumo indevido. ${u.texto ?? ''}`.trim(), { codigo_externo: u.codigo_externo, tentar_de_novo_em: mais(new Date(u.em), ENTRE_PERGUNTAS_SEGUNDOS) })
    }
    const marcas = ((posse.antes.saidas ?? []) as Saida[]).flatMap((s) => s.marca ?? [])
    const em = d.agora().toISOString()
    try {
      const r = await cap.consultar!(chave, pedido.entrada as never, Object.assign({}, cc, { primeira: !posse.duvida, marcas }))
      if (r === null) visto.resposta = { em, codigo: null, texto: null, codigo_externo: null }
      return r
    } catch (e) {
      const erro = traduzirErro(e)
      if (RESPOSTA_DO_ORGAO.has(erro.codigo)) visto.resposta = { em, codigo: erro.codigo, texto: erro.message, codigo_externo: erro.codigo_externo }
      throw e
    }
  }
  const quando = posse.ultima ? `perguntado às ${horaEm(posse.ultima.em)}` : 'perguntado agora'
  const denovo = posse.ultima ? ` Depois das ${horaEm(mais(new Date(posse.ultima.em), ENTRE_PERGUNTAS_SEGUNDOS).toISOString())} dá para perguntar outra vez.` : ''
  const cc = contextoDe(d, x, (metodo) => void (enviou ||= executando && metodo !== 'GET'))
  try {
    let bruto: unknown = null
    let jaTinha = false
    // O que o órgão tem no lugar do nosso, quando a pessoa já viu e mandou passar por cima.
    let constaLa: string | null = null
    if (posse.conferir) {
      bruto = await consultar().catch((e: unknown) => {
        // O órgão repetiu a mesma recusa que a pessoa já tinha visto ao mandar repetir: o nosso não entrou.
        // Se é um registro contrário, a decisão de passar por cima é dela. Qualquer outra (a nota não
        // consta, foi cancelada) fecha a dúvida, e nada sai. Recusa nova para de novo, para ela ver.
        if (e instanceof ErroConector && e.codigo === 'RECUSADO' && jaVista(e.codigo_externo, posse.vista)) {
          afastada = true
          constaLa = e.message
          if (cap.recusaVencivel?.(e.codigo_externo!)) return null
          encerrada = true
        }
        throw e
      })
      jaTinha = bruto !== null
      if (!jaTinha && posse.informado) throw new NaoAparece(`Uma pessoa informou que entrou, com o protocolo ${posse.informado}, e o órgão ainda não mostra. Fica à vista até ele confirmar, e não sai de novo.${denovo}`)
      if (!jaTinha && posse.so_pergunta) {
        // Quem conferiu disse que não saiu, e o órgão também não mostra: acabou, e dá para pedir de novo.
        if (posse.negada || !posse.duvida) afastada = encerrada = true
        const naoVale = posse.aprovada ? '' : ' A aprovação deste envio não vale mais, então ele não se repete.'
        throw new NaoAparece(`${def.nome}: ${quando}, o órgão não mostra este envio${constaLa ? `, e mostra outra coisa. ${constaLa}` : '.'} Nada foi enviado.${naoVale} ${encerrada ? 'Se ainda for o caso, peça de novo.' : 'A pergunta se repete todo dia. Se no portal do órgão ele também não está, responda em Configurações, Conectores, que não saiu.'}${encerrada ? '' : denovo}`)
      }
    }
    if (!jaTinha) {
      // A consulta demora, e o contrário pode ter chegado pela captura nesse meio tempo.
      if (cap.impedimento)
        await comEscritorio(d.sql, p.escritorio_id, (tx) => exigirSemImpedimento(tx, cap, entrada, x.cliente?.id ?? null, posse.vista, d.agora())).catch((e: unknown) => {
          // Quem mandou repetir já tinha visto esta, e ela não se vence: não há mais o que decidir.
          if (e instanceof ErroConector && jaVista(e.codigo_externo, posse.vista)) afastada = encerrada = true
          // Não cabe mais (o prazo acabou), e o órgão não mostra o anterior. Só acaba se uma pessoa disse o mesmo.
          if (posse.duvida && e instanceof ErroConector && RESPOSTAS_DE_NEGOCIO.has(e.codigo)) {
            if (posse.negada) afastada = encerrada = true
            throw new ErroConector(e.codigo, `O órgão, ${quando}, não mostra o envio anterior, e não cabe mais repetir. ${e.message}`)
          }
          throw e
        })
      // O órgão não mostra, a pessoa disse que não saiu e nada impede: o que havia de incerto acabou.
      afastada ||= posse.negada
      await abrirPorta(d, cap, p)
      executando = true
      bruto = await cap.executar(entrada as never, Object.assign({}, cc, { chave, anotarEnvio: anotar }))
    }
    const dados = conferirSaida(x, bruto)
    const registrado = await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      const r = await concluirEnvio(d, tx, { def, cap, conexao: x.conexao, entrada: pedido.entrada, cartao_id: pedido.cartao_id, cliente_id: x.cliente?.id ?? null, execucao_id: x.execucao_id, pessoa_id: posse.pessoa_id, dados, duracao_ms: Date.now() - inicio, por_cima_de: posse.vista && cap.recusaVencivel?.(posse.vista) ? posse.vista : null })
      await anotarSucesso(d, tx, def, x.conexao)
      return r
    })
    await confirmar(d, x)
    return { dados, cache: false, obtido_em: d.agora(), vencido: null, repetido: jaTinha, custo_centavos: x.custo, execucao_id: x.execucao_id, ...registrado }
  } catch (e) {
    const erro = traduzirErro(e)
    d.registrar({ conector: def.id, capacidade: cap.nome, codigo: erro.codigo, externo: erro.codigo_externo })
    // A dúvida que já havia não some porque o reenvio falhou: o primeiro pode ter entrado. Só a resposta
    // do órgão (sim, ou não com a pessoa dizendo o mesmo) a resolve. Se repetir não faz mal, não há dúvida.
    const incerto = !cap.repetivel && (!afastada || (enviou && !NAO_SAIU.has(erro.codigo)))
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      // O evento pode ter voltado pela captura enquanto isto falhava: já está resolvido.
      const [atual] = await tx`select situacao, resolucao from conexao_execucao where id = ${x.execucao_id} for update`
      if (atual?.situacao === 'ok') return
      // A pergunta que não deu certo volta para a lista na hora, para alguém poder responder: outra vem amanhã.
      const { ordem } = ((atual?.resolucao ?? {}) as { ordem?: Ordem })
      // A pergunta automática (ou de outro pedido) passou na frente de uma ordem que estava na fila: ela volta.
      const volta = posse.so_pergunta && incerto && ordem && (posse.automatica || !naFila) ? ordem : null
      const r = volta ? { situacao: 'na_fila' as const, em: volta.em ? new Date(volta.em) : d.agora() } : encerrada ? { situacao: 'falhou' as const, em: null } : naFila && !posse.so_pergunta ? proximaTentativa(d, erro, x.tentativa, incerto, Boolean(cap.consultar)) : { situacao: incerto ? ('em_duvida' as const) : ('falhou' as const), em: null }
      await fecharComErro(d, tx, x, erro, r.situacao, Date.now() - inicio, r.em)
      // A pessoa disse que não saiu e o órgão não mostrou: a dúvida acaba, e não há prova. Fica escrito.
      const semProva = posse.duvida && !incerto && posse.decisao ? { por: posse.decisao.por, em: posse.decisao.em, recusa: erro.codigo_externo, texto: erro.message } : null
      const resposta = enviou ? null : (visto.resposta ?? posse.antes.ultima_resposta ?? null)
      await tx`update conexao_execucao set pode_ter_saido = ${incerto}, perguntado_em = case when ${enviou} then null else perguntado_em end, ultima_resposta = ${resposta ? tx.json(resposta as never) : null}, duvida_encerrada = coalesce(${semProva ? tx.json(semProva) : null}, duvida_encerrada), recusas_vistas = case when ${r.situacao === 'falhou'} then '{}' else recusas_vistas end where id = ${x.execucao_id}`
      if (posse.so_pergunta) {
        // Perguntar não é uma tentativa nova: a dúvida é de antes, e é de lá que se conta a espera.
        const resolucao = volta ? volta.resolucao : soProtocolo(atual?.resolucao as Linha | null)
        await tx`update conexao_execucao set resolucao = ${resolucao ? tx.json(resolucao) : null}, tentativas = ${volta ? volta.tentativas : tx`tentativas`}, terminado_em = ${volta ? null : tx`coalesce(${incerto ? posse.desde : null}, terminado_em)`} where id = ${x.execucao_id}`
        if (volta) await d.enfileirar(tx, 'conector.pedido', { escritorio_id: p.escritorio_id, execucao_id: x.execucao_id }, { ...(r.em! > d.agora() ? { depois: r.em! } : {}), singleton: x.execucao_id })
        // Não conseguir perguntar não apaga a recusa que já se conhece: é dela que a pessoa precisa.
        if (incerto && !visto.resposta && !posse.ultima && posse.antes.erro_codigo === 'RECUSADO' && !(erro instanceof NaoAparece)) await tx`update conexao_execucao set erro_codigo = 'RECUSADO', erro_texto = ${posse.antes.erro_texto}, codigo_externo = ${posse.antes.codigo_externo} where id = ${x.execucao_id}`
      } else if (r.situacao !== 'na_fila') await tx`update conexao_execucao set resolucao = ${soProtocoloJson(tx, atual?.resolucao)} where id = ${x.execucao_id}`
      // Limite do outro lado não gasta tentativa.
      if (r.situacao === 'na_fila' && erro.codigo === 'LIMITE_EXTERNO') await tx`update conexao_execucao set tentativas = tentativas - 1 where id = ${x.execucao_id}`
      const envio = { def, cap, id: x.execucao_id, cliente_id: x.cliente?.id ?? null, cartao_id: pedido.cartao_id, pessoa_id: posse.pessoa_id, erro }
      const ordenada = naFila && !posse.automatica
      if (ordenada && (r.situacao === 'morta' || r.situacao === 'em_duvida')) await avisarParada(d, tx, x.conexao, envio, posse.antes.resolucao)
      if (posse.duvida && incerto && !volta && !enviou && erro.codigo === 'RECUSADO') await avisarDoQueConsta(tx, envio)
      if (r.situacao === 'falhou' && !cap.repetivel && (posse.duvida || (ordenada && cap.cartao))) await avisarSemEnvio(d, tx, { ...envio, enviou })
    })
    throw erro
  }
}

const EM_DUVIDA = Symbol('em dúvida')

/** A ordem parou. Cada ordem de uma pessoa avisa, mesmo que o mesmo envio já tenha parado antes. */
async function avisarParada(d: Dependencias, tx: Tx, conexao: Linha, e: Parameters<typeof avisarDoQueConsta>[1], resolucao: Linha | null) {
  const para = e.cap.cartao || e.pessoa_id ? await quemCuida(tx, { setor: e.def.setor, cartao_id: e.cartao_id, pessoa_id: e.pessoa_id }) : []
  await avisarFilaMorta(d, tx, e.def, conexao, { chave: `${e.id}${resolucao?.em ? `:${String(resolucao.em)}` : ''}`, oque: e.cap.descricao.toLowerCase(), erro: e.erro.message, cliente_id: e.cliente_id, para })
}
const confirmar = (d: Dependencias, x: Preparo) => confirmarCredencial(d, { escritorio_id: x.conexao.escritorio_id, conector: x.def.id, capacidade: x.cap.nome, credencial: x.credencial, cartao_id: x.cartao?.id })

/** O envio está feito: a resposta fica guardada (é o que a repetição recebe) e o efeito, gravado. */
async function concluirEnvio(d: Dependencias, tx: Tx, o: { def: DefinicaoConector; cap: Envio; conexao: Linha; entrada: Record<string, unknown>; cartao_id: string | null; cliente_id: string | null; execucao_id: string; dados: unknown; duracao_ms: number | null; por_cima_de?: string | null; pessoa_id?: string | null }) {
  const escritorio_id = o.conexao.escritorio_id as string
  // O recibo é de quem enviou: se o que chegou é um envio de antes, a linha volta a ser a daquele pedido.
  const [l] = await tx`select saidas from conexao_execucao where id = ${o.execucao_id} for update`
  const chegou = o.cap.marca ? saidaDaMarca(l?.saidas, o.cap.marca(o.dados as never)) : null
  const { envio } = donoDoEnvio(l?.saidas, o.cap.marca?.(o.dados as never))
  if (chegou) await tx`update conexao_execucao set cartao_id = ${chegou.cartao_id}, entrada = ${tx.json(chegou.entrada as never)} where id = ${o.execucao_id}`
  await tx`update conexao_execucao set situacao = 'ok', pode_ter_saido = false, duvida_encerrada = null, recusas_vistas = '{}', ultima_resposta = null, resposta = ${tx.json((envio ? { ...(o.dados as object), envio } : o.dados) as never)}, erro_codigo = null, erro_texto = null, codigo_externo = null, em_execucao_ate = null, proxima_em = null, duracao_ms = coalesce(${o.duracao_ms}, duracao_ms), terminado_em = ${d.agora()} where id = ${o.execucao_id}`
  const f = facilidades(d, tx, { escritorio_id, def: o.def, cliente_id: o.cliente_id, pedir: (q) => pedirNaFila(d, tx, { escritorio_id, conexao_id: o.conexao.id, conector: o.def.id, capacidade: q.capacidade, entrada: q.entrada, cliente_id: q.cliente_id === undefined ? o.cliente_id : q.cliente_id, depois: q.depois }) })
  // Quem perguntou pode não ser o motor (o pedido feito de novo, a pergunta de todo dia): o aviso sai daqui também.
  const numero = (o.dados as { protocolo?: unknown } | null)?.protocolo
  let a_conferir: string | null = null
  if (o.cap.cartao) {
    a_conferir = await f.conferirAprovacao({ de: aprovacoesDoEnvio(l?.saidas, o.cap.marca?.(o.dados as never), o.cartao_id), nome: o.cap.descricao, numero: typeof numero === 'string' ? numero : null })
    // Na linha do envio, antes do efeito: quem grava o ato lê daqui se a aprovação dele se garante.
    await tx`update conexao_execucao set aprovacao_a_conferir = ${a_conferir} where id = ${o.execucao_id}`
    await f.contarQueEstaNoOrgao({ ferramenta: o.cap.cartao.ferramenta, chave: o.cap.chave(o.entrada as never), numero: typeof numero === 'string' ? numero : null })
  }
  await o.cap.aoConcluir?.({ entrada: o.entrada as never, dados: o.dados as never, cliente_id: o.cliente_id, cartao_id: o.cartao_id, envio: envio ?? null, por_cima_de: o.por_cima_de ?? null, pessoa_id: o.pessoa_id ?? null }, f)
  return { ...(envio ? { envio } : {}), ...(a_conferir ? { aprovacao_a_conferir: a_conferir } : {}) }
}

/** O que fazer com um pedido da fila que falhou: esperar, tentar de novo com espera crescente, ou parar. */
function proximaTentativa(d: Dependencias, erro: ErroConector, tentativa: number, duvida: boolean, temQuemPerguntar = true): { situacao: 'na_fila' | 'morta' | 'em_duvida' | 'falhou'; em: Date | null } {
  if (duvida && !temQuemPerguntar) return { situacao: 'em_duvida', em: null }
  // O outro lado respondeu que não há o que fazer: acabou, sem repetir e sem fila morta.
  if (RESPOSTAS_DE_NEGOCIO.has(erro.codigo)) return { situacao: duvida ? 'em_duvida' : 'falhou', em: null }
  if (erro.codigo === 'LIMITE_EXTERNO') return { situacao: 'na_fila', em: erro.tentar_de_novo_em ?? mais(d.agora(), 3600) }
  const espera = ESPERAS_SEGUNDOS[tentativa - 1]
  if (erro.codigo === 'INDISPONIVEL' && espera) return { situacao: 'na_fila', em: mais(d.agora(), espera) }
  // O que pode ter saído nunca vira "morto": continua em dúvida, à vista, até alguém ou o órgão responder.
  return { situacao: duvida ? 'em_duvida' : 'morta', em: null }
}

/** Põe um pedido na fila, na transação de quem pede. Envio repetido (mesma chave) não entra de novo. */
export async function pedirNaFila(d: Dependencias, tx: Tx, p: { escritorio_id: string; conexao_id: string; conector: string; capacidade: string; entrada: Record<string, unknown>; cliente_id: string | null; depois?: Date }) {
  const { def, cap } = acharCapacidade(d, p.conector, p.capacidade)
  if (cap.tipo === 'captura') throw new ErroConector('ENTRADA_INVALIDA', `${cap.nome} é captura: roda pela agenda.`)
  const entrada = cap.entrada.parse(p.entrada)
  const chave = cap.tipo === 'envio' ? cap.chave(entrada as never) : null
  const em = p.depois ?? d.agora()
  const [l] = await tx`
    insert into conexao_execucao (escritorio_id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, chave, entrada, situacao, proxima_em, pedido_por)
    values (${p.escritorio_id}, ${d.agora()}, ${p.conexao_id}, ${def.id}, ${cap.nome}, ${cap.tipo}, ${def.versao_adaptador}, ${p.cliente_id}, ${chave}, ${tx.json(entrada as never)}, 'na_fila', ${em}, 'Sistema')
    on conflict (escritorio_id, conexao_id, capacidade, chave) where chave is not null do nothing returning id`
  if (l) await d.enfileirar(tx, 'conector.pedido', { escritorio_id: p.escritorio_id, execucao_id: l.id }, { depois: em, singleton: l.id })
}

/** Roda um pedido da fila. Devolve a situação em que ele ficou; nunca lança por erro do outro lado. */
export async function executarPedido(d: Dependencias, j: { escritorio_id: string; execucao_id: string }): Promise<string> {
  const l = await comEscritorio(d.sql, j.escritorio_id, async (tx) => (await tx`select * from conexao_execucao where id = ${j.execucao_id} and ((situacao = 'na_fila' and proxima_em <= ${d.agora()}) or (situacao = 'em_andamento' and tipo = 'envio' and em_execucao_ate <= ${d.agora()}))`)[0])
  if (!l) return 'fora_da_vez'
  const { def, cap } = acharCapacidade(d, l.conector_id, l.capacidade)
  // A linha não é prova do que ela diz ser: o tipo, a entrada e a chave têm de ser os da capacidade. Uma
  // "consulta" que aponta para um envio, ou um envio com outra entrada, para aqui, antes do certificado.
  const lida = cap.tipo === 'captura' || cap.tipo !== l.tipo ? null : cap.entrada.safeParse(l.entrada ?? {})
  if (!lida?.success || (cap.tipo === 'envio' && cap.chave(lida.data as never) !== l.chave)) {
    const erro = new ErroConector('ENTRADA_INVALIDA', `O pedido não é o que a capacidade dele aceita. Nada saiu${l.pode_ter_saido ? ' desta vez' : ''}.`)
    await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
      const [parou] = await tx`update conexao_execucao set situacao = ${l.pode_ter_saido ? 'em_duvida' : 'falhou'}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, resolucao = ${soProtocoloJson(tx, l.resolucao)}, terminado_em = ${(l.pode_ter_saido && l.terminado_em) || d.agora()}, em_execucao_ate = null, proxima_em = null where id = ${l.id} and situacao = ${l.situacao} returning id`
      if (!parou || cap.tipo !== 'envio' || l.tipo !== 'envio') return
      const envio = { def, cap, id: l.id as string, cliente_id: l.cliente_id as string | null, cartao_id: l.cartao_id as string | null, pessoa_id: pessoaDa(l.resolucao), erro }
      if (l.pode_ter_saido) await avisarParada(d, tx, { id: l.conexao_id, escritorio_id: j.escritorio_id }, envio, l.resolucao)
      else if (cap.cartao) await avisarSemEnvio(d, tx, envio)
    })
    d.registrar({ conector: def.id, capacidade: cap.nome, etapa: 'pedido', codigo: 'ENTRADA_INVALIDA' })
    return l.pode_ter_saido ? 'em_duvida' : 'falhou'
  }
  const entrada = lida.data as Record<string, unknown>
  const p: PedidoChamada = { escritorio_id: j.escritorio_id, conector: l.conector_id, conexao_id: l.conexao_id, capacidade: l.capacidade, entrada, cliente_id: l.cliente_id, cartao_id: l.cartao_id }
  try {
    exigirEnsaiado(d, def)
    if (cap.tipo === 'envio') await enviar(d, def, cap, entrada, p, ctxSistema(j.escritorio_id, 'Conectores'), true)
    else {
      await chamar(d, p)
      await comEscritorio(d.sql, j.escritorio_id, (tx) => tx`update conexao_execucao set situacao = 'ok', terminado_em = ${d.agora()} where id = ${l.id}`)
    }
  } catch (e) {
    const erro = traduzirErro(e)
    // O envio que chegou a sair já anotou o próprio destino. O resto (parou antes de sair) anota aqui.
    await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
      const [atual] = await tx`select situacao, proxima_em, em_execucao_ate, tentativas from conexao_execucao where id = ${l.id} for update`
      if (!atual || (atual.situacao !== 'na_fila' && atual.situacao !== 'em_andamento') || new Date(atual.proxima_em ?? atual.em_execucao_ate).getTime() > d.agora().getTime()) return
      const tentativa = Number(atual.tentativas) + 1
      const duvida = cap.tipo === 'envio' && !cap.repetivel && (l.pode_ter_saido as boolean)
      // A mesma recusa que a pessoa já viu, sem nada em dúvida: acabou, e sai da lista do que parou.
      const encerrada = !duvida && erro.codigo === 'RECUSADO' && jaVista(erro.codigo_externo, (l.resolucao?.recusa_vista as string | undefined) ?? null)
      const so_pergunta = l.resolucao?.so_perguntar === true
      const ordem = so_pergunta && duvida ? (l.resolucao?.ordem as Ordem | undefined) : undefined
      // O ritmo é nosso, e não do órgão: a pergunta espera a vez dela.
      const semVez = erro.codigo === 'LIMITE_EXTERNO' && erro.codigo_externo === 'RITMO'
      const r = encerrada ? { situacao: 'falhou' as const, em: null } : ordem || (so_pergunta && duvida && semVez) ? { situacao: 'na_fila' as const, em: (semVez && erro.tentar_de_novo_em) || d.agora() } : so_pergunta && duvida ? { situacao: 'em_duvida' as const, em: null } : proximaTentativa(d, erro, tentativa, duvida)
      const situacao = r.situacao === 'falhou' && cap.tipo === 'consulta' ? 'ok' : r.situacao
      await tx`update conexao_execucao set situacao = ${situacao}, terminado_em = ${so_pergunta && l.terminado_em ? l.terminado_em : situacao === 'na_fila' ? null : d.agora()}, proxima_em = ${r.em}, em_execucao_ate = null, tentativas = ${erro.codigo === 'LIMITE_EXTERNO' ? tentativa - 1 : tentativa}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, codigo_externo = ${erro.codigo_externo} where id = ${l.id}`
      // Parou: o "não saiu" valia para esta ordem, e não para a próxima pergunta. Só o protocolo informado fica.
      if (ordem) await tx`update conexao_execucao set resolucao = ${ordem.resolucao ? tx.json(ordem.resolucao) : null}, tentativas = ${ordem.tentativas}, terminado_em = null where id = ${l.id}`
      else if (r.situacao !== 'na_fila') await tx`update conexao_execucao set resolucao = ${soProtocoloJson(tx, l.resolucao)} where id = ${l.id}`
      const envio = { def, cap, id: l.id as string, cliente_id: l.cliente_id as string | null, cartao_id: l.cartao_id as string | null, pessoa_id: pessoaDa(l.resolucao), erro }
      if (r.situacao === 'morta' || r.situacao === 'em_duvida') await avisarParada(d, tx, { id: l.conexao_id, escritorio_id: j.escritorio_id }, envio, l.resolucao)
      if (r.situacao === 'falhou' && cap.tipo === 'envio' && cap.cartao) await avisarSemEnvio(d, tx, envio)
    })
  }
  return comEscritorio(d.sql, j.escritorio_id, async (tx) => (await tx`select situacao from conexao_execucao where id = ${l.id}`)[0]!.situacao as string)
}

/**
 * Pergunta ao órgão, agora, se o envio desta chave está lá. Nunca envia, e não pede cartão. Nulo: nada nosso
 * pode ter saído, ou o órgão não mostra (que não é prova de que não chegou: o envio continua em dúvida). Não
 * conseguir perguntar é erro, e nunca nulo.
 */
export async function perguntar(d: Dependencias, p: { escritorio_id: string; conector: string; capacidade: string; chave: string }): Promise<RespostaChamada<Record<string, unknown>> | null> {
  const { def, cap } = acharCapacidade(d, p.conector, p.capacidade)
  if (cap.tipo !== 'envio') return null
  exigirEnsaiado(d, def)
  const l = await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
    const conexao = await acharConexao(d, tx, def, p.escritorio_id)
    return (await tx`select entrada, cliente_id, cartao_id, situacao, pode_ter_saido, resolucao, ultima_resposta from conexao_execucao where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and tipo = 'envio' and chave = ${p.chave}`)[0]
  })
  if (!l || (l.situacao !== 'ok' && !l.pode_ter_saido && !l.resolucao?.saiu)) return null
  if (l.situacao !== 'ok' && !cap.consultar) throw new ErroConector('EM_DUVIDA', `O envio anterior pode ter chegado a ${def.nome} e não há como conferir daqui. Confira lá e decida.`)
  const ultima = l.situacao === 'ok' || l.situacao === 'em_andamento' ? null : recente(l.ultima_resposta, d.agora())
  if (ultima) {
    if (!ultima.codigo) return null
    throw new ErroConector(ultima.codigo, ultima.texto ?? 'O órgão recusou.', { codigo_externo: ultima.codigo_externo, tentar_de_novo_em: mais(new Date(ultima.em), ENTRE_PERGUNTAS_SEGUNDOS) })
  }
  const v = cap.entrada.safeParse(l.entrada)
  if (!v.success || cap.chave(v.data as never) !== p.chave) throw new ErroConector('ENTRADA_INVALIDA', 'O envio guardado não é o que a capacidade dele aceita.')
  try {
    return (await enviar(d, def, cap, v.data as Record<string, unknown>, { ...p, entrada: v.data as Record<string, unknown>, cliente_id: l.cliente_id, cartao_id: l.cartao_id }, undefined, false, true)) as RespostaChamada<Record<string, unknown>>
  } catch (e) {
    if (e instanceof NaoAparece) return null
    throw e
  }
}

/** Um escritório com muitas dúvidas não despeja tudo de uma vez no órgão: uma pergunta a cada tanto. */
const PASSO_DA_FILA_SEGUNDOS = 2

/**
 * Põe na fila a pergunta sobre os envios em dúvida, sem mandar repetir nenhum: a de todo dia, e a de quem
 * pediu de novo o que já pode ter saído. O protocolo que alguém informou continua valendo.
 */
export async function pedirPerguntas(d: Dependencias, tx: Tx, p: { escritorio_id: string; conector?: string; capacidade?: string; chaves?: string[] }): Promise<number> {
  const agora = d.agora()
  const linhas = await tx`
    select id, conector_id, capacidade, resolucao from conexao_execucao
    where tipo = 'envio' and pode_ter_saido and situacao in ('em_duvida', 'morta', 'falhou') and (perguntado_em is null or perguntado_em <= ${mais(agora, -ENTRE_PERGUNTAS_SEGUNDOS)})
      and (${p.conector ?? null}::text is null or conector_id = ${p.conector ?? null}) and (${p.capacidade ?? null}::text is null or capacidade = ${p.capacidade ?? null}) and (${p.chaves ?? null}::text[] is null or chave = any(${p.chaves ?? null}))
    order by perguntado_em nulls first, id limit 200 for update skip locked`
  let pedidas = 0
  for (const l of linhas) {
    const cap = d.conectores.get(l.conector_id as string)?.capacidades[l.capacidade as string]
    if (cap?.tipo !== 'envio' || !cap.consultar) continue
    const em = mais(agora, pedidas * PASSO_DA_FILA_SEGUNDOS)
    await tx`update conexao_execucao set situacao = 'na_fila', tentativas = 0, proxima_em = ${em}, resolucao = ${tx.json({ ...soProtocolo(l.resolucao as Linha | null), so_perguntar: true })} where id = ${l.id}`
    await d.enfileirar(tx, 'conector.pedido', { escritorio_id: p.escritorio_id, execucao_id: l.id }, { ...(pedidas ? { depois: em } : {}), singleton: l.id as string })
    pedidas++
  }
  return pedidas
}
