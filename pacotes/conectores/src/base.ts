import { z } from 'zod'
import { pedirHttps, ErroCofre, type Credenciais, type OpcoesRede, type PedidoHttps, type UsoDoCofre, soDocumento } from '@heild/cofre'
import type { TipoCredencial } from '@heild/cofre/contrato'
import { APROVACAO_INCERTA_A_CONFERIR, avisarAprovacaoAConferir, comEscritorio, comEscritorioNoPrazo, contarQueEstaNoOrgao, type ChavesDoSelo, type ContextoExec, type PortaEventos, type Sql, type Tx } from '@heild/processos'
import { ErroConector, type Capacidade, type Cliente, type ContextoConector, type DefinicaoConector, type FacilidadesProcessamento } from './contrato.ts'

export const FILAS_CONECTORES = {
  /** A cada minuto: varre o que venceu e põe nas filas abaixo. */
  agendar: 'conector.agendar',
  capturar: 'conector.capturar',
  processar: 'conector.processar',
  /** Busca, um a um, o que passou pela fila do órgão sem ser lido. */
  lacuna: 'conector.lacuna',
  /** Envio ou consulta pedidos por um processamento, depois do commit dele. */
  pedido: 'conector.pedido',
  /** Uma vez por dia: validade das credenciais e limpeza. */
  ronda: 'conector.ronda',
} as const

/** Espera crescente para erro passageiro (08, 2.3). Depois da última, fila morta. */
export const ESPERAS_SEGUNDOS = [60, 5 * 60, 30 * 60, 2 * 3600, 12 * 3600] as const

export type Enfileirar = (tx: Tx, fila: string, dados: object, o?: { depois?: Date; singleton?: string }) => Promise<unknown>

export interface Dependencias {
  sql: Sql
  eventos: PortaEventos
  cofre: UsoDoCofre
  credenciais: Credenciais
  conectores: ReadonlyMap<string, DefinicaoConector>
  enfileirar: Enfileirar
  agora: () => Date
  rede: OpcoesRede
  /** Conectores `a_confirmar` que já passaram pelo ensaio. */
  confirmados: ReadonlySet<string> | 'todos'
  /** Conferem o selo da decisão dos cartões. Nulas, nenhum ato com cartão sai. */
  chaves_do_selo: ChavesDoSelo | null
  /**
   * A conferência do motor, para o ato que sai daqui sem passar pelos passos dele (`rotina.reprocessar`): a
   * aprovação e, com `revalidar`, o que o procedimento confere no banco. Lança `ErroRegra` se não vale mais.
   */
  conferir_ato: (tx: Tx, o: { cartao_id: string; revalidar: boolean }) => Promise<void>
  /** Diagnóstico sem conteúdo: conector, capacidade e o nome do erro. */
  registrar: (d: Record<string, unknown>) => void
}

export type Linha = Record<string, any>
export const ctxSistema = (escritorio_id: string, nome: string): ContextoExec => ({ escritorio_id, origem: 'job', ator: { tipo: 'sistema', nome } })
export const mesDe = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 7)
export const mais = (d: Date, segundos: number) => new Date(d.getTime() + segundos * 1000)

export function acharCapacidade(d: Dependencias, conector: string, capacidade: string): { def: DefinicaoConector; cap: Capacidade } {
  const def = d.conectores.get(conector)
  if (!def) throw new ErroConector('CONECTOR_DESCONHECIDO', `O conector ${conector} não existe.`)
  const cap = Object.hasOwn(def.capacidades, capacidade) ? def.capacidades[capacidade] : undefined
  if (!cap) throw new ErroConector('CONECTOR_DESCONHECIDO', `${def.nome} não faz ${capacidade}.`)
  return { def, cap }
}

/** O formato deste conector já foi conferido com o serviço real? */
export const ensaiado = (d: Dependencias, def: DefinicaoConector) => !def.a_confirmar || d.confirmados === 'todos' || d.confirmados.has(def.id)
export const exigirEnsaiado = (d: Dependencias, def: DefinicaoConector) => {
  if (!ensaiado(d, def)) throw new ErroConector('AGUARDANDO_ENSAIO', `${def.nome} está desligado até o ensaio com o serviço real: ${def.a_confirmar}. Depois do ensaio, quem cuida da instalação inclui ${def.id} em HEILD_CONECTORES_CONFIRMADOS.`)
}

