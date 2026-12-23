import { usePersistente, useLoja } from '@/ambiente/loja'
import { canaisSetor, rotuloSetor, type CanalSetor, type ConversaCrm } from '@/dados/crm'
import { useBanco } from '@/nucleo/react'
import type { SetorIntegrante } from '@/theme/tipos'
import { CLAUSULA_TEXTO, CLAUSULA_TITULO, DIAS_PARA_NOVO_ACEITE, HASH_CLAUSULA_V1, VERSAO_CLAUSULA } from './clausula'
import { agoraDemo } from '@/dados/timesheet-tempo'

/**
 * Canal do escritório (04, adendo de 15/11/2026, A.1 e A.7): cada número é de
 * um setor ou compartilhado por vários, e os dois modos convivem. Os nomes dos
 * campos são os do adendo. Fica em `registro_tela` (chave `crm.numeros`), nos
 * dois adaptadores, até a entidade `canal` existir no backend.
 */
export type ModoCanal = 'setor' | 'compartilhado'
/** `integrante` é o padrão com integrantes; `menu` (chatbot sem IA), o padrão sem; `manual` cai no setor de entrada. */
export type TriagemCanal = 'integrante' | 'menu' | 'manual'
export type QuemPassaPeloMenu = 'todos' | 'desconhecidos' | 'por_contexto'
export type EstadoCanal = 'conectada' | 'pedindo_qr' | 'caida' | 'restrita' | 'desconectada'
/** `whatsapp_web`: a conexão do dia a dia, por QR (não oficial). `whatsapp_cloud`: a API oficial da Meta, para massa. */
export type ProvedorCanal = 'whatsapp_web' | 'whatsapp_cloud'

/** O aceite do risco (`whatsapp_web.aceitar_risco`): quem, quando e o texto inteiro que a pessoa leu. */
export interface AceiteRisco {
  por: string
  em: string
  versao: number
  hash: string
  texto: string
  agente: string
}

export interface CanalNumero {
  id: string
  numero: string
  nome: string
  provedor: ProvedorCanal
  modo: ModoCanal
  setores_atendidos: SetorIntegrante[]
  setor_entrada_id: SetorIntegrante
  triagem: TriagemCanal
  quem_passa_pelo_menu: QuemPassaPeloMenu
  estado: EstadoCanal
  /** Desde quando está assim (ISO). */
  estado_desde: string
  /** Detalhe da saúde, em palavras. */
  estado_detalhe?: string
  /** Recebe os leads, o site e os setores sem número. Só um. */
  principal?: boolean
  email?: string
  aceite?: AceiteRisco | null
}

export const rotuloModo: Record<ModoCanal, string> = { setor: 'De um setor', compartilhado: 'Compartilhado' }
export const rotuloTriagem: Record<TriagemCanal, string> = {
  integrante: 'integrante de Atendimento, conversando',
  menu: 'chatbot sem IA, por menu',
  manual: 'uma pessoa repassa',
}
export const rotuloQuemPassa: Record<QuemPassaPeloMenu, string> = {
  por_contexto: 'quem chega sem contexto',
  desconhecidos: 'só número desconhecido',
  todos: 'toda conversa nova',
}

/* ---------- Dados de exemplo ---------- */

const aceiteDeExemplo = (em: string): AceiteRisco => ({
  por: 'Fernanda Lima',
  em,
  versao: VERSAO_CLAUSULA,
  hash: HASH_CLAUSULA_V1,
  texto: `${CLAUSULA_TITULO} ${CLAUSULA_TEXTO}`,
  agente: 'Chrome no computador do escritório',
})

