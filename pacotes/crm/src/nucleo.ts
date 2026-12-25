import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { motivoParaNaoDecidir, type CartaoADecidir } from '@heild/dominio'
import type { ChavesDoSelo } from '@heild/processos'
import {
  autorizarFerramenta,
  campoNaoEditavel,
  comEscritorio, comEscritorioNoPrazo,
  contextoDeIntegrante,
  definirFerramenta,
  ErroEntrada,
  ErroPermissao,
  ErroRegra,
  hashDe,
  idDoAtor,
  metadadosDoCatalogo,
  naDecisaoDoCartao,
  nomeDoAtor,
  type Alvo,
  type ContextoExec,
  type DefinicaoFerramenta,
  type Envelope,
  type Ferramenta,
  type Motor,
  type NovoEvento,
  type PortaEventos,
  type Sql,
  type Tx,
} from '@heild/processos'
import type { AdaptadorCanal, Conector } from './adaptadores/contrato.ts'
import type { Armazem } from './armazem.ts'
import { ehNaoAchou, impedimentoDaConta, type CtxDaLeitura } from './alcance.ts'
import { conferirPedido } from './destino.ts'
import type { Buscar, PortaSegredos } from './externo.ts'

/** Ritmo e tetos de envio (WHATSAPP.md, 2 e 3). Tudo configurável, para o piloto ajustar sem código. */
export interface ConfigCrm {
  /** Entre mensagens iniciadas pelo escritório: aleatório de 30 a 60 s. */
  intervalo_iniciadas_s: [number, number]
  bloco: { tamanho: number; pausa_s: number }
  /** Destinatários novos por número por dia (proposta do plano: 200). */
  novos_por_dia: number
  aquecimento_dias: number
  restricao_horas: number
  digitando: { ms_por_letra: number; minimo_ms: number; maximo_ms: number }
  alerta_queda_min: number
  /** Espera antes de triar, para juntar as frases que o cliente manda em sequência. */
  juntar_mensagens_s: number
  midia_max_bytes: number
  tentativas_envio: number
  /** Vezes que se espera o limite do fornecedor (429) por mensagem, com intervalo crescente até 1 h. */
  esperas_do_limite: number
  /** E o tempo máximo que ela espera por esse limite, contado da primeira recusa. */
  limite_max_horas: number
  /** Expediente dos envios em lote quando o escritório não ligou o horário de atendimento. */
  comercial: { inicio: string; fim: string; dias: number[] }
  /** Quando sai o que o sistema manda sozinho, no fuso do escritório (proposta da coordenação ao dono). */
  avisos: { inicio: string; fim: string; dias: number[] }
  /** Quem escreveu há menos que isto está conversando: a resposta automática sai a qualquer hora. */
  conversando_min: number
  /** Mensagem parada porque o número da sessão ainda não foi provado: avisa a equipe depois disto. */
  alerta_sem_prova_min: number
}
export const CONFIG_PADRAO: ConfigCrm = {
  intervalo_iniciadas_s: [30, 60],
  bloco: { tamanho: 20, pausa_s: 600 },
  novos_por_dia: 200,
  aquecimento_dias: 14,
  restricao_horas: 24,
  digitando: { ms_por_letra: 35, minimo_ms: 800, maximo_ms: 6_000 },
  alerta_queda_min: 15,
  juntar_mensagens_s: 3,
  midia_max_bytes: 50 * 1024 * 1024,
  tentativas_envio: 5,
  esperas_do_limite: 24,
  limite_max_horas: 24,
  comercial: { inicio: '08:00', fim: '18:00', dias: [1, 2, 3, 4, 5] },
  avisos: { inicio: '08:00', fim: '20:00', dias: [0, 1, 2, 3, 4, 5, 6] },
  conversando_min: 60,
  alerta_sem_prova_min: 5,
}

/**
 * A assinatura do cartão, com o segredo do servidor (`servidor/src/executor/assinatura.ts`). Entra por
 * aqui porque o pacote não lê a configuração da API; quem assina e quem decide têm de usar a mesma.
 */
export interface AssinaturaDeCartao {
  /** A chave sai de quem pede: o cartão do sistema tem a dele, a única que o worker recebe, e só para as operações da lista da API. */
  assinar: (escritorio_id: string, cartao: Record<string, unknown>) => string
  confere: (escritorio_id: string, cartao: Record<string, unknown>) => boolean
  /** O selo da decisão (`selarCartao`), com a chave privada, que só a API tem. É a última escrita da decisão. */
  selar: (tx: Tx, cartao_id: string) => Promise<void>
}

export interface DepsCrm {
  sql: Sql
  assinatura: AssinaturaDeCartao
  /** Com que se confere a decisão da pessoa antes de enviar o que ela aprovou. Sem isto, nada aprovado sai. */
  chaves_do_selo: ChavesDoSelo | null
  boss: PgBoss
  eventos: PortaEventos
  motor: Motor
  adaptadores: Map<Conector, AdaptadorCanal>
  segredos: PortaSegredos
  armazem: Armazem
  buscar?: Buscar
  /** Hosts da rede privada com que o WhatsApp não oficial fala http. Padrão: HEILD_HOSTS_INTERNOS. */
  hosts_internos?: string[]
  resolver?: (nome: string) => Promise<string[]>
  /** Áudio em texto. O fornecedor ainda não foi escolhido (API_INTERNA, API-02): sem ele, a ferramenta avisa. */
  transcrever?: (a: { bytes: Uint8Array; mime: string }) => Promise<string>
  agora: () => Date
  config: ConfigCrm
  /** As ferramentas do CRM, para a saída que vira cartão. Preenchido por `extensaoCrm`. */
  ferramentas?: Map<string, FerramentaCrm>
}

