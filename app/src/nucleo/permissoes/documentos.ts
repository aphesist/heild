import type { SetorIntegrante } from '@/theme/tipos'
import type { Papel } from '../modelo/entidades'
import type { Contexto, Perfil } from './perfil'

/**
 * Tipo de documento → quem lê, na equipe. A regra é esta tabela, e só ela: vale igual na lista, no
 * link, na busca, na miniatura, no texto extraído e no `sincronizar`.
 *
 * Tipo fora da tabela segue `documento.listar` e a carteira. Tipo da tabela pede, além disso, o
 * vínculo com o setor dono ou um dos papéis. Decisão da coordenação de 22/12/2026, a confirmar
 * pelo dono: folha e holerite têm salário e dado pessoal de empregado. Até ele decidir, fica o lado
 * restrito (coordenação, 23/12/2026): quem tem o setor do DP, membro ou gestor, e o Administrador. O
 * Gestor de outro setor não lê.
 */
export interface LeitoresDoTipo {
  setor: SetorIntegrante
  papeis: readonly Papel[]
}
const PESSOAL: LeitoresDoTipo = { setor: 'dp', papeis: ['administrador'] }
export const QUEM_LE_DOCUMENTO: Readonly<Record<string, LeitoresDoTipo>> = { holerite: PESSOAL, folha: PESSOAL }
/** Documento de outro tipo que mora na área de folha do app do cliente segue a mesma regra. */
export const QUEM_LE_AREA: Readonly<Record<string, LeitoresDoTipo>> = { folha: PESSOAL }

/** O que a regra olha no documento. O tipo sugerido conta: na dúvida, vale o mais fechado. */
export interface DocumentoParaLer {
  tipo?: unknown
  extras?: unknown
}

export function regraDoDocumento(d: DocumentoParaLer): LeitoresDoTipo | null {
  const x = (d.extras ?? {}) as { area?: unknown; tipo_sugerido?: unknown }
  return QUEM_LE_DOCUMENTO[String(d.tipo)] ?? QUEM_LE_DOCUMENTO[String(x.tipo_sugerido)] ?? QUEM_LE_AREA[String(x.area)] ?? null
}

/** `extras.leitura` do que ninguém leu: na fila, o que o leitor não conseguiu, e o formato que ele não lê e nenhuma pessoa confirmou. */
export const NAO_LIDO = ['pendente', 'falhou', 'a_confirmar'] as const
/**
 * O leitor ainda não leu o arquivo, ou não vai ler: o tipo é só o que alguém disse. Até lá o documento
 * não aparece ao cliente, não sai por link nem por envio, e integrante não abre o conteúdo. O que não será
 * lido espera uma pessoa da equipe dizer o tipo (`documento.classificar`). Sem a marca, vale a regra do tipo.
 */
export const naoLido = (d: DocumentoParaLer): boolean => (NAO_LIDO as readonly string[]).includes(String((d.extras as { leitura?: unknown } | null | undefined)?.leitura))

/**
 * Ninguém confirmou o tipo: o leitor não reconheceu o que está escrito no documento, ou não reconheceu o tipo que
 * alguém disse antes de ele ler. Pode ser um papel de pessoal que ele não conhece, e por isso, no cliente, só vê
 * quem pode ver folha, até uma pessoa da equipe dizer o tipo com o arquivo já lido (`extras.tipo_confirmado`:
 * `leitor` ou `pessoa`). O que nunca passa pelo leitor (sem `extras.leitura`) vale pelo tipo, menos o `outro`.
 */
export const tipoIncerto = (d: DocumentoParaLer): boolean => {
  const x = (d.extras ?? {}) as { leitura?: unknown; tipo_confirmado?: unknown }
  if (x.tipo_confirmado === 'leitor' || x.tipo_confirmado === 'pessoa') return false
  return (x.leitura ?? null) !== null || !d.tipo || d.tipo === 'outro'
}

/** O setor dono do documento sensível, para o evento dele não aparecer aos outros setores. */
export const setorDoDocumento = (d: DocumentoParaLer): SetorIntegrante | null => regraDoDocumento(d)?.setor ?? null

/**
 * O nome do arquivo na trilha. Enquanto ninguém sabe o tipo, o nome não vai: se o leitor descobrir
 * depois que é um holerite, o evento antigo não pode mais ser fechado (a trilha não se reescreve).
 */
export const nomeNaTrilha = (d: DocumentoParaLer & { nome_arquivo?: unknown }): string =>
  !d.tipo || d.tipo === 'outro' ? 'um documento ainda sem tipo' : String(d.nome_arquivo)

export function perfilLe(p: Perfil, r: LeitoresDoTipo | null): boolean {
  if (!r || p.papel === 'administrador') return true
  // A exceção da conta vence o papel e o vínculo, como em `autorizarPerfil`.
  const x = p.excecoes.find((e) => e.tela === `aba.${r.setor}`)
  if (x) return x.efeito === 'liberar'
  return r.papeis.includes(p.papel) || p.vinculos.some((v) => v.setor === r.setor)
}

/** Quem age pode ler este documento, pelo tipo dele? O integrante nunca passa do dono (R4). */
export function podeLerDocumento(ctx: Contexto, d: DocumentoParaLer): boolean {
  const a = ctx.ator
  const regra = regraDoDocumento(d)
  // Integrante que age sozinho não herda a leitura de ninguém: folha e holerite, não.
  if (a.tipo === 'integrante' && !a.dono) return !regra
  const p = a.tipo === 'pessoa' ? a.perfil : a.tipo === 'integrante' ? a.dono : null
  return p ? perfilLe(p, regra) : true
}