/** O escritório de exemplo já mistura os dois modos: um compartilhado (o principal) e dois de setor. */
export const numerosIniciais: CanalNumero[] = [
  {
    id: 'num-principal',
    numero: '+55 11 93000-0001',
    nome: 'Andrade & Lima',
    provedor: 'whatsapp_web',
    modo: 'compartilhado',
    setores_atendidos: ['gestao_atendimento', 'fiscal', 'dp', 'contabil', 'societario', 'notas', 'consultor'],
    setor_entrada_id: 'gestao_atendimento',
    triagem: 'integrante',
    quem_passa_pelo_menu: 'por_contexto',
    estado: 'conectada',
    estado_desde: '2026-11-02T09:14:00-03:00',
    principal: true,
    email: 'contato@',
    aceite: aceiteDeExemplo('2026-11-02T09:12:00-03:00'),
  },
  {
    id: 'num-fiscal',
    numero: '+55 11 93000-0002',
    nome: 'Andrade & Lima · Fiscal',
    provedor: 'whatsapp_cloud',
    modo: 'setor',
    setores_atendidos: ['fiscal'],
    setor_entrada_id: 'fiscal',
    triagem: 'manual',
    quem_passa_pelo_menu: 'por_contexto',
    estado: 'conectada',
    estado_desde: '2026-09-14T10:00:00-03:00',
    estado_detalhe: 'contratada para os comunicados em massa',
    email: 'fiscal@',
  },
  {
    id: 'num-dp',
    numero: '+55 11 93000-0003',
    nome: 'Andrade & Lima · DP',
    provedor: 'whatsapp_web',
    modo: 'setor',
    setores_atendidos: ['dp'],
    setor_entrada_id: 'dp',
    triagem: 'manual',
    quem_passa_pelo_menu: 'por_contexto',
    estado: 'conectada',
    estado_desde: '2026-11-04T16:40:00-03:00',
    estado_detalhe: 'abra o WhatsApp no celular em 2 dias: depois de 14 sem uso, ele desliga os aparelhos conectados',
    email: 'dp@',
    aceite: aceiteDeExemplo('2026-11-04T16:38:00-03:00'),
  },
]

/** Números ligados na tela antiga (`crm.canais`, um por setor) entram como números de setor. */
export function numerosDosCanais(antigos: CanalSetor[] | undefined): CanalNumero[] {
  const novos = (antigos ?? [])
    .filter((c) => c.numero && !canaisSetor.some((s) => s.setor === c.setor && s.numero === c.numero) && !numerosIniciais.some((n) => n.numero === c.numero))
    .map((c): CanalNumero => canalDeSetor(c))
  return [...numerosIniciais, ...novos]
}

export function canalDeSetor(c: CanalSetor): CanalNumero {
  return {
    id: `num-${c.setor}-${(c.numero ?? '').replace(/\D/g, '').slice(-4)}`,
    numero: c.numero ?? '',
    nome: `Andrade & Lima · ${rotuloSetor[c.setor] ?? c.setor}`,
    provedor: 'whatsapp_cloud',
    modo: 'setor',
    setores_atendidos: [c.setor],
    setor_entrada_id: c.setor,
    triagem: 'manual',
    quem_passa_pelo_menu: 'por_contexto',
    estado: 'conectada',
    estado_desde: agoraDemo(),
    estado_detalhe: c.statusTexto,
    email: c.email,
  }
}

export const CHAVE_NUMEROS = 'crm.numeros'

/** Os números do escritório. Só o de demonstração completo já vem com números; outro escritório começa sem nenhum. */
export function useNumeros() {
  const loja = useLoja()
  const { escritorio } = useBanco()
  return usePersistente<CanalNumero[]>(CHAVE_NUMEROS, () => (escritorio.completo ? numerosDosCanais(loja.estado.memoria?.['crm.canais'] as CanalSetor[] | undefined) : []))
}

/* ---------- Regras ---------- */

export type SituacaoAceite = 'dispensado' | 'ausente' | 'valido' | 'renovar' | 'vencido'

/** Situação do aceite: a API oficial não pede; texto novo dá 30 dias para aceitar de novo. */
export function situacaoAceite(n: Pick<CanalNumero, 'provedor' | 'aceite'>, versao = VERSAO_CLAUSULA, publicadaEm?: string, agora = Date.parse(agoraDemo())): SituacaoAceite {
  if (n.provedor === 'whatsapp_cloud') return 'dispensado'
  if (!n.aceite) return 'ausente'
  if (n.aceite.versao >= versao) return 'valido'
  if (!publicadaEm) return 'renovar'
  return agora - Date.parse(publicadaEm) > DIAS_PARA_NOVO_ACEITE * 864e5 ? 'vencido' : 'renovar'
}