/** O que só a porta HTTP sabe. A rota embrulha a chamada; a ferramenta lê daqui (aceite, idempotência). */
export interface Requisicao {
  ip: string | null
  agente: string | null
  chave: string | null
  /** Registro de leituras da porta: quem abriu qual conversa (04, 10.3). */
  leu?: (l: { ferramenta: string; tabela: string; ids: string[]; quantidade: number; filtros?: Record<string, unknown> }) => void
}
const requisicoes = new AsyncLocalStorage<Requisicao>()
export const comRequisicao = <T>(r: Requisicao, fn: () => Promise<T>) => requisicoes.run(r, fn)
export const requisicaoAtual = () => requisicoes.getStore() ?? null

/**
 * Para as funções que atravessam escritórios (`heild_interno.crm_*`, só ids): roda como o papel da API
 * num escritório que não existe, e a RLS não deixa ver mais nada.
 */
export const semEscritorio = <T>(d: Pick<DepsCrm, 'sql'>, fn: (tx: Tx) => Promise<T>) => comEscritorio(d.sql, '(nenhum)', fn)

export const ctxSistema = (escritorio_id: string, nome = 'Atendimento automático'): ContextoExec => ({ escritorio_id, origem: 'evento', ator: { tipo: 'sistema', nome } })

/* ---------- Ferramenta do CRM ---------- */

export interface Acao<E, S, R> {
  tx: Tx
  ctx: ContextoExec
  e: E
  s: S
  /** O que `fora` trouxe (chamada externa, sempre sem transação aberta). */
  r: R
  /** Quem aprovou, quando a ação veio de um cartão. */
  aprovada_por: { usuario_id: string; nome: string; cartao_id: string } | null
  /** O texto que o cartão mostrou (`congelar`), quando a ação veio de um. */
  congelado: Record<string, string> | null
  evento: (e: Omit<NovoEvento, 'ferramenta' | 'nivel' | 'resultado'> & Partial<Pick<NovoEvento, 'resultado'>>) => Promise<string>
}

/**
 * O alvo, com o que o cartão guarda para conferir ao aprovar: se o cliente é certo (e não palpite) e os
 * valores que o sistema leu do registro para o texto.
 */
export interface Carregado<S> {
  alvo: Alvo
  s: S
  certo?: boolean
  dados?: Record<string, string> | null
}
/** O que foi escrito para um cliente não vale para outro, nem quando o cliente voltou a ser dúvida. */
export const clienteMudou = (antes: { cliente_id?: string | null; cliente_certo?: boolean }, agora: { cliente_id?: string | null; cliente_certo?: boolean }) =>
  Boolean(antes.cliente_id) && (agora.cliente_id !== antes.cliente_id || (antes.cliente_certo === true && !agora.cliente_certo))

export interface OpcoesFerramenta<E extends z.ZodObject, S, R> {
  nome: string
  versao?: number
  descricao: string
  entrada: E
  /** Metadados fora do catálogo do wireframe (setor `alvo` por padrão). */
  meta?: Partial<Ferramenta> & Pick<Ferramenta, 'nivel'>
  mcp?: boolean
  /** Ferramenta do app do cliente: só a conta de cliente a usa, sobre a própria empresa. As outras são só da equipe. */
  do_cliente?: boolean
  recorte?: string
  /** Lê e trava o alvo. A autorização usa o que saiu daqui, na mesma transação do efeito. Primeiro se quem pede o vê (`alcance.ts`), só então o resto. */
  carregar?: (tx: Tx, e: z.output<E>, ctx: CtxDaLeitura) => Promise<Carregado<S>>
  /** Conferência além de `autorizar` (ex.: só Gestor de Gestão e Atendimento). Lança `ErroPermissao`. */
  conferir?: (ctx: ContextoExec, e: z.output<E>, s: S) => void
  /** O que a pessoa lê antes de aprovar: o texto vai sempre inteiro. Se faltar espaço, quem corta é a tela, nunca aqui. */
  resumo?: (e: z.output<E>, s: S, tx: Tx, congelado: Record<string, string>) => string | Promise<string>
  /** O que o cartão pede, sem o texto da mensagem: é assim que ele aparece na trilha. Padrão: o resumo. */
  pedido?: string
  /** O integrante pode agir sem cartão? (categoria de envio automática). Nega com erro se desligada. */
  dispensa_cartao?: (tx: Tx, e: z.output<E>, s: S) => Promise<boolean>
  /** O que o sistema escolheu e o cartão mostrou: fica nele, dentro da assinatura, e é isso que sai. */
  congelar?: (e: z.output<E>, s: S, tx: Tx, ctx: ContextoExec) => Record<string, string> | Promise<Record<string, string>>
  /** O alvo como o cartão o mostrou, quando o sistema escolhe a cada vez (a redação do dia). Lança se a escolha não existe mais. */
  fixar?: (s: S, congelado: Record<string, string>) => S
  quem_aprova?: (s: S) => { responsavel_id: string | null; setor_id: string | null }
  fora?: (e: z.output<E>, ctx: ContextoExec, s: S) => Promise<R>
  executar: (a: Acao<z.output<E>, S, R>) => Promise<unknown>
  /** O que `validar_apenas` mostra do que sairia, a partir da resposta de `executar`. */
  previa?: (resposta: Record<string, unknown>) => Record<string, unknown>
}

