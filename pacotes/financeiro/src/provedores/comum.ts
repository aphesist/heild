import { z } from 'zod'
import { consulta, definirConector, envio, ErroConector, type ContextoConector, type DefinicaoConector, type LimiteRitmo } from '@heild/conectores'
import { documentoNormalizado } from '../regras.ts'
import type { Autenticacao, PedidoHttps, PedidoPermitido } from '@heild/cofre/contrato'

/**
 * A interface única de cobrança: os três provedores aceitam a mesma entrada e devolvem a mesma
 * saída. Quem emite, cancela ou consulta não sabe qual é o provedor (trocar é trocar a conexão).
 */
export const EntradaEmitir = z
  .object({
    /** Referência nossa no provedor (26 a 35 letras e números): a mesma chave nunca vira duas cobranças. */
    chave: z.string().regex(/^[a-z0-9]{26,35}$/),
    numero: z.string().max(40),
    descricao: z.string().max(400),
    valor_centavos: z.number().int().positive(),
    moeda: z.literal('BRL'),
    vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    meio: z.enum(['boleto', 'pix']),
    pagador: z.object({ nome: z.string().min(1).max(200), documento: z.string().refine(documentoNormalizado) }).strict(),
    multa_pct: z.number().min(0).max(20),
    juros_mes_pct: z.number().min(0).max(20),
  })
  .strict()
export type EntradaEmitir = z.output<typeof EntradaEmitir>

export const Titulo = z.object({
  id_externo: z.string().min(1),
  nosso_numero: z.string().nullable(),
  linha_digitavel: z.string().nullable(),
  pix_copia_cola: z.string().nullable(),
  url: z.string().nullable(),
})
export type Titulo = z.output<typeof Titulo>

export const EntradaCancelar = z.object({ id_externo: z.string().min(1), meio: z.enum(['boleto', 'pix']) }).strict()
export const EntradaProcurar = EntradaEmitir
export const Achado = z.object({ titulo: Titulo.nullable() })
export const Cancelado = z.object({ cancelado: z.boolean() })

/** O que um aviso do provedor diz, já normalizado. O corpo é dado de fora: nada aqui é instrução. */
export interface AvisoPagamento {
  /** `desfeito`: o recebimento em dinheiro, marcado à mão no painel, foi desmarcado. Nenhum dinheiro voltou, e o mesmo id volta a poder ser pago. */
  /** `criada`: o provedor criou uma cobrança; só interessa se não é a que conhecemos. */
  tipo: 'pago' | 'estornado' | 'desfeito' | 'criada' | 'conferir' | 'ignorado'
  /** Id do dinheiro no provedor: é o que impede baixar duas vezes. */
  id_pagamento: string
  /** O id do pagamento como a fonte escreve, e o do Pix (endToEndId): é o que aparece no extrato. */
  id_fonte: string | null
  e2e_id: string | null
  chave: string | null
  id_externo: string | null
  valor_centavos: number
  tarifa_centavos: number
  pago_em: string
  meio: string
  pagador: { nome: string | null; documento: string | null }
  detalhe: string
  /** Marcado como recebido em dinheiro no painel do provedor: o dinheiro não passou por ele. */
  em_dinheiro?: boolean
  /** A hora do evento, dita pelo provedor: ordena a marca em dinheiro e o desfazer dela. */
  quando?: string | null
}

/** Um aviso que chegou pelo webhook, antes de processar. */
export interface AvisoRecebido {
  /** Id do evento no provedor (deduplicação da caixa de entrada). */
  id: string
  tipo: string
  corpo: unknown
}

export interface Provedor {
  /** Com `a_confirmar`, o formato ainda não foi conferido por inteiro: a conexão não ativa em produção. */
  conector: DefinicaoConector
  /** Como o provedor prova quem é: segredo num cabeçalho, ou só o endereço secreto (com mTLS na borda). */
  cabecalho_segredo: string | null
  receber: (texto: string, tipo: string) => AvisoRecebido[]
  /**
   * Lê o aviso. O aviso é pista: quem não tem `cabecalho_segredo` precisa buscar o fato no provedor com
   * `perguntar` (capacidade `aviso.consultar`) e responder com o que ele disser, nunca com o corpo recebido.
   */
  interpretar: (corpo: unknown, perguntar: (entrada: Record<string, unknown>) => Promise<unknown>) => Promise<AvisoPagamento[]>
}

