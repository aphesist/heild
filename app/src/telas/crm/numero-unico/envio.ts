import { usePersistente } from '@/ambiente/loja'
import type { ArgumentoCartao } from '@/dados/tipos'
import type { SetorIntegrante } from '@/theme/tipos'

/**
 * Envio ao cliente por categoria (04, A.11; 02, adendo "Envio ao cliente"):
 * cada categoria de mensagem padronizada tem um de três modos. O cartão é o
 * padrão. A triagem conversando sai sem aprovação; o que não é padronizado
 * sempre pede aprovação. Uma configuração só, usada em Configurações ›
 * Integrantes e em CRM › Números.
 */
export type ModoEnvio = 'cartao' | 'automatico' | 'desligado'

export const rotuloModoEnvio: Record<ModoEnvio, string> = { cartao: 'Cartão', automatico: 'Automático', desligado: 'Desligado' }

export interface CategoriaEnvio {
  id: string
  /** `aviso`: o escritório manda quando algo acontece. `resposta`: o cliente pergunta. */
  grupo: 'aviso' | 'resposta'
  nome: string
  quando: string
  setor: SetorIntegrante
  /** A mensagem padronizada, com variáveis. */
  modelo: string
  anexo?: string
}

export const categoriasEnvio: CategoriaEnvio[] = [
  { id: 'guia_emitida', grupo: 'aviso', nome: 'Guia emitida', quando: 'a guia do cliente fica pronta', setor: 'fiscal', modelo: 'Oi, {nome}! A sua guia de {guia} de {competencia} está pronta: {valor}, vence em {vencimento}. Segue em anexo.', anexo: '{guia} {competencia}.pdf' },
  { id: 'documento_faltando', grupo: 'aviso', nome: 'Documento faltando', quando: 'falta algo para fechar o mês', setor: 'contabil', modelo: 'Oi, {nome}! Para fechar {competencia}, falta {documento}. Pode mandar por aqui mesmo.' },
  { id: 'prazo_chegando', grupo: 'aviso', nome: 'Prazo chegando', quando: 'faltam 2 dias para vencer', setor: 'fiscal', modelo: 'Oi, {nome}! Passando para lembrar: {guia} de {competencia} vence em {vencimento}.' },
  { id: 'tarefa_concluida', grupo: 'aviso', nome: 'Serviço concluído', quando: 'termina uma tarefa que o cliente acompanha', setor: 'societario', modelo: 'Oi, {nome}! {servico}: concluído. Os documentos estão no app.' },
  { id: 'admissao_feita', grupo: 'aviso', nome: 'Admissão feita', quando: 'o registro no eSocial é aceito', setor: 'dp', modelo: 'Oi, {nome}! A admissão de {funcionario} está feita, com início em {vencimento}.' },
  { id: 'resposta_guia', grupo: 'resposta', nome: 'Guia já emitida', quando: '“Pode mandar o DAS de novo?”', setor: 'fiscal', modelo: 'Oi, {nome}! Segue de novo a guia de {guia} de {competencia}, que vence em {vencimento}.', anexo: '{guia} {competencia}.pdf' },
  { id: 'resposta_prazo', grupo: 'resposta', nome: 'Data de vencimento', quando: '“Até quando pago o ISS?”', setor: 'fiscal', modelo: 'Oi, {nome}! {guia} de {competencia} vence em {vencimento}.' },
  { id: 'resposta_documento', grupo: 'resposta', nome: 'Documento recebido', quando: '“Chegou o extrato que mandei?”', setor: 'contabil', modelo: 'Oi, {nome}! Chegou sim: {documento}. Já está com o setor.' },
  { id: 'resposta_andamento', grupo: 'resposta', nome: 'Andamento de um serviço', quando: '“Como está a alteração contratual?”', setor: 'societario', modelo: 'Oi, {nome}! {servico} está em andamento. Aviso por aqui quando terminar.' },
]

export type ConfigEnvio = Record<string, ModoEnvio>

/** Toda categoria começa no cartão. */
export const envioInicial: ConfigEnvio = Object.fromEntries(categoriasEnvio.map((c) => [c.id, 'cartao']))

export const CHAVE_ENVIO = 'crm.envio.categorias'
export const useEnvio = () => usePersistente<ConfigEnvio>(CHAVE_ENVIO, envioInicial)
export const modoDe = (cfg: ConfigEnvio, id: string): ModoEnvio => cfg[id] ?? 'cartao'