/** Para quem o cartão foi pedido e com que dados: fica nos argumentos dele, dentro da assinatura. */
export interface ParaQuem {
  cliente_id: string | null
  /** O nome que o cartão mostrou. */
  cliente: string | null
  cliente_certo: boolean
  dados: Record<string, string> | null
  texto?: Record<string, string> | null
}

export interface FerramentaCrm {
  definicao: DefinicaoFerramenta
  meta: Ferramenta
  /** Como o cartão desta ferramenta aparece na trilha, quando o resumo dele traz o texto da mensagem. */
  pedido: string | null
  /** Pede o cartão desta ação, dentro da transação de quem chama, mesmo que o integrante pudesse agir sem ele. `do_sistema`: quem pede é o sistema, em nome do integrante de `ctx`. */
  pedir: (tx: Tx, ctx: ContextoExec, entrada: unknown, do_sistema?: boolean) => Promise<Envelope>
  /** Refaz o cartão do sistema a partir da entrada: de quem é, o que diria e se guarda algo que ela não explica. Lança se algo mudou desde o pedido. */
  refazer: (tx: Tx, ctx: ContextoExec, entrada: unknown, para: ParaQuem) => Promise<{ resumo: string; alvo: Alvo; estranho: boolean }>
  /** Executa a ação guardada num cartão aprovado, dentro da transação da decisão. */
  aprovada: (tx: Tx, ctx: ContextoExec, entrada: unknown, quem: ContextoExec, cartao_id: string, para: ParaQuem) => Promise<unknown>
}

class SoValidou extends Error {
  readonly dados: unknown
  constructor(dados: unknown) {
    super('validado')
    this.dados = dados
  }
}
class Respondida extends Error {
  readonly envelope: Envelope
  constructor(envelope: Envelope) {
    super('respondida')
    this.envelope = envelope
  }
}

const HORAS_CARTAO = 72

/**
 * Uma ferramenta do CRM no registro da B2, com o que o executor da B1 dá às tipadas: idempotência
 * por chave, `validar_apenas`, autorização pelo alvo lido na mesma transação do efeito, cartão para
 * integrante e evento na cadeia. Leitura fica fora da idempotência.
 */