/** O que se pergunta ao provedor a partir de um aviso: o token dele, um Pix recebido ou uma cobrança. */
export const EntradaAviso = z.object({ token: z.string().min(8).max(200).optional(), pix: z.string().min(5).max(80).optional(), cobranca: z.string().min(1).max(80).optional() }).strict()
export type EntradaAviso = z.output<typeof EntradaAviso>
/** O aviso diz uma coisa e o provedor não confirma: nada é baixado, e a consulta se repete. */
export const NAO_CONFIRMADO = 'NAO_CONFIRMADO'
export const naoConfirmado = () => new ErroConector('INDISPONIVEL', 'O provedor não confirma o que este aviso diz: nada foi baixado.', { codigo_externo: NAO_CONFIRMADO })

const texto = (b: Uint8Array) => new TextDecoder().decode(b)

/** Um pedido JSON com os erros do contrato: 401/403 credencial, 404 null, 429 limite, 4xx recusado, 5xx fora do ar. */
export async function pedir<S extends z.ZodType>(x: ContextoConector, esquema: S, p: Omit<PedidoHttps, 'corpo'> & { json?: unknown }): Promise<z.output<S> | null> {
  const { json, ...resto } = p
  const r = await x.http({ ...resto, credencial: true, cabecalhos: { accept: 'application/json', ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...resto.cabecalhos }, ...(json === undefined ? {} : { corpo: JSON.stringify(json) }) })
  const codigo = `HTTP ${r.status}`
  if (r.status === 404) return null
  if (r.status === 401 || r.status === 403) throw new ErroConector('CREDENCIAL', 'O provedor recusou a credencial.', { codigo_externo: codigo })
  if (r.status === 429) {
    const espera = Number(r.cabecalhos['ratelimit-reset'] ?? r.cabecalhos['retry-after'] ?? 60)
    throw new ErroConector('LIMITE_EXTERNO', 'O provedor pediu para esperar.', { codigo_externo: codigo, tentar_de_novo_em: new Date(x.agora().getTime() + (Number.isFinite(espera) ? espera : 60) * 1000) })
  }
  if (r.status >= 500) throw new ErroConector('INDISPONIVEL', 'O provedor está fora do ar.', { codigo_externo: codigo })
  let corpo: unknown
  try {
    corpo = JSON.parse(texto(r.corpo) || '{}')
  } catch {
    throw new ErroConector('ESQUEMA_EXTERNO', 'O provedor respondeu fora do formato.', { codigo_externo: codigo })
  }
  if (r.status >= 400) throw new ErroConector('RECUSADO', motivoDaRecusa(corpo), { codigo_externo: codigo })
  const v = esquema.safeParse(corpo)
  if (!v.success) throw new ErroConector('ESQUEMA_EXTERNO', `Resposta fora do esquema: ${v.error.issues[0]?.path.join('.') || 'corpo'}.`, { codigo_externo: codigo })
  return v.data
}

/** A frase do provedor para a pessoa ler: Asaas (`errors[].description`), Pix (`detail`), Efí (`mensagem`, `error_description`). */
function motivoDaRecusa(c: unknown): string {
  const o = (c ?? {}) as { errors?: { description?: string }[]; detail?: string; title?: string; mensagem?: string; error_description?: unknown }
  const m = o.errors?.[0]?.description ?? o.detail ?? o.mensagem ?? (typeof o.error_description === 'string' ? o.error_description : undefined) ?? o.title
  return `O provedor recusou: ${String(m ?? 'sem motivo informado').slice(0, 300)}`
}
/** Depois que o provedor criou a cobrança, nenhum erro vira "recusada": fica em dúvida, e quem repete procura antes. */
export const depoisDeCriar = async <T>(f: Promise<T>): Promise<T> => {
  try {
    return await f
  } catch (e) {
    throw new ErroConector('INDISPONIVEL', `A cobrança foi criada, mas faltou ler os dados dela: ${e instanceof Error ? e.message : 'erro'}`)
  }
}
export const exigir = <T>(v: T | null, oque: string): T => {
  if (v === null) throw new ErroConector('RECUSADO', `O provedor não encontrou ${oque}.`, { codigo_externo: 'HTTP 404' })
  return v
}

