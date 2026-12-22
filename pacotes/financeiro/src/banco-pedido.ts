import { randomUUID } from 'node:crypto'
import { autorizar, bancoAtual, contextoAtual, ErroAprovacao, ErroPermissao, ErroRegra, idDoAtor, nomeDoAtor, pedirJob, registrarEvento, type Alvo } from '@heild/dominio'
import { agora, hoje } from './dinheiro.ts'
import { SETOR, type Aprovador } from './regras.ts'

/** O banco de um pedido (executor da B1), visto daqui: síncrono, sem efeito até o fim. */
export type Fila = Record<string, unknown>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Reg = Record<string, any> & { id: string }
interface BancoPedido {
  escritorioId: string | null
  ler(t: string): Reg[]
  obter(t: string, id: string): Reg | undefined
  /** Só os filhos de um registro (extensão da E7-B no BancoServidor). */
  lerPor(t: string, coluna: string, valor: string): Reg[]
  transacao(f: (tx: { gravar(t: string, l: Reg): void }) => void): void
  decisao?: { cartao_id: string; ferramentas: ReadonlySet<string> } | null
}
export const banco = () => bancoAtual() as unknown as BancoPedido
export const novoId = (p: string) => `${p}-${randomUUID().replaceAll('-', '').slice(0, 20)}`

export function exigirLinha(t: string, id: string, oque: string): Reg {
  const r = banco().obter(t, id)
  if (!r || r.arquivado_em) throw new ErroRegra(`Não encontrei ${oque} ${id}.`, 'NAO_ENCONTRADO')
  return r
}
export const recusar = (m: string, codigo = 'REGRA_DE_NEGOCIO'): never => {
  throw new ErroRegra(m, codigo)
}

/** Autoriza pela função única. Devolve se a decisão pede uma pessoa (integrante em ação irreversível). */
export function autorizado(ferramenta: string, cliente_id: string | null = null): { aprovacao: boolean; motivo: string } {
  const d = autorizar(contextoAtual(), ferramenta, { setor_id: SETOR, cliente_id })
  if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
  return { aprovacao: d.aprovacao === true, motivo: d.aprovacao ? d.motivo : '' }
}

/** Cartão por alçada: diz quem decide e o que a pessoa lê. O executor grava; quem aprova é quem executa. */
export class ErroAlcada extends ErroAprovacao {
  readonly pode_aprovar: string[]
  readonly resumo: string
  constructor(ferramenta: string, motivo: string, alvo: Alvo, o: { pode_aprovar: string[]; resumo: string; registro?: { tabela: string; id?: string } }) {
    super(ferramenta, motivo, alvo, o.registro)
    this.pode_aprovar = o.pode_aprovar
    this.resumo = o.resumo
  }
}

/** Quem tem alçada no Financeiro: Administradores e Gestores que gerem o setor, ativos. */
export function aprovadoresDe(b: { usuarios: Reg[]; vinculos: Reg[]; setores: Reg[] }): Aprovador[] {
  const ids = new Set([SETOR, ...b.setores.filter((s) => s.codigo === SETOR).map((s) => s.id)])
  const d = hoje()
  const gere = new Set(b.vinculos.filter((v) => !v.arquivado_em && ids.has(v.setor_id) && v.modo === 'gestao' && (!v.vigente_ate || String(v.vigente_ate) >= d)).map((v) => v.usuario_id))
  return b.usuarios
    .filter((u) => !u.arquivado_em && u.situacao === 'ativo' && (u.papel === 'administrador' || (u.papel === 'gestor' && gere.has(u.id))))
    .map((u) => ({ id: u.id, papel: u.papel }))
}
export const aprovadores = (papel: 'financeiro' | 'administrador' = 'financeiro') =>
  aprovadoresDe({ usuarios: banco().ler('usuario'), vinculos: banco().ler('vinculo_setor'), setores: banco().ler('setor') }).filter((a) => papel === 'financeiro' || a.papel === 'administrador')

/**
 * Dinheiro que sai, documento fiscal e o que não volta atrás: sempre por cartão, para qualquer
 * ator. Sem decisão, para aqui e vira cartão; com decisão, confere de novo a alçada de quem aprovou.
 */
export function exigirCartao(o: { ferramenta: string; papel: 'financeiro' | 'administrador'; resumo: string; cliente_id?: string | null; registro?: { tabela: string; id?: string } }): string {
  autorizado(o.ferramenta, o.cliente_id ?? null)
  const quem = aprovadores(o.papel).map((a) => a.id)
  const dec = banco().decisao
  const a = contextoAtual().ator
  if (dec?.ferramentas.has(o.ferramenta) && a.tipo === 'pessoa') {
    if (!quem.includes(a.perfil.usuario_id)) throw new ErroPermissao(o.ferramenta, 'Sua alçada mudou: este cartão é de outra pessoa.')
    return dec.cartao_id
  }
  if (!quem.length) recusar('Não há ninguém ativo com alçada para aprovar isto.')
  throw new ErroAlcada(o.ferramenta, 'Uma pessoa com alçada precisa aprovar.', { setor_id: SETOR, cliente_id: o.cliente_id ?? null }, { pode_aprovar: quem, resumo: o.resumo, registro: o.registro })
}

export const quem = () => nomeDoAtor(contextoAtual().ator)
export const quemId = () => idDoAtor(contextoAtual().ator)
export const pessoaAtual = () => {
  const a = contextoAtual().ator
  return a.tipo === 'pessoa' ? a.perfil.usuario_id : null
}

/** Grava linhas e o evento numa transação só. Linha nova recebe id de quem chama. */
export function gravar(linhas: [string, Reg][], ev: { nome: string; ferramenta: string; texto: string; cliente_id?: string | null; ref?: string | null; dados?: Record<string, unknown> }) {
  const quando = agora().toISOString()
  banco().transacao((tx) => {
    for (const [t, l] of linhas) tx.gravar(t, { criado_em: quando, ...l, atualizado_em: quando })
    registrarEvento(tx as never, contextoAtual(), { nome: ev.nome, ferramenta: ev.ferramenta, texto: ev.texto, cliente_id: ev.cliente_id ?? null, setor_id: SETOR, resultado_ref: ev.ref ?? null, argumentos_resumo: ev.dados })
  })
}

export function politica(): Reg {
  return banco().ler('politica_financeira').find((p) => !p.arquivado_em) ?? recusar('O escritório ainda não tem política financeira: configure o Financeiro.')
}
export function exigirMesAberto(comp: string) {
  if (banco().ler('fechamento_financeiro').some((f) => f.competencia === comp && f.situacao === 'fechado')) recusar(`A competência ${comp} está fechada. Reabra o mês com motivo.`, 'COMPETENCIA_FECHADA')
}
export const FILAS_FIN = { emitir: 'financeiro.emitir', aviso: 'financeiro.aviso', lote: 'financeiro.lote', nota: 'financeiro.nota', regua: 'financeiro.regua', rotina: 'financeiro.rotina', varrer: 'financeiro.varrer', reguaDiaria: 'financeiro.regua_diaria' } as const
export const pedir = (fila: string, dados: Record<string, unknown>) => pedirJob({ fila, dados: { escritorio_id: banco().escritorioId, ...dados }, prioridade: 20 })
export const historico = (c: Reg, texto: string) => [...((c.historico as unknown[]) ?? []), { quando: agora().toISOString(), texto }]