export function ferramentaCrm<E extends z.ZodObject, S = null, R = null>(d: DepsCrm, o: OpcoesFerramenta<E, S, R>): FerramentaCrm {
  const doCatalogo = metadadosDoCatalogo(o.nome)
  if (!doCatalogo && !o.meta) throw new Error(`${o.nome}: fora do catálogo e sem metadados.`)
  const meta: Ferramenta = doCatalogo ?? { nome: o.nome, modulo: 'crm', setor: 'alvo', ...o.meta! }
  const leitura = meta.nivel === 'ler'
  const entrada = (leitura ? o.entrada : o.entrada.extend({ validar_apenas: z.boolean().optional(), chave_idempotencia: z.string().min(8).max(200).optional() })).strict()
  const carregar = async (tx: Tx, e: z.output<E>, ctx: CtxDaLeitura) => (o.carregar ? o.carregar(tx, e, ctx) : ({ alvo: {} as Alvo, s: null as S } as Carregado<S>))
  /** A leitura do pedido: o que não depende do registro se diz antes de lê-lo, e o que não se vê responde como o que não existe. */
  const ler = async (tx: Tx, e: z.output<E>, ctx: ContextoExec) => {
    daEquipeOuDoCliente(ctx)
    const semAlvo = meta.setor === 'alvo' ? null : autorizarFerramenta(ctx, meta, {})
    if (semAlvo && !semAlvo.permitido) throw new ErroPermissao(o.nome, semAlvo.motivo)
    try {
      return await carregar(tx, e, { ...ctx, autorizar: (alvo) => {
        const dec = autorizarFerramenta(ctx, meta, alvo)
        if (!dec.permitido) throw new ErroPermissao(o.nome, dec.motivo)
      } })
    } catch (erro) {
      const motivo = ehNaoAchou(erro) ? impedimentoDaConta(ctx) : null
      throw motivo ? new ErroPermissao(o.nome, motivo) : erro
    }
  }

  const daEquipeOuDoCliente = (ctx: ContextoExec) => {
    // O catálogo expõe `conversa.responder` e `conversa.criar` ao cliente (o chat do app dele), sem olhar
    // de quem é a conversa. A caixa do CRM é só da equipe: a conta de cliente não entra por aqui.
    if (o.do_cliente ? ctx.ator.tipo !== 'pessoa_cliente' || !ctx.ator.cliente_id : ctx.ator.tipo === 'pessoa_cliente')
      throw new ErroPermissao(o.nome, o.do_cliente ? 'Isto é do app do cliente.' : 'O atendimento do escritório não está disponível na conta de cliente.')
  }
  const autorizar = (ctx: ContextoExec, e: z.output<E>, alvo: Alvo, s: S) => {
    daEquipeOuDoCliente(ctx)
    const dec = autorizarFerramenta(ctx, meta, alvo)
    if (!dec.permitido) throw new ErroPermissao(o.nome, dec.motivo)
    o.conferir?.(ctx, e, s)
    return Boolean((dec as { aprovacao?: boolean }).aprovacao)
  }
  const acao = (tx: Tx, ctx: ContextoExec, e: z.output<E>, s: S, r: R, alvo: Alvo, por: Acao<unknown, S, R>['aprovada_por'], cartao_id: string | null, congelado: Record<string, string> | null = null): Acao<z.output<E>, S, R> => ({
    tx, ctx, e, s, r, aprovada_por: por, congelado,
    evento: (ev) => d.eventos.gravar(tx, ctx, { ferramenta: o.nome, nivel: meta.nivel, resultado: 'ok', cliente_id: alvo.cliente_id ?? null, setor: alvo.setor_id ?? null, aprovacao_id: cartao_id, ...ev }),
  })

  const paraDe = async (tx: Tx, ctx: ContextoExec, e: z.output<E>, { alvo, s, certo, dados }: Carregado<S>): Promise<ParaQuem> => {
    const [c] = alvo.cliente_id ? await tx`select nome from cliente where id = ${alvo.cliente_id}` : []
    return { cliente_id: alvo.cliente_id ?? null, cliente: (c?.nome as string | undefined) ?? null, cliente_certo: Boolean(certo), dados: dados ?? null, ...(o.congelar ? { texto: await o.congelar(e, s, tx, ctx) } : {}) }
  }
  const cartaoDe = async (tx: Tx, ctx: ContextoExec, e: z.output<E>, { alvo, s, certo, dados }: Carregado<S>, do_sistema = false) => {
    const quem = o.quem_aprova?.(s) ?? { responsavel_id: null, setor_id: alvo.setor_id ?? null }
    const para = await paraDe(tx, ctx, e, { alvo, s, certo, dados })
    return pedirCartao(d, tx, ctx, { ferramenta: o.nome, nivel: meta.nivel, entrada: e, para, resumo: (await o.resumo?.(e, s, tx, para.texto ?? {})) ?? o.descricao, pedido: o.pedido ?? null, alvo, do_sistema, ...quem })
  }

  const executar = async (bruta: Record<string, unknown>, ctx: ContextoExec): Promise<Envelope> => {
    const { validar_apenas, chave_idempotencia, ...resto } = bruta
    const e = resto as z.output<E>
    const chave = leitura ? null : ((chave_idempotencia as string | undefined) ?? requisicaoAtual()?.chave ?? null)
    const hash = hashDe({ ferramenta: o.nome, entrada: e })
    /** A chave entra na transação do efeito: a mesma chamada em paralelo espera e recebe a mesma resposta. */
    const reservar = async (tx: Tx) => {
      if (!chave || validar_apenas) return
      const nova = await tx`insert into idempotencia (escritorio_id, chave, ferramenta, hash_argumentos, usuario_id) values (${ctx.escritorio_id}, ${chave}, ${o.nome}, ${hash}, ${idDoAtor(ctx.ator)}) on conflict do nothing returning chave`
      if (nova.length) return
      const [ja] = await tx`select ferramenta, hash_argumentos, resposta from idempotencia where chave = ${chave}`
      if (ja!.hash_argumentos !== hash || ja!.ferramenta !== o.nome) throw new ErroRegra('CHAVE_REUSADA', 'A chave de idempotência já foi usada com outro pedido.', 'chave_idempotencia')
      throw new Respondida(ja!.resposta as Envelope)
    }
    const guardar = async (tx: Tx, env: Envelope) => {
      if (chave) await tx`update idempotencia set status_http = ${env.resultado === 'aguardando_aprovacao' ? 202 : 200}, resposta = ${tx.json(env as never)} where chave = ${chave}`
      return env
    }
    let lendo = true
    try {
      let r = null as R
      if (o.fora) {
        const s = await comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
          if (chave && !validar_apenas) {
            const [ja] = await tx`select ferramenta, hash_argumentos, resposta from idempotencia where chave = ${chave}`
            if (ja?.resposta && ja.hash_argumentos === hash) throw new Respondida(ja.resposta as Envelope)
          }
          const c = await ler(tx, e, ctx)
          lendo = false
          if (autorizar(ctx, e, c.alvo, c.s)) throw new ErroPermissao(o.nome, 'Só uma pessoa faz isto.')
          return c.s
        })
        if (validar_apenas) return { resultado: 'ok', dados: { validado: true } }
        r = await o.fora(e, ctx, s)
      }
      // O registro do que já saiu para fora não é cortado pelo prazo do pedido; a escrita comum, sim.
      return await (o.fora ? comEscritorio : comEscritorioNoPrazo)(d.sql, ctx.escritorio_id, async (tx) => {
        await reservar(tx)
        lendo = true
        const lido = await ler(tx, e, ctx)
        lendo = false
        const { alvo, s } = lido
        const cartao = autorizar(ctx, e, alvo, s) && !(await o.dispensa_cartao?.(tx, e, s))
        if (cartao) {
          if (validar_apenas) return { resultado: 'ok', dados: { validado: true, exige_aprovacao: true } }
          return guardar(tx, await cartaoDe(tx, ctx, e, lido))
        }
        const dados = await o.executar(acao(tx, ctx, e, s, r, alvo, null, null))
        // `validar_apenas` percorre tudo e desfaz: a regra conferida é exatamente a que vale.
        if (validar_apenas) throw new SoValidou(dados)
        return guardar(tx, { resultado: 'ok', dados })
      })
    } catch (erro) {
      if (erro instanceof Respondida) return erro.envelope
      if (erro instanceof SoValidou) return { resultado: 'ok', dados: { validado: true, ...o.previa?.(erro.dados as Record<string, unknown>) } }
      if (erro instanceof ErroPermissao || (lendo && ehNaoAchou(erro))) {
        // O que não existe e o que não se vê deixam o mesmo registro: quem pediu lê os próprios eventos.
        await comEscritorio(d.sql, ctx.escritorio_id, (tx) => d.eventos.gravar(tx, ctx, { nome: o.nome, ferramenta: o.nome, nivel: meta.nivel, resultado: 'negado', texto: `Negado: ${erro.message}` }))
      }
      throw erro
    }
  }

  return {
    meta,
    pedido: o.pedido ?? null,
    definicao: definirFerramenta({ nome: o.nome, versao: o.versao ?? 1, descricao_modelo: o.descricao, entrada: entrada as z.ZodObject, meta, exposta_mcp: o.mcp ?? false, recorte: o.recorte ?? 'geral', executar: (e, ctx) => executar(e as Record<string, unknown>, ctx) }),
    pedir: async (tx, ctx, bruta, do_sistema) => {
      const e = o.entrada.strict().parse(bruta) as z.output<E>
      const lido = await carregar(tx, e, { ...ctx, pelo_cartao: true })
      autorizar(ctx, e, lido.alvo, lido.s)
      return cartaoDe(tx, ctx, e, lido, do_sistema)
    },
    refazer: async (tx, ctx, bruta, para) => {
      const e = o.entrada.strict().parse(bruta) as z.output<E>
      const lido = await carregar(tx, e, { ...ctx, pelo_cartao: true })
      const s = o.fixar && para.texto ? o.fixar(lido.s, para.texto) : lido.s
      const estranho = await conferirPedido(tx, para, await paraDe(tx, ctx, e, { ...lido, s }))
      return { resumo: estranho ? '' : ((await o.resumo?.(e, s, tx, para.texto ?? {})) ?? o.descricao), alvo: lido.alvo, estranho }
    },
    aprovada: async (tx, ctx, bruta, quem, cartao_id, para) => {
      const v = o.entrada.strict().safeParse(bruta)
      if (!v.success) throw new ErroEntrada(v.error.issues.map((i) => ({ campo: i.path.join('.') || '(entrada)', mensagem: i.message })))
      const { alvo, s, certo, dados } = await carregar(tx, v.data as z.output<E>, { ...ctx, pelo_cartao: true })
      // A lista do cartão é do dia do pedido. Quem aprova precisa poder fazer isto agora, onde a conversa está agora.
      const pode = autorizarFerramenta(quem, meta, alvo)
      if (!pode.permitido || quem.ator.tipo !== 'pessoa') throw new ErroPermissao(o.nome, pode.permitido ? 'Só uma pessoa decide um cartão de aprovação.' : pode.motivo)
      const por = { usuario_id: quem.ator.perfil.usuario_id, nome: quem.ator.perfil.nome }
      // Quem aprova leu "Enviar a Mercado": se a conversa passou a outro cliente, aquele texto não é dele.
      if (clienteMudou(para, { cliente_id: alvo.cliente_id, cliente_certo: Boolean(certo) })) throw new ErroRegra('CLIENTE_MUDOU', 'O cliente mudou depois que este cartão foi pedido. Recuse e peça outro.', 'cartao_id')
      if (hashDe(para.dados ?? null) !== hashDe(dados ?? null)) throw new ErroRegra('DADO_MUDOU', 'O dado do cliente mudou depois que este cartão foi pedido. Recuse e peça outro.', 'cartao_id')
      autorizar(ctx, v.data as z.output<E>, alvo, s)
      // Vale o modo da categoria de agora: desligada enquanto o cartão esperava, a mensagem não sai.
      await o.dispensa_cartao?.(tx, v.data as z.output<E>, s)
      return o.executar(acao(tx, ctx, v.data as z.output<E>, s, null as R, alvo, { ...por, cartao_id }, cartao_id, para.texto ?? null))
    },
  }
}