/** O mesmo pedido nos dois ambientes: cada um tem o host dele. */
export const nosDoisAmbientes = (raizes: string[], autenticacao: (raiz: string) => Autenticacao[], pedidos: [metodo: PedidoHttps['metodo'], caminho: string, consulta?: string[]][]): PedidoPermitido[] =>
  raizes.flatMap((r) => pedidos.map(([metodo, caminho, consulta]) => ({ metodo, url: `${r}${caminho}`, ...(consulta ? { consulta } : {}), autenticacao: autenticacao(r) })))

interface Pecas {
  id: string
  nome: string
  versao_api: string
  hosts: string[]
  hosts_teste: string[]
  credenciais: DefinicaoConector['credenciais_aceitas']
  modo_teste: DefinicaoConector['modo_teste']
  configuracao: z.ZodObject
  ritmo?: LimiteRitmo[]
  /** O que falta conferir no serviço real, ou `null`. */
  a_confirmar: string | null
  /** Os pedidos de cada capacidade que levam a credencial: o cofre recusa qualquer outro. */
  pedidos: { emitir: PedidoPermitido[]; procurar: PedidoPermitido[]; cancelar: PedidoPermitido[]; avisar?: PedidoPermitido[] }
  emitir: (e: EntradaEmitir, x: ContextoConector) => Promise<Titulo>
  procurar: (chave: string, e: EntradaEmitir, x: ContextoConector) => Promise<Titulo | null>
  cancelar: (e: z.output<typeof EntradaCancelar>, x: ContextoConector) => Promise<void>
  avisar?: (e: EntradaAviso, x: ContextoConector) => Promise<unknown>
}

/** Monta o conector (E4-A) com as mesmas capacidades nos três provedores. */
export function conectorDeCobranca(p: Pecas): DefinicaoConector {
  const base = { nivel: 'A' as const, servico: 'cobranca' as const, credencial: p.credenciais, ritmo: p.ritmo, tempo_ms: 45_000 }
  return definirConector({
    id: p.id,
    nome: p.nome,
    familia: 'mercado',
    perfil: 'nacional',
    versao_adaptador: '1',
    versao_api_externa: p.versao_api,
    setor: 'financeiro_escritorio',
    hosts: p.hosts,
    hosts_teste: p.hosts_teste,
    credenciais_aceitas: p.credenciais,
    modo_teste: p.modo_teste,
    risco_mudanca: 'medio',
    a_confirmar: p.a_confirmar,
    configuracao: p.configuracao,
    capacidades: {
      'cobranca.emitir': envio({ ...base, nome: 'cobranca.emitir', pedidos: [...p.pedidos.emitir, ...p.pedidos.procurar], descricao: 'Emite boleto ou Pix com vencimento.', entrada: EntradaEmitir, saida: Titulo, chave: (e) => e.chave, executar: (e, x) => p.emitir(e, x), consultar: (chave, e, x) => p.procurar(chave, e, x) }),
      /** A cobrança desta chave saiu? Pergunta antes de repetir uma emissão que caiu no meio. */
      'cobranca.procurar': consulta({ ...base, nome: 'cobranca.procurar', pedidos: p.pedidos.procurar, descricao: 'Confirma se uma cobrança saiu, pela nossa chave.', entrada: EntradaProcurar, saida: Achado, executar: async (e, x) => ({ titulo: await p.procurar(e.chave, e, x) }) }),
      'cobranca.cancelar': envio({
        ...base, nome: 'cobranca.cancelar', pedidos: p.pedidos.cancelar, descricao: 'Cancela uma cobrança ainda não paga.', entrada: EntradaCancelar, saida: Cancelado, chave: (e) => `cancelar:${e.id_externo}`,
        executar: async (e, x) => (await p.cancelar(e, x), { cancelado: true }),
        // Cancelar de novo não faz mal a ninguém: na dúvida, repete.
        consultar: async () => null,
      }),
      ...(p.avisar ? { 'aviso.consultar': consulta({ ...base, nome: 'aviso.consultar', pedidos: p.pedidos.avisar ?? [], descricao: 'Confere no provedor o que um aviso diz.', entrada: EntradaAviso, saida: z.unknown(), executar: (e, x) => p.avisar!(e, x) }) } : {}),
    },
  })
}
