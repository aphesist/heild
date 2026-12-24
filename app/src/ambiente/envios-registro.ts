import type { AoCliente } from '@/dados/tipos'
import type { SetorIntegrante } from '@/theme/tipos'

/**
 * O registro do que cada ação com aprovação manda ao cliente. Uma função por
 * ação monta a mensagem, e só ela: o cartão mostra o que ela devolve e aprovar
 * envia o que ela devolve. A lista fechada das ações (as que mandam e as que
 * não mandam) está em `scripts/lib/acoes-cartao.cjs`, conferida no build.
 *
 * Este arquivo não importa nada em tempo de execução: os módulos registram ao
 * carregar, em qualquer ordem.
 */

/** Uma mensagem pronta para sair: o que aparece e por onde vai. */
export interface Envio extends AoCliente {
  setor: SetorIntegrante
  clienteId?: string
  cliente?: string
  /** Conversa do CRM em que entra; sem ela, uma nova é aberta ao enviar. */
  conversa?: string
  /** Quem recebe, para abrir a conversa. */
  pessoa?: { nome: string; papel: string }
  /** A pessoa que manda, quando não é o integrante. */
  por?: string
  /** Quem recebe não tem conversa no CRM (contratante, contador de fora, lead sem conversa). */
  semConversa?: boolean
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DadosAcao = Record<string, any>
type Monta = (dados: DadosAcao) => Envio | Envio[]
type Leitor = (cartaoId: string) => { acao: string; dados: DadosAcao } | undefined

const montadores = new Map<string, Monta>()
const leitores: [prefixo: string, ler: Leitor][] = []

/** O que a ação manda ao cliente. */
export const registrarEnvio = (acao: string, monta: Monta) => void montadores.set(acao, monta)
/** Como achar a ação de um cartão que não guarda tudo na linha do banco (`s03-`, `s10-`…). */
export const registrarLeitor = (prefixo: string, ler: Leitor) => void leitores.push([prefixo, ler])

export const montadorDe = (acao: string) => montadores.get(acao)
export const leitorDe = (cartaoId: string) => leitores.find(([p]) => cartaoId.startsWith(p))?.[1]