/* ---------- Cartão ---------- */

/** Quem pode decidir (04, A.10): quem atende a conversa, quem gere o setor, o Administrador e o dono do integrante. A regra mora no banco (`crm_quem_decide`), porque o gatilho do cartão também a usa. */
async function quemDecide(tx: Tx, a: { responsavel_id: string | null; setor_id: string | null; dono_id: string | null }): Promise<string[]> {
  const [l] = await tx`select crm_quem_decide(escritorio_atual(), ${a.responsavel_id}, ${a.setor_id}, ${a.dono_id}) as ids`
  return l!.ids as string[]
}

/**
 * De que setor é o cartão agora e quem o decide. A conversa pode ter mudado de setor ou de responsável depois do
 * pedido, e a lista assinada é a daquela hora. É a mesma conta do gatilho `cartao_segue_a_conversa`, que diz à tela quem o vê;
 * aqui ela é refeita, porque a coluna do gatilho não é assinada.
 */
async function deAgora(tx: Tx, c: { pode_aprovar?: unknown; usuario_dono_id?: unknown }, args: { alvo: Alvo; entrada: Record<string, unknown> }): Promise<{ alvo: Alvo; pode_aprovar: string[] }> {
  const [cv] = typeof args.entrada.conversa_id === 'string' ? await tx`select setor_id, cliente_id, responsavel_id from conversa where id = ${args.entrada.conversa_id}` : []
  const alvo = cv ? { setor_id: cv.setor_id as string | null, cliente_id: cv.cliente_id as string | null } : args.alvo
  if (!cv) return { alvo, pode_aprovar: c.pode_aprovar as string[] }
  return { alvo, pode_aprovar: await quemDecide(tx, { responsavel_id: cv.responsavel_id as string | null, setor_id: alvo.setor_id ?? null, dono_id: (c.usuario_dono_id as string | null) ?? null }) }
}

