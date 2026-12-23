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
 * As ferramentas chamam `comSugestao`; o executor passa toda linha gravada por `mudouOAcesso`, venha ela de
 * ferramenta tipada, da porta genérica ou de `linhas`. Ferramenta nova que esqueça a primeira cai na segunda.
 */
type L = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const NO_DOCUMENTO = ['tipo', 'cliente_id', 'origem', 'visivel_ao_cliente', 'versao', 'versao_de', 'mensagem_id', 'arquivado_em', 'backend_id'] as const
const NOS_EXTRAS = ['area', 'enviado_por_login'] as const
const NO_ARQUIVO = ['cliente_id', 'pasta', 'pasta_fixada', 'visibilidade_forcada', 'visibilidade_por', 'dono_confirmado', 'estado', 'suspeita_mensagem_id'] as const

const igual = (a: unknown, b: unknown) => canonizar(a ?? null) === canonizar(b ?? null)
const espera = (l: L) => (ESPERA_DONO.includes(l.conferencia) ? l.conferencia : null)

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
  if (!antes) return depois.visivel_ao_cliente ? 'visivel_ao_cliente' : depois.versao_de ? 'versao_de' : depois.origem === 'upload_cliente_app' ? 'origem' : depois.metadados?.do_escritorio ? 'metadados.do_escritorio' : null
  const campo = NO_DOCUMENTO.find((k) => !igual(antes[k], depois[k]))
  if (campo) return campo
  const extra = NOS_EXTRAS.find((k) => !igual(antes.extras?.[k], depois.extras?.[k]))
  if (extra) return `extras.${extra}`
  if (regraDoDocumento(antes) && !regraDoDocumento(depois)) return 'extras.tipo_sugerido'
  return igual(antes.metadados?.do_escritorio, depois.metadados?.do_escritorio) ? null : 'metadados.do_escritorio'
}

/** De que setor é cada tipo: trocar o tipo pede o vínculo com o dono do que sai e com o do que entra. */
const SETOR_DO_TIPO: Partial<Record<TipoDocumento, string>> = { guia: 'fiscal', recibo: 'fiscal', nfse: 'notas', xml: 'notas', holerite: 'dp', folha: 'dp', contrato: 'societario', procuracao: 'societario', certidao: 'societario', cadastro: 'societario' }
export function setoresDaTroca(de: unknown, para: unknown, mais?: string): string[] {
  const donos = [SETOR_DO_TIPO[de as TipoDocumento], SETOR_DO_TIPO[para as TipoDocumento], mais].filter((s): s is string => Boolean(s))
  return donos.length ? [...new Set(donos)] : ['contabil']
}
/**
 * Por que esta pessoa não pode trocar o tipo, ou `null`. Vale a permissão de `documento.classificar` seja qual
 * for a porta: a de confirmar a origem ou de registrar não olha o setor.
 */
export function recusaDaTroca(ctx: Contexto, de: unknown, para: unknown, cliente_id: string | null): string | null {
  if (de === para) return null
  for (const setor_id of setoresDaTroca(de, para)) {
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
export function comSugestao(d: L, s: { tipo?: string; pasta?: string; cliente_id?: string | null; por: string; em: string }): L {
  const pessoal = regraDoDocumento({ tipo: s.tipo })
  const extras = {
    ...d.extras,
    ...(s.tipo !== undefined ? { tipo_sugerido: regraDoDocumento(d) && !pessoal ? (d.extras?.tipo_sugerido ?? null) : s.tipo } : {}),
    ...(s.pasta !== undefined ? { pasta_sugerida: s.pasta } : {}),
    ...(s.cliente_id !== undefined ? { cliente_sugerido: s.cliente_id } : {}),
    ...(s.tipo !== undefined || s.cliente_id !== undefined ? { triar: true } : {}), sugerido_por: s.por, sugerido_em: s.em,
  }
  return { ...d, extras, ...(pessoal && d.metadados?.texto_extraido ? { metadados: { ...d.metadados, texto_extraido: undefined } } : {}), atualizado_em: s.em }
}

/** O que a captura soube é do arquivo que a extensão trouxe, e não passa à versão que entra no lugar dele. */
export function semIdentificacao(detalhe: L | null | undefined): L | null {
  if (!detalhe) return null
  const { identificacao: _i, cnpj_de_outro: _c, ...resto } = detalhe
  void _i
  void _c
  return resto
}
