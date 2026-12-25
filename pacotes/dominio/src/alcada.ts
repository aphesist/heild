import { autorizarPerfil, type Alvo } from '@/nucleo/permissoes/autorizar'
import type { Ferramenta } from '@/nucleo/permissoes/ferramentas'
import type { Perfil } from '@/nucleo/permissoes/perfil'
import { ErroAprovacao } from '@/nucleo/repositorios'

/**
 * Alçada entre pessoas (Fundações 6.4: quem aprova é o Gestor do setor; o Administrador, sempre).
 *
 * Quem pode aprovar sai da função única `autorizar`: a pessoa precisa poder usar a ferramenta
 * naquele alvo (módulo, papel mínimo, setor, exceção, carteira) e, por cima disso, ter a alçada.
 * A mesma conta vale para montar o cartão e para conferir, de novo, quem decide.
 */
export interface Alcada {
  /** O mínimo para aprovar. Acima de um valor, a operação pede `administrador`. */
  papel_minimo: 'gestor' | 'administrador'
  /** Segregação: quem não decide de jeito nenhum (quem pediu, quem lançou, quem já deu a primeira aprovação). */
  fora: string[]
  /** Quem pediu pode decidir o próprio cartão: a operação permite, ou a pessoa é a única com alçada. Sem o campo, outra pessoa decide. */
  quem_pede_decide?: true
}

const ordem = { colaborador: 0, gestor: 1, administrador: 2 } as const

export function podeAprovar(p: Perfil, f: Ferramenta, alvo: Alvo, a: Alcada): boolean {
  if (a.fora.includes(p.usuario_id) || ordem[p.papel] < ordem[a.papel_minimo]) return false
  if (!autorizarPerfil(p, f, alvo).permitido) return false
  if (p.papel === 'administrador') return true
  // Exceção por tela abre a tela, não dá alçada: o Gestor precisa gerir o setor do registro.
  const setor = f.setor === 'alvo' ? (alvo.setor_id ?? null) : f.setor === 'geral' ? null : f.setor
  return p.vinculos.some((v) => v.modo === 'gestao' && (!setor || v.setor === setor))
}

/**
 * A operação para e pede a decisão de quem tem alçada. O executor acha as pessoas, grava o cartão
 * (ou recusa, se não há ninguém) e, na aprovação, roda o comando com o perfil de quem aprovou.
 */
export class ErroAlcada extends ErroAprovacao {
  readonly alcada: Alcada
  readonly resumo: string
  constructor(ferramenta: string, motivo: string, alvo: Alvo, o: { alcada: Alcada; resumo: string; registro?: { tabela: string; id?: string } }) {
    super(ferramenta, motivo, alvo, o.registro)
    this.alcada = o.alcada
    this.resumo = o.resumo
  }
}