/** Qualquer erro vira um dos códigos fixos, com frase nossa: a mensagem original não vai adiante. */
export function traduzirErro(e: unknown): ErroConector {
  if (e instanceof ErroConector) return e
  if (e instanceof ErroCofre) {
    const c = e.codigo
    if (c === 'FALHA_DE_REDE' || c === 'TEMPO_ESGOTADO' || c === 'COFRE_INDISPONIVEL') return new ErroConector('INDISPONIVEL', e.message, { codigo_externo: c })
    if (c === 'RESPOSTA_GRANDE_DEMAIS') return new ErroConector('ESQUEMA_EXTERNO', e.message, { codigo_externo: c })
    if (c === 'SEM_CARTAO') return new ErroConector('DA_CIENCIA', e.message, { codigo_externo: c })
    if (c === 'AGUARDANDO_ENSAIO') return new ErroConector('AGUARDANDO_ENSAIO', e.message, { codigo_externo: c })
    // Erro nosso ou de configuração: a credencial do cliente está boa, e nada para por causa dela.
    if (c === 'HOST_NAO_PERMITIDO' || c === 'CHAMADOR_NAO_AUTORIZADO') return new ErroConector('ENTRADA_INVALIDA', e.message, { codigo_externo: c })
    return new ErroConector('CREDENCIAL', e.message, { codigo_externo: c })
  }
  if (e instanceof z.ZodError || e instanceof SyntaxError) return new ErroConector('ESQUEMA_EXTERNO', 'A resposta veio num formato que não conhecemos. Pode ter havido mudança do outro lado.')
  return new ErroConector('INDISPONIVEL', 'O conector falhou de um jeito inesperado.')
}

export interface Escolhida {
  id: string
  nome: string | null
  documento: string | null
  /** O órgão já aceitou esta credencial alguma vez. */
  confirmada?: boolean
  /** Saiu ao menos um pedido autenticado com ela nesta chamada. */
  usada?: boolean
}

/**
 * Quem leu a resposta e a achou boa avisa o cofre: a credencial está provada (a anterior já pode ser
 * apagada) e o cartão, gasto. HTTP 200 não serve de prova: a recusa do certificado vem dentro dele.
 * Falhar aqui não desfaz o que já aconteceu lá fora; a próxima chamada confirma.
 */
export async function confirmarCredencial(d: Dependencias, o: { escritorio_id: string; conector: string; capacidade: string; credencial: Escolhida | null; cartao_id?: string | null }) {
  const c = o.credencial
  if (!c?.usada || (c.confirmada && !o.cartao_id)) return
  try {
    await d.cofre.confirmar({ escritorio_id: o.escritorio_id, credencial_id: c.id, conector: o.conector, capacidade: o.capacidade, cartao_id: o.cartao_id ?? null })
    c.confirmada = true
  } catch (e) {
    d.registrar({ conector: o.conector, capacidade: o.capacidade, etapa: 'confirmar', codigo: traduzirErro(e).codigo })
  }
}

/** O contexto que o conector recebe: rede só para os hosts dele, segredo só pelo cofre. */
export function contexto(d: Dependencias, o: { def: DefinicaoConector; cap: Capacidade; conexao: Linha; execucao_id: string; cliente: Cliente | null; credencial: Escolhida | null; tempo_ms: number; cartao?: { id: string; entrada: Record<string, unknown> } | null; ao_pedir?: (metodo: string) => void }): ContextoConector {
  const hosts = o.conexao.ambiente === 'teste' ? (o.def.hosts_teste ?? []) : o.def.hosts
  const sinal = AbortSignal.timeout(o.tempo_ms)
  const inicio = Date.now()
  const usar = (uso: Parameters<UsoDoCofre['usar']>[0]['uso']) => {
    if (!o.credencial) throw new ErroConector('CREDENCIAL', 'Esta chamada precisa de credencial e a conexão não tem.')
    if (uso.tipo === 'https') o.credencial.usada = true
    return d.cofre.usar({ escritorio_id: o.conexao.escritorio_id, credencial_id: o.credencial.id, conexao_id: o.conexao.id as string, conector: o.def.id, capacidade: o.cap.nome, cliente_id: o.cliente?.id ?? null, cartao_id: o.cartao?.id ?? null, entrada: o.cartao?.entrada ?? null, uso })
  }
  const rodar = async <T>(f: () => Promise<T>): Promise<T> => {
    if (sinal.aborted) throw new ErroConector('INDISPONIVEL', `${o.def.nome} demorou demais.`)
    try {
      return await f()
    } catch (e) {
      throw traduzirErro(e)
    }
  }
  return {
    escritorio_id: o.conexao.escritorio_id,
    conexao_id: o.conexao.id,
    execucao_id: o.execucao_id,
    cliente: o.cliente,
    titular: o.credencial && { nome: o.credencial.nome, documento: o.credencial.documento },
    configuracao: o.conexao.configuracao,
    ambiente: o.conexao.ambiente,
    sinal,
    agora: d.agora,
    http: (p: PedidoHttps & { credencial?: boolean }) =>
      rodar(async () => {
        const { credencial, ...resto } = p
        const url = URL.canParse(p.url) ? new URL(p.url) : null
        if (!url || url.protocol !== 'https:' || !hosts.includes(url.hostname) || (url.port && url.port !== '443') || url.username) throw new ErroConector('ENTRADA_INVALIDA', 'O conector pediu um endereço fora da lista dele.')
        const sobra = Math.max(o.tempo_ms - (Date.now() - inicio), 1)
        const pedido = { ...resto, tempo_ms: Math.min(resto.tempo_ms ?? 30_000, sobra) }
        o.ao_pedir?.(p.metodo)
        return credencial ? ((await usar({ tipo: 'https', pedido })) as Awaited<ReturnType<ContextoConector['http']>>) : pedirHttps(pedido, null, d.rede, sinal)
      }),
    assinarEventoNfe: (e) => rodar(async () => ((await usar({ tipo: 'assinar_evento_nfe', evento: e })) as { xml: string }).xml),
  }
}