const resumoDoSistema = (ctx: ContextoExec, resumo: string) => `Pedido pelo sistema, em nome de ${nomeDoAtor(ctx.ator)}. ${resumo}`

async function pedirCartao(d: DepsCrm, tx: Tx, ctx: ContextoExec, p: { ferramenta: string; nivel: Ferramenta['nivel']; entrada: unknown; para: ParaQuem; resumo: string; pedido: string | null; alvo: Alvo; do_sistema: boolean; responsavel_id: string | null; setor_id: string | null }): Promise<Envelope> {
  const dono = ctx.ator.tipo === 'integrante' ? (ctx.ator.dono?.usuario_id ?? null) : null
  const pode = await quemDecide(tx, { ...p, dono_id: dono })
  if (!pode.length) throw new ErroRegra('SEM_APROVADOR', 'Não há ninguém ativo para aprovar neste setor.')
  // Quem decide sabe que ninguém pediu isto agora: foi o sistema.
  const resumo = p.do_sistema ? resumoDoSistema(ctx, p.resumo) : p.resumo
  // De que setor e cliente é o cartão decide quem o lê, e fica dentro da assinatura.
  const alvo = { setor_id: p.alvo.setor_id ?? null, cliente_id: p.alvo.cliente_id ?? null }
  // Pedido pelo sistema, o cartão diz em nome de que integrante: é como ele que a ação roda, aprovada.
  const argumentos = { crm: p.ferramenta, alvo, entrada: p.entrada, para: p.para, ...(p.do_sistema ? { em_nome_de: idDoAtor(ctx.ator) } : {}) }
  // `extras` repete o setor e o cliente porque é onde a tela os lê (BE-SYNC.md, seção 6); quem decide a leitura é `argumentos.alvo`.
  // `edicao` diz à tela o que se corrige em `argumentos.entrada`; quem decide confere de novo.
  const edicao = { editaveis: EDITAVEIS.filter((k) => (p.entrada as Record<string, unknown>)[k] !== undefined) }
  const [v] = await tx`select now() + make_interval(hours => ${HORAS_CARTAO}) as expira_em`
  // A assinatura cobre o id e o prazo: os dois são escolhidos antes de gravar.
  const c = { id: randomUUID(), ferramenta: p.ferramenta, argumentos, resumo_humano: resumo, pedido_por_tipo: p.do_sistema ? 'sistema' : 'integrante', pedido_por_id: p.do_sistema ? null : idDoAtor(ctx.ator), usuario_dono_id: dono, pode_aprovar: pode, expira_em: new Date(v!.expira_em).toISOString() }
  await tx`
    insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, usuario_dono_id, pode_aprovar, status, expira_em, extras)
    values (${ctx.escritorio_id}, ${c.id}, ${c.ferramenta}, ${tx.json(argumentos as never)}, ${d.assinatura.assinar(ctx.escritorio_id, c)}, ${resumo}, ${c.pedido_por_tipo}, ${c.pedido_por_id}, ${dono}, ${pode}, 'pendente', ${c.expira_em}, ${tx.json({ setor: alvo.setor_id, cliente_id: alvo.cliente_id, edicao })})`
  await d.eventos.gravar(tx, p.do_sistema ? ctxSistema(ctx.escritorio_id) : ctx, { nome: p.ferramenta, ferramenta: p.ferramenta, nivel: p.nivel, resultado: 'aguardando_aprovacao', texto: `Pediu aprovação: ${p.pedido ?? resumo}`, cliente_id: alvo.cliente_id, setor: alvo.setor_id, resultado_ref: c.id, aprovacao_id: c.id })
  return { resultado: 'aguardando_aprovacao', cartao_id: c.id, resumo_humano: resumo, expira_em: c.expira_em }
}

/**
 * O integrante por quem o sistema pede. Quem tomar o worker escreve ali o nome que quiser, e a assinatura confere:
 * ao pedir e de novo ao executar, ele precisa existir, estar ativo e ser do setor da conversa.
 */
export async function emNomeDe(tx: Tx, escritorio_id: string, integrante_id: unknown, conversa_id: unknown, origem: ContextoExec['origem']): Promise<ContextoExec> {
  const [x] = await tx`
    select 1 from integrante i join conversa c on c.setor_id = case when i.setor like 'bpo\\_%' then 'bpo_financeiro' else i.setor end
    where i.id = ${String(integrante_id ?? '')} and c.id = ${String(conversa_id ?? '')}`
  if (!x) throw new ErroPermissao('aprovacao.decidir', 'O integrante deste pedido não atende esta conversa. Recuse e responda por ela.')
  return contextoDeIntegrante(tx, escritorio_id, String(integrante_id), origem)
}

/** O cartão é do CRM? (a rota `aprovacao.decidir` pergunta antes de escolher quem decide) */
export const cartaoDoCrm = (c: { argumentos?: unknown; execucao_id?: unknown } | undefined) => !c?.execucao_id && typeof (c?.argumentos as { crm?: unknown } | null | undefined)?.crm === 'string'