/** O que os argumentos do cartão carregam (a ação guardada; aprovar executa com eles). */
export interface ArgumentosEnvio {
  tipo: 'enviar_modelo'
  categoria: string
  conversa_id: string
  cliente_id: string
  nome: string
  guia?: string
  competencia?: string
  valor?: number
  vencimento?: string
  documento?: string
  servico?: string
  funcionario?: string
  canal: 'whatsapp' | 'email' | 'app'
}

const ddmm = (iso?: string) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : (iso ?? ''))
const brl = (v?: number) => (v === undefined ? '' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' '))

const trocar = (t: string, a: Partial<ArgumentosEnvio>) =>
  t.replace(/\{(\w+)\}/g, (_m, k: string) => (k === 'valor' ? brl(a.valor) : k === 'vencimento' ? ddmm(a.vencimento) : String((a as Record<string, unknown>)[k] ?? '')))

/** O texto puro que sai para o cliente, com os argumentos do cartão. */
export function textoDoEnvio(a: ArgumentosEnvio): string {
  const c = categoriasEnvio.find((x) => x.id === a.categoria)
  return c ? trocar(c.modelo, a) : ''
}
export function anexoDoEnvio(a: ArgumentosEnvio): string | undefined {
  const c = categoriasEnvio.find((x) => x.id === a.categoria)
  return c?.anexo ? trocar(c.anexo, a).replace(/\//g, '-') : undefined
}

/** Valores de exemplo, para mostrar como a mensagem sai. */
export const exemploEnvio: Omit<ArgumentosEnvio, 'categoria'> = { tipo: 'enviar_modelo', conversa_id: '', cliente_id: 'c2', nome: 'João', guia: 'DAS', competencia: '10/2026', valor: 1284.1, vencimento: '2026-11-20', documento: 'o extrato do banco', servico: 'Alteração contratual', funcionario: 'Carla Dias', canal: 'whatsapp' }

/** As linhas do cartão: só o que a mensagem da categoria usa, cada valor editável no lugar. */
export function argumentosDoEnvio(args: ArgumentosEnvio, para: string): ArgumentoCartao[] {
  const cat = categoriasEnvio.find((x) => x.id === args.categoria)
  if (!cat) return [{ rotulo: 'Para', valor: para }]
  const usa = (k: string) => new RegExp(`\\{${k}\\}`).test(`${cat.modelo} ${cat.anexo ?? ''}`)
  return [
    { rotulo: 'Para', valor: para },
    ...(usa('guia') ? [{ rotulo: 'Guia', valor: args.guia!, campo: 'guia', bruto: args.guia, editavel: { tipo: 'escolha' as const, opcoes: ['DAS', 'ISS', 'ICMS', 'PIS/COFINS', 'FGTS', 'INSS'].map((v) => ({ valor: v, rotulo: v })) } }] : []),
    ...(usa('competencia') ? [{ rotulo: 'Competência', valor: args.competencia!, campo: 'competencia', bruto: args.competencia, editavel: { tipo: 'competencia' as const } }] : []),
    ...(usa('valor') ? [{ rotulo: 'Valor', valor: brl(args.valor), campo: 'valor', bruto: args.valor, editavel: { tipo: 'dinheiro' as const, min: 0.01 } }] : []),
    ...(usa('vencimento') ? [{ rotulo: cat.id === 'admissao_feita' ? 'Início' : 'Vencimento', valor: args.vencimento!.split('-').reverse().join('/'), campo: 'vencimento', bruto: args.vencimento, editavel: { tipo: 'data' as const } }] : []),
    ...(usa('documento') ? [{ rotulo: 'Documento', valor: args.documento!, campo: 'documento', bruto: args.documento, editavel: { tipo: 'texto' as const } }] : []),
    ...(usa('servico') ? [{ rotulo: 'Serviço', valor: args.servico!, campo: 'servico', bruto: args.servico, editavel: { tipo: 'texto' as const } }] : []),
    ...(usa('funcionario') ? [{ rotulo: 'Funcionário', valor: args.funcionario!, campo: 'funcionario', bruto: args.funcionario, editavel: { tipo: 'texto' as const } }] : []),
  ]
}