/** O número envia e recebe? Sem aceite não liga; caído ou sem QR, a mensagem não sai. */
export const numeroNoAr = (n: CanalNumero) => n.estado === 'conectada' || n.estado === 'restrita'

/** O que impede este conjunto de valer, em palavras (vazio = pode gravar). */
export function conferirNumero(n: CanalNumero): string | null {
  if (!n.setores_atendidos.length) return 'Escolha ao menos um setor.'
  if (n.modo === 'setor' && n.setores_atendidos.length !== 1) return 'Número de setor atende um setor só.'
  if (!n.setores_atendidos.includes(n.setor_entrada_id)) return 'O setor de entrada precisa ser um dos atendidos.'
  return null
}

/** Troca o modo sem perder a configuração: volta a caber nas regras. */
export function comModo(n: CanalNumero, modo: ModoCanal, temIntegrante: boolean): CanalNumero {
  if (modo === n.modo) return n
  if (modo === 'setor') {
    const setor = n.setores_atendidos.includes(n.setor_entrada_id) ? n.setor_entrada_id : n.setores_atendidos[0]
    return { ...n, modo, setores_atendidos: [setor], setor_entrada_id: setor }
  }
  // Compartilhado: entra a Gestão e Atendimento, que recebe o que ninguém roteou (A.1).
  const setores: SetorIntegrante[] = [...new Set<SetorIntegrante>(['gestao_atendimento', ...n.setores_atendidos])]
  return { ...n, modo, setores_atendidos: setores, setor_entrada_id: 'gestao_atendimento', triagem: temIntegrante ? 'integrante' : 'menu', quem_passa_pelo_menu: 'por_contexto' }
}

/** Troca os setores atendidos; se o de entrada sair, entra o primeiro que ficou (ou a Gestão e Atendimento). */
export function comSetores(n: CanalNumero, setores: SetorIntegrante[]): CanalNumero {
  if (!setores.length) return n
  const entrada = setores.includes(n.setor_entrada_id) ? n.setor_entrada_id : setores.includes('gestao_atendimento') ? 'gestao_atendimento' : setores[0]
  return { ...n, setores_atendidos: setores, setor_entrada_id: entrada }
}

/** A triagem que vale de verdade: sem integrante contratado, o `integrante` cai no menu. */
export const triagemEfetiva = (n: CanalNumero, temIntegrante: boolean): TriagemCanal => (n.triagem === 'integrante' && !temIntegrante ? 'menu' : n.triagem)

/** O número de uma conversa de WhatsApp: o gravado nela; sem ele, o do setor; sem número próprio, o compartilhado que o atende. */
export function numeroDaConversa(c: Pick<ConversaCrm, 'canal' | 'canal_id' | 'setor'>, numeros: CanalNumero[]): CanalNumero | undefined {
  if (c.canal !== 'whatsapp') return undefined
  return numeros.find((n) => n.id === c.canal_id) ?? numeroProprioDe(c.setor, numeros) ?? numeros.find((n) => n.modo === 'compartilhado' && n.setores_atendidos.includes(c.setor)) ?? numeros.find((n) => n.principal)
}

/** O número só deste setor, quando existe. */
export const numeroProprioDe = (setor: SetorIntegrante, numeros: CanalNumero[]) => numeros.find((n) => n.modo === 'setor' && n.setores_atendidos[0] === setor)

/** "+55 11 93000-0001" no lugar do que a pessoa digitou; `null` se não é um telefone do Brasil. */
export function formatarNumero(v: string): string | null {
  let d = v.replace(/\D/g, '')
  if (d.startsWith('55') && d.length > 11) d = d.slice(2)
  if (d.length !== 10 && d.length !== 11) return null
  if (Number(d.slice(0, 2)) < 11) return null
  const meio = d.length === 11 ? 7 : 6
  return `+55 ${d.slice(0, 2)} ${d.slice(2, meio)}-${d.slice(meio)}`
}