/** O que a pessoa pode mudar ao aprovar, em qualquer cartão do CRM: o que se diz, nunca a quem nem o que vai junto. */
const EDITAVEIS = ['texto', 'variaveis']

export const DecisaoCartao = z
  .object({ cartao_id: z.string().min(1).max(80), decisao: z.enum(['aprovar', 'recusar', 'editar']), comentario: z.string().max(500).optional(), argumentos_editados: z.record(z.string(), z.unknown()).optional() })
  .strict()

/**
 * Decide um cartão do CRM: aprovar executa a ação guardada (04, A.10), como o integrante que pediu,
 * uma vez só, na transação da decisão.
 */
export async function decidirCartaoDoCrm(d: DepsCrm, ferramentas: Map<string, FerramentaCrm>, ctx: ContextoExec, bruta: unknown): Promise<Envelope> {
  const v = DecisaoCartao.safeParse(bruta)
  if (!v.success) throw new ErroEntrada(v.error.issues.map((i) => ({ campo: i.path.join('.') || '(entrada)', mensagem: i.message })))
  const p = v.data
  if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('aprovacao.decidir', 'Só uma pessoa decide um cartão de aprovação.')
  const pessoa = ctx.ator.perfil
  // A correção nunca se perde em silêncio: editar pede o que mudou, e o que mudou pede editar.
  const editou = Object.keys(p.argumentos_editados ?? {}).length > 0
  if (editou !== (p.decisao === 'editar')) throw new ErroEntrada([{ campo: 'argumentos_editados', mensagem: editou ? 'A correção só vale com a decisão de editar e aprovar.' : 'Editar e aprovar exige o que mudou.' }])
  return comEscritorioNoPrazo(d.sql, ctx.escritorio_id, async (tx) => {
    // A conversa antes do cartão, na mesma ordem de quem a transfere ou repassa: uma espera a outra, sem se travarem.
    await tx`select 1 from conversa where id = (select argumentos->'entrada'->>'conversa_id' from cartao_aprovacao where id = ${p.cartao_id} and argumentos ? 'crm') for update`
    const [c] = await tx`select * from cartao_aprovacao where id = ${p.cartao_id} for update`
    if (!c || !cartaoDoCrm(c)) throw new ErroRegra('CARTAO_INEXISTENTE', 'Cartão não encontrado.')
    const args = c.argumentos as { crm: string; alvo: { setor_id: string | null; cliente_id: string | null }; entrada: Record<string, unknown>; para: ParaQuem; em_nome_de?: string }
    const agora = await deAgora(tx, c, { alvo: args.alvo ?? {}, entrada: args.entrada ?? {} })
    // Lista vazia não abre o cartão a mais ninguém.
    const motivo = agora.pode_aprovar?.length ? motivoParaNaoDecidir({ ...ctx, origem: 'tela' }, { ...(c as CartaoADecidir), decide_agora: null, pode_aprovar: agora.pode_aprovar }) : 'Não há ninguém ativo para decidir neste setor.'
    if (motivo) throw new ErroPermissao('aprovacao.decidir', motivo)
    if (c.status !== 'pendente') {
      // O segundo clique recebe a mesma resposta, sem executar de novo.
      if (c.resposta && c.decidido_por === pessoa.usuario_id) return { resultado: 'ok', dados: c.resposta }
      throw new ErroRegra('CARTAO_DECIDIDO', `Este cartão já está ${c.status}.`)
    }
    if (c.expira_em && new Date(c.expira_em) < d.agora()) throw new ErroRegra('CARTAO_EXPIRADO', 'Este cartão expirou.')
    // O `Date` do banco vira texto com os milissegundos, como foi assinado.
    if (!d.assinatura.confere(ctx.escritorio_id, { ...c, expira_em: c.expira_em && new Date(c.expira_em).toISOString() })) {
      console.error(JSON.stringify({ nivel: 'seguranca', modulo: 'crm', codigo: 'CARTAO_SEM_ASSINATURA', escritorio_id: ctx.escritorio_id, cartao_id: c.id, quem: pessoa.usuario_id, decisao: p.decisao }))
      if (p.decisao !== 'recusar') throw new ErroRegra('CARTAO_ALTERADO', 'O cartão não confere com a assinatura do servidor: não executo. Recuse e peça de novo.')
      // Quem está na lista tira da fila o que não vale, e nada do que o cartão guarda é lido.
      const dados = { cartao_id: c.id, status: 'recusado', resultado: null }
      await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'recusado', decidido_por = ${pessoa.usuario_id}, decidido_em = now(), comentario = ${p.comentario ?? null}, resposta = ${tx.json(dados)} where id = ${c.id}`)
      await d.assinatura.selar(tx, c.id)
      await d.eventos.gravar(tx, ctx, { nome: 'aprovacao.decidir', ferramenta: 'aprovacao.decidir', nivel: 'executar', resultado: 'recusado', texto: `${nomeDoAtor(ctx.ator)} recusou um cartão que não confere com a assinatura do servidor`, aprovacao_id: c.id, resultado_ref: c.id })
      return { resultado: 'ok', dados }
    }
    const entrada = { ...args.entrada, ...p.argumentos_editados }
    const troca = campoNaoEditavel(args.entrada, entrada, EDITAVEIS)
    if (troca !== null) throw new ErroRegra('CAMPO_NAO_EDITAVEL', `No cartão só dá para mudar o texto e as variáveis (${troca} não muda). Recuse e peça outro.`, `argumentos_editados.${troca}`)
    // Editar sem mudar nada é aprovar.
    const mudou = hashDe(entrada) !== hashDe(args.entrada)
    const status = p.decisao === 'recusar' ? 'recusado' : mudou ? 'editado_e_aprovado' : 'aprovado'
    let resposta: unknown = null
    const f = ferramentas.get(args.crm)
    if (p.decisao === 'recusar' && f) {
      // Recusar também é decidir: quem já não atende o setor, ou o cliente, não tira da fila o que é de outros.
      const pode = autorizarFerramenta(ctx, f.meta, agora.alvo)
      if (!pode.permitido) throw new ErroPermissao('aprovacao.decidir', pode.motivo)
    }
    if (p.decisao !== 'recusar') {
      if (!f) throw new ErroRegra('FERRAMENTA_DESCONHECIDA', `A ferramenta ${args.crm} não existe mais.`)
      const como = c.pedido_por_tipo === 'sistema' ? await emNomeDe(tx, ctx.escritorio_id, args.em_nome_de, args.entrada.conversa_id, 'tela') : await contextoDeIntegrante(tx, ctx.escritorio_id, c.pedido_por_id, 'tela', c.usuario_dono_id)
      if (c.pedido_por_tipo === 'sistema') {
        // Quem tomar o worker assina o resumo que quiser e guarda no cartão o que quiser. A API refaz os dois da entrada: o que
        // a pessoa leu tem de ser o que vai sair.
        const { resumo, alvo, estranho } = await f.refazer(tx, como, args.entrada, args.para)
        const outroAlvo = (alvo.setor_id ?? null) !== args.alvo.setor_id || (alvo.cliente_id ?? null) !== args.alvo.cliente_id
        if (outroAlvo || estranho || resumoDoSistema(como, resumo) !== c.resumo_humano) {
          console.error(JSON.stringify({ nivel: 'seguranca', modulo: 'crm', codigo: 'CARTAO_COM_OUTRO_RESUMO', escritorio_id: ctx.escritorio_id, cartao_id: c.id, quem: pessoa.usuario_id }))
          throw new ErroRegra('CARTAO_ALTERADO', 'O que este cartão mostra não é o que ele faria agora: não executo. Recuse e, se ainda fizer sentido, responda pela conversa.')
        }
      }
      resposta = await f.aprovada(tx, como, entrada, ctx, c.id, args.para)
    }
    const dados = { cartao_id: c.id, status, resultado: resposta }
    await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = ${status}, decidido_por = ${pessoa.usuario_id}, decidido_em = now(), comentario = ${p.comentario ?? null}, argumentos_editados = ${mudou ? tx.json(p.argumentos_editados as never) : null}, resposta = ${tx.json(dados as never)} where id = ${c.id}`)
    await d.assinatura.selar(tx, c.id)
    await d.eventos.gravar(tx, ctx, { nome: 'aprovacao.decidir', ferramenta: args.crm, nivel: 'executar', resultado: p.decisao === 'recusar' ? 'recusado' : 'aprovado', texto: `${nomeDoAtor(ctx.ator)} ${p.decisao === 'recusar' ? 'recusou' : 'aprovou'}: ${f?.pedido ?? c.resumo_humano}`, cliente_id: args.alvo.cliente_id, setor: args.alvo.setor_id, aprovacao_id: c.id, resultado_ref: c.id })
    return { resultado: 'ok', dados }
  })
}