export async function lerCliente(tx: Tx, cliente_id: string | null): Promise<Cliente | null> {
  if (!cliente_id) return null
  const [c] = await tx`
    select c.id, c.nome, c.documento, v.uf from cliente c
    left join lateral (
      select uf from versao_perfil where escritorio_id = c.escritorio_id and cliente_id = c.id and arquivado_em is null
        and vigente_de <= (now() at time zone 'America/Sao_Paulo')::date and (vigente_ate is null or vigente_ate >= (now() at time zone 'America/Sao_Paulo')::date)
      order by vigente_de desc limit 1
    ) v on true where c.id = ${cliente_id}`
  if (!c) throw new ErroConector('ENTRADA_INVALIDA', 'Cliente não encontrado.')
  // O cadastro guarda com máscara; todo órgão quer só os caracteres.
  return { id: c.id, nome: c.nome, documento: soDocumento(c.documento), uf: c.uf ?? null }
}

export async function escolherCredencial(d: Dependencias, tx: Tx, def: DefinicaoConector, cap: Capacidade, conexao: Linha, cliente_id: string | null): Promise<Escolhida | null> {
  if (!cap.credencial?.length) return null
  const l = await d.credenciais.escolher(tx, { tipos: cap.credencial as TipoCredencial[], cliente_id, credencial_id: conexao.credencial_id, destino: def.id })
  if (!l) throw new ErroConector('CREDENCIAL', cap.credencial.includes('a1_cliente') && cliente_id ? 'Este cliente ainda não tem certificado A1 ativo no cofre.' : `${def.nome} está sem credencial ativa.`)
  if (!(l.servicos_autorizados as string[]).includes(cap.servico)) throw new ErroConector('CREDENCIAL', 'O termo da credencial não autoriza este serviço.', { codigo_externo: 'SERVICO_NAO_AUTORIZADO' })
  return { id: l.id, nome: l.titular_nome, documento: l.titular_documento, confirmada: Boolean(l.confirmada_em) }
}

/** O que um conector pode fazer ao gravar: na transação do escritório, com evento e pedido para depois. */
export function facilidades(d: Dependencias, tx: Tx, o: { escritorio_id: string; def: DefinicaoConector; cliente_id: string | null; pedir: FacilidadesProcessamento['pedir'] }): FacilidadesProcessamento {
  return {
    tx,
    agora: d.agora,
    evento: (e) => d.eventos.gravar(tx, ctxSistema(o.escritorio_id, o.def.nome), { nome: e.nome, ferramenta: e.ferramenta ?? e.nome, nivel: 'executar', resultado: 'ok', texto: e.texto, cliente_id: e.cliente_id === undefined ? o.cliente_id : e.cliente_id, setor: e.setor ?? null, resultado_ref: e.resultado_ref ?? null, argumentos_resumo: e.argumentos_resumo, visivel: e.visivel }),
    pedir: o.pedir,
    conferirAprovacao: async (p) => {
      const motivos: (string | null)[] = []
      for (const cartao_id of p.de.cartoes) motivos.push(await avisarAprovacaoAConferir(tx, { escritorio_id: o.escritorio_id, cartao_id, incerto: p.de.incerto, chaves: d.chaves_do_selo, cliente_id: p.cliente_id === undefined ? o.cliente_id : p.cliente_id, setor: o.def.setor, nome: p.nome, numero: p.numero }))
      const motivo = motivos.find(Boolean) ?? null
      return motivo && p.de.cartoes.length > 1 ? APROVACAO_INCERTA_A_CONFERIR : motivo
    },
    contarQueEstaNoOrgao: (p) => contarQueEstaNoOrgao(tx, { ferramenta: p.ferramenta, chave: p.chave, numero: p.numero }),
  }
}

export { comEscritorio, comEscritorioNoPrazo }
