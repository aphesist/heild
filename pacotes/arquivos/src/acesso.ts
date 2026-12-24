import { canonizar, regraDoDocumento, type Contexto } from '@heild/dominio'
import { autorizarFerramenta, metadadosDoCatalogo } from '@heild/processos'
import type { TipoDocumento } from './regras.ts'
import { ESPERA_DONO } from './regras.ts'

/**
 * Quem vê um documento, num lugar só. Dizem isso o tipo e a área, a pasta, a visibilidade, a conferência e
 * a identificação da captura, a origem, o cliente, a versão e o arquivamento. Integrante e automação
 * (`porAutomacao`) não mudam nenhum deles, nem para abrir nem para esconder: a ferramenta tipada guarda a
 * mudança como sugestão ou recusa, e uma pessoa com os setores do tipo que sai e do que entra a aplica.
 *
 * A exceção: sugerir que o documento é de outro cliente o tira da vista dos dois na hora (`esperaPorSuspeita`).
 * Vale só com a sugestão gravada junto, e uma pessoa desfaz confirmando de quem ele é.
 *
 * As ferramentas chamam `comSugestao`; o executor passa toda linha gravada por `mudouOAcesso`, venha ela de
 * ferramenta tipada, da porta genérica ou de `linhas`. Ferramenta nova que esqueça a primeira cai na segunda.
 */
type L = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const NO_DOCUMENTO = ['tipo', 'cliente_id', 'origem', 'visivel_ao_cliente', 'versao', 'versao_de', 'mensagem_id', 'arquivado_em', 'backend_id'] as const
const NOS_EXTRAS = ['area', 'enviado_por_login', 'nao_e_pessoal', 'leitura', 'tipo_confirmado', 'versao_nova', 'versao_em', 'sucessora', 'forcada_em', 'sugestoes_recusadas'] as const
const NO_ARQUIVO = ['cliente_id', 'pasta', 'pasta_fixada', 'visibilidade_forcada', 'visibilidade_por', 'dono_confirmado', 'estado', 'suspeita_mensagem_id'] as const

const igual = (a: unknown, b: unknown) => canonizar(a ?? null) === canonizar(b ?? null)
const espera = (l: L) => (ESPERA_DONO.includes(l.conferencia) ? l.conferencia : null)

const sugestao = (l: L) => (l.extras?.cliente_sugerido === undefined ? undefined : String(l.extras.cliente_sugerido))

/**
 * O campo de acesso que esta linha muda, ou `null`. Linha nova: `antes` é `undefined`, e só conta o que já
 * nasceria à vista do cliente, no lugar de outra versão ou como se o cliente a tivesse enviado. A suspeita de
 * documento de pessoal (`tipo_sugerido`) fecha o acesso: qualquer um a põe, e tirá-la é mudança.
 */
export function mudouOAcesso(tabela: string, antes: L | undefined, depois: L | null): string | null {
  // As marcas dizem o que aparece em cada pasta, e as decisões do raio-X, de que cliente é cada uma.
  if (tabela === 'pasta_visivel' || tabela === 'pasta_cliente') return 'pasta'
  if (tabela !== 'documento' && tabela !== 'documento_arquivo') return null
  if (!depois) return 'id'
  if (tabela === 'documento_arquivo') {
    if (!antes) return depois.visibilidade_forcada === true ? 'visibilidade_forcada' : null
    const campo = NO_ARQUIVO.find((k) => !igual(antes[k], depois[k]))
    if (campo) return campo
    if (espera(antes) !== espera(depois)) return 'conferencia'
    return igual(antes.conferencia_detalhe?.identificacao, depois.conferencia_detalhe?.identificacao) ? null : 'identificacao'
  }
  if (!antes) return depois.visivel_ao_cliente ? 'visivel_ao_cliente' : depois.versao_de ? 'versao_de' : depois.origem === 'upload_cliente_app' ? 'origem' : depois.extras?.tipo_confirmado ? 'extras.tipo_confirmado' : depois.metadados?.do_escritorio ? 'metadados.do_escritorio' : null
  const campo = NO_DOCUMENTO.find((k) => !igual(antes[k], depois[k]))
  if (campo) return campo
  const extra = NOS_EXTRAS.find((k) => !igual(antes.extras?.[k], depois.extras?.[k]))
  if (extra) return `extras.${extra}`
  // `null` é a sugestão de deixar sem cliente: a chave presente já conta.
  if (sugestao(antes) !== sugestao(depois)) return 'extras.cliente_sugerido'
  if (regraDoDocumento(antes) && !regraDoDocumento(depois)) return 'extras.tipo_sugerido'
  return igual(antes.metadados?.do_escritorio, depois.metadados?.do_escritorio) ? null : 'metadados.do_escritorio'
}

/**
 * A espera que a suspeita de cliente errado põe no documento. Quem já esperava uma pessoa por outro motivo
 * continua nele. `antes` guarda o conflito de nome, que volta quando a pessoa confirma o cliente.
 */
export function esperaPorSuspeita(d: L, arq: L, s: { cliente_id: string | null; por: string; motivo?: string }): L {
  const nosso = arq.conferencia === 'cliente_mudou' && arq.conferencia_detalhe?.sugerido_por
  if (espera(arq) && !nosso) return arq
  const antes = nosso ? arq.conferencia_detalhe : { estava_visivel: Boolean(d.visivel_ao_cliente), ...(arq.conferencia ? { antes: { conferencia: arq.conferencia, conferencia_detalhe: arq.conferencia_detalhe ?? null } } : {}) }
  return { ...arq, conferencia: 'cliente_mudou', conferencia_detalhe: { ...antes, cliente_sugerido: s.cliente_id, sugerido_por: s.por, motivo: s.motivo ?? null } }
}
/** O que fica na conferência quando uma pessoa diz de quem é: nada, ou o conflito de nome que já havia. */
export const depoisDaEspera = (arq: L): L => arq.conferencia_detalhe?.antes ?? { conferencia: null, conferencia_detalhe: null }