/* ---------- Quem vê o quê ---------- */

export interface Visiveis {
  /** Setores em que o ator vê tudo; nos restritos, só a carteira e as conversas sem cliente. */
  livres: string[]
  restritos: string[]
  carteira: string[]
}
/** Os setores que `autorizar` deixa ver, na mesma função única: a lista filtra pelo que a ficha permitiria. */
export async function setoresVisiveis(tx: Tx, ctx: ContextoExec, meta: Ferramenta): Promise<Visiveis> {
  const ids = (await tx`select id from setor where arquivado_em is null`).map((s) => String(s.id))
  const pode = (setor_id: string, cliente_id: string | null) => autorizarFerramenta(ctx, meta, { setor_id, cliente_id }).permitido
  const perfil = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : ctx.ator.tipo === 'integrante' ? ctx.ator.dono : undefined
  const livres = ids.filter((s) => pode(s, 'fora-da-carteira'))
  return { livres, restritos: ids.filter((s) => !livres.includes(s) && pode(s, null)), carteira: perfil?.carteira ?? [] }
}

/**
 * Cursor opaco por (data, id). A data vai em texto, com os microssegundos do banco: `Date` corta em
 * milissegundos e pularia linhas gravadas no mesmo instante. Na consulta, `${cur.em}::text::timestamptz`.
 */
export const instante = (tx: Tx, coluna: string) => tx`to_char(${tx(coluna)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
export const cursorDe = (em: string, id: string) => Buffer.from(JSON.stringify([em, id])).toString('base64url')
export function lerCursor(c: string | undefined): { em: string; id: string } | null {
  if (!c) return null
  try {
    const v = z.tuple([z.iso.datetime(), z.string().min(1).max(80)]).parse(JSON.parse(Buffer.from(c, 'base64url').toString('utf8')))
    return { em: v[0], id: v[1] }
  } catch {
    throw new ErroRegra('CURSOR_INVALIDO', 'O cursor não é desta lista. Comece de novo.', 'cursor')
  }
}
export const Cursor = z.string().max(400).optional()
export const Id = z.string().min(1).max(80)