/**
 * A linha sem o que a suspeita de cliente errado pode mudar, para a barreira olhar só o resto. `arq` é como
 * `documento_arquivo` fica no fim da operação: sem ele à espera de uma pessoa, a sugestão não vale, e
 * esconder sem sugestão também não.
 */
export function semASuspeita(tabela: string, antes: L | undefined, depois: L | null, fim: { doc: L | undefined; arq: L | undefined }): L | null {
  if (!depois || !fim.doc) return depois
  const sugerido = fim.doc.extras?.cliente_sugerido
  if (sugerido === undefined || igual(sugerido, fim.doc.cliente_id) || !(espera(fim.arq ?? {}) || !fim.doc.cliente_id)) return depois
  if (tabela === 'documento' && antes) return { ...depois, visivel_ao_cliente: depois.visivel_ao_cliente === false ? antes.visivel_ao_cliente : depois.visivel_ao_cliente, extras: { ...depois.extras, cliente_sugerido: antes.extras?.cliente_sugerido } }
  if (tabela === 'documento_arquivo' && antes && !espera(antes) && depois.conferencia === 'cliente_mudou') return { ...depois, conferencia: antes.conferencia, conferencia_detalhe: antes.conferencia_detalhe }
  return depois
}

/** De que setor é cada tipo: trocar o tipo pede o vínculo com o dono do que sai e com o do que entra. */
const SETOR_DO_TIPO: Partial<Record<TipoDocumento, string>> = { guia: 'fiscal', recibo: 'fiscal', nfse: 'notas', xml: 'notas', holerite: 'dp', folha: 'dp', contrato: 'societario', procuracao: 'societario', certidao: 'societario', cadastro: 'societario' }
/** O tipo de pessoal que alguém ou o leitor suspeitou, se o tipo do documento não é um. Gruda até o DP dizer que não é. */
export const suspeitaDePessoal = (d: L): TipoDocumento | null => (!regraDoDocumento({ tipo: d.tipo }) && regraDoDocumento({ tipo: d.extras?.tipo_sugerido }) ? d.extras.tipo_sugerido : null)
/** `suspeita`: dizer o tipo de um documento que pode ser de pessoal é dizer que não é, e isso é do DP. */
export function setoresDaTroca(de: unknown, para: unknown, mais?: string, suspeita?: unknown): string[] {
  const donos = [...(suspeita && de === para ? [] : [SETOR_DO_TIPO[de as TipoDocumento], SETOR_DO_TIPO[para as TipoDocumento]]), suspeita ? SETOR_DO_TIPO[suspeita as TipoDocumento] : undefined, mais].filter((s): s is string => Boolean(s))
  return donos.length ? [...new Set(donos)] : ['contabil']
}
/**
 * Por que esta pessoa não pode trocar o tipo, ou `null`. Vale a permissão de `documento.classificar` seja qual
 * for a porta: a de confirmar a origem ou de registrar não olha o setor.
 */
export function recusaDaTroca(ctx: Contexto, de: unknown, para: unknown, cliente_id: string | null, suspeita?: unknown): string | null {
  if (de === para && !suspeita) return null
  for (const setor_id of setoresDaTroca(de, para, undefined, suspeita)) {
    const r = autorizarFerramenta(ctx, metadadosDoCatalogo('documento.classificar')!, { setor_id, cliente_id })
    if (!r.permitido) return r.motivo
  }
  return null
}

/**
 * O documento com a sugestão anotada, e nada do acesso mudado. O tipo de pessoal sugerido já fecha o acesso
 * (`regraDoDocumento`), e o trecho lido sai de `metadados`, que os procedimentos leem. A sugestão de outro
 * tipo não apaga a suspeita de pessoal que já havia.
 */
export function comSugestao(d: L, s: { tipo?: string; pasta?: string; cliente_id?: string | null; motivo?: string; por: string; em: string }): L {
  const pessoal = regraDoDocumento({ tipo: s.tipo })
  const extras = {
    ...d.extras,
    ...(s.tipo !== undefined ? { tipo_sugerido: regraDoDocumento(d) && !pessoal ? (d.extras?.tipo_sugerido ?? null) : s.tipo } : {}),
    ...(s.pasta !== undefined ? { pasta_sugerida: s.pasta } : {}),
    ...(s.cliente_id !== undefined ? { cliente_sugerido: s.cliente_id, sugestao_motivo: s.motivo ?? null } : {}),
    ...(s.tipo !== undefined || s.cliente_id !== undefined ? { triar: true } : {}), sugerido_por: s.por, sugerido_em: s.em,
  }
  return { ...d, extras, ...(pessoal && d.metadados ? { metadados: { ...d.metadados, texto_extraido: undefined, valor_centavos: undefined } } : {}), atualizado_em: s.em }
}

/** O que a captura soube é do arquivo que a extensão trouxe, e não passa à versão que entra no lugar dele. */
export function semIdentificacao(detalhe: L | null | undefined): L | null {
  if (!detalhe) return null
  const { identificacao: _i, cnpj_de_outro: _c, espera: _e, ...resto } = detalhe
  void _i
  void _c
  void _e
  return resto
}
