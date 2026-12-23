import { agoraDemo } from '@/dados/timesheet-tempo'
import { banco } from '../banco'
import type { Transacao } from '../banco/banco'
import type { Convite, Evento, Id, Papel, Usuario, VinculoSetor } from '../modelo/entidades'
import { autorizar, ErroPermissao, ErroRegra } from '../permissoes/autorizar'
import { contextoSistema, nomeDoAtor, type Contexto } from '../permissoes/perfil'
import { resumoSimples } from '../semente/equipe-demo'
import { contextoAtual } from './contexto'
import { regraDaConta } from './regras-conta'
import { agora, novoId, registrarEvento } from './repositorio'

/**
 * Contas da equipe (Fundações 2.4, 2.5 e o adendo "contas da equipe" de
 * 15/11/2026): criação manual com código de uso único, primeiro acesso,
 * verificação em duas etapas e perfil de trabalho. Os nomes de ferramenta e de
 * evento são os do plano, para a tela encaixar na API depois.
 *
 * Tudo aqui é simulação: o código de acesso, o segredo do autenticador e os
 * códigos de recuperação são fictícios. Mesmo assim, o banco guarda só o
 * resumo (hash) deles, como o servidor fará; o texto aparece uma vez na tela.
 *
 * Sem tabela nova: o código vive em `convite` (extras.forma = 'codigo') e o
 * resto em `usuario.extras`.
 */

export const VALIDADE_CODIGO_HORAS = 48
export const MAX_TENTATIVAS = 5
export const BLOQUEIO_MINUTOS = 15
export const TOTAL_CODIGOS_RECUPERACAO = 8

/**
 * O "agora" do que se mostra ou se guarda como data: o dia da demonstração, com
 * a hora do relógio.
 *
 * Exceção decidida pela coordenação (DECISOES, 23/12): a pausa por tentativas
 * demais usa o relógio de verdade. É um contador de minutos, criado e consumido
 * na mesma sessão; no relógio da demonstração, um bloqueio às 23h50 prenderia a
 * conta por quase um dia.
 */
export const agoraDaDemonstracao = () => Date.parse(agoraDemo())

/** Sem 0, O, 1 e I: o código é ditado ou digitado à mão. */
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export interface Verificacao {
  /** Resumos dos códigos de recuperação ainda não usados. */
  codigos: string[]
  ligada_em: string
}

export interface ExtrasConta {
  /** Conta criada só com o e-mail: a pessoa escreve o nome no primeiro acesso. */
  sem_nome?: boolean
  forma_criacao?: 'convite' | 'codigo'
  telefone?: string
  foto?: string
  verificacao?: Verificacao | null
  termo_aceito_em?: string
  /** Deixou de aguardar sem ter entrado: reativar devolve à espera, nunca direto a "ativa". */
  sem_primeiro_acesso?: boolean
  /** Erros na segunda etapa: ficam na conta, para recarregar a página não zerar a espera. */
  segunda_etapa?: { tentativas: number; bloqueada_ate?: string | null } | null
}

export interface ExtrasCodigo {
  forma: 'codigo'
  codigo_hash: string
  gerado_em: string
  tentativas: number
  bloqueado_ate?: string | null
}

export const extrasDaConta = (u: Usuario | undefined): ExtrasConta => (u?.extras ?? {}) as ExtrasConta
const extrasDoCodigo = (c: Convite) => c.extras as unknown as ExtrasCodigo
export const ehConviteDeCodigo = (c: Convite) => c.tipo === 'usuario_escritorio' && (c.extras as { forma?: string } | undefined)?.forma === 'codigo'

/** O convite por e-mail ainda sem resposta (vencido ou não): só ele abre o link de convite. */
export function conviteDeEmailPendente(convites: Convite[], email: string): Convite | undefined {
  return convites.find((c) => c.tipo === 'usuario_escritorio' && !ehConviteDeCodigo(c) && c.destino === email && !c.aceito_em && !c.recusado_em)
}

/** A política do escritório, lida do banco: quem grava não confia no que a tela manda. */
const politicaDe = (tx: Transacao) => tx.ler('escritorio')[0]?.configuracao.segundo_fator

/** Administrador e Gestor sempre usam a verificação em duas etapas; o escritório pode exigir de todos. */
export function exigeSegundoFator(papel: Papel, politica?: string): boolean {
  return papel === 'administrador' || papel === 'gestor' || politica === 'todos'
}

/* ---------- Códigos ---------- */

export const normalizarCodigo = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '')
/** `ABCD-EFGH-JKLM`, conforme a pessoa digita. */
export const formatarCodigo = (c: string, grupos = 3) => (normalizarCodigo(c).slice(0, grupos * 4).match(/.{1,4}/g) ?? []).join('-')

function sortear(grupos: number): string {
  const n = new Uint8Array(grupos * 4)
  crypto.getRandomValues(n)
  return formatarCodigo(Array.from(n, (x) => ALFABETO[x % ALFABETO.length]).join(''), grupos)
}

async function resumo(texto: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizarCodigo(texto))
  if (crypto.subtle) return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) => x.toString(16).padStart(2, '0')).join('')
  // Sem contexto seguro (http numa rede local): resumo simples, só para a demonstração.
  return resumoSimples(normalizarCodigo(texto))
}

/* ---------- Escrita ---------- */

function exigir(ferramenta: string): Contexto {
  const ctx = contextoAtual()
  const d = autorizar(ctx, ferramenta, {})
  if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
  return ctx
}

/** Só a própria pessoa mexe na própria verificação (o Administrador tem a ferramenta de redefinir). */
function exigirDono(ferramenta: string, usuarioId: Id): Contexto {
  const ctx = exigir(ferramenta)
  if (ctx.ator.tipo === 'pessoa' && ctx.ator.perfil.usuario_id !== usuarioId) throw new ErroPermissao(ferramenta, 'Só a própria pessoa faz isso.')
  return ctx
}

/**
 * Na porta de entrada não há sessão (o contexto é o do sistema). Com alguém
 * logado, só a própria pessoa: ninguém faz a segunda etapa de outra.
 */
function naPortaDeEntrada(ferramenta: string, usuarioId: Id): void {
  const { ator } = contextoAtual()
  if (ator.tipo === 'pessoa' && ator.perfil.usuario_id !== usuarioId) throw new ErroPermissao(ferramenta, 'Só a própria pessoa faz isso.')
}

/** Os resumos dos códigos de recuperação. Lista incompleta ou repetida não liga a verificação. */
async function resumirRecuperacao(codigos: string[]): Promise<string[]> {
  const bons = new Set(codigos.map(normalizarCodigo).filter((c) => c.length === 8))
  if (codigos.length !== TOTAL_CODIGOS_RECUPERACAO || bons.size !== TOTAL_CODIGOS_RECUPERACAO) throw new ErroRegra('Faltam os códigos de recuperação: configure a verificação de novo.')
  return Promise.all(codigos.map(resumo))
}

function contaDe(tx: Transacao, id: Id): Usuario {
  const u = tx.obter('usuario', id)
  if (!u) throw new ErroRegra('Não encontrei essa conta.')
  return u
}

function gravarConta(tx: Transacao, u: Usuario, patch: Partial<Usuario>, extras: Partial<ExtrasConta> = {}) {
  tx.gravar('usuario', { ...u, ...patch, extras: { ...u.extras, ...extras }, atualizado_em: agora() })
}

function evento(tx: Transacao, ctx: Contexto, nome: string, usuarioId: Id, texto: string, argumentos?: Evento['argumentos_resumo']) {
  registrarEvento(tx, ctx, { nome, ferramenta: nome, resultado_ref: usuarioId, texto, argumentos_resumo: argumentos })
}

/* ---------- Leitura ---------- */

/** O código vigente de um e-mail: o mais novo que não foi substituído nem revogado. */
export function codigoVigente(convites: Convite[], email: string): Convite | undefined {
  return convites
    .filter((c) => ehConviteDeCodigo(c) && c.destino === email && !c.recusado_em && !c.aceito_em)
    .sort((a, b) => extrasDoCodigo(b).gerado_em.localeCompare(extrasDoCodigo(a).gerado_em))[0]
}

export type EstadoCodigo = 'aguardando' | 'vencido' | 'bloqueado'
export function estadoDoCodigo(c: Convite, quando = agoraDaDemonstracao()): EstadoCodigo {
  const x = extrasDoCodigo(c)
  if (new Date(c.expira_em).getTime() <= quando) return 'vencido'
  if (x.bloqueado_ate && new Date(x.bloqueado_ate).getTime() > Date.now()) return 'bloqueado'
  return 'aguardando'
}

/* ---------- Criação manual e código de acesso ---------- */

export interface CodigoGerado {
  usuarioId: Id
  email: string
  /** Texto do código: só existe aqui, na memória de quem acabou de gerar. */
  codigo: string
  expiraEm: string
}

/** Recusa os códigos ainda abertos de um e-mail (trocado, revogado ou conta cancelada). */
function recusarCodigos(tx: Transacao, email: string): Convite[] {
  const abertos = tx.ler('convite').filter((c) => ehConviteDeCodigo(c) && c.destino === email && !c.recusado_em && !c.aceito_em)
  for (const c of abertos) tx.gravar('convite', { ...c, recusado_em: agoraDemo(), atualizado_em: agora() })
  return abertos
}

function gravarCodigo(tx: Transacao, ctx: Contexto, usuario: Usuario, codigoHash: string): string {
  const quando = agora()
  const expira = new Date(agoraDaDemonstracao() + VALIDADE_CODIGO_HORAS * 3_600_000).toISOString()
  recusarCodigos(tx, usuario.email_login)
  tx.gravar('convite', {
    id: novoId('cv'),
    escritorio_id: banco.escritorioId ?? '',
    criado_em: quando,
    atualizado_em: quando,
    tipo: 'usuario_escritorio',
    destino: usuario.email_login,
    papel_proposto: usuario.papel,
    expira_em: expira,
    enviado_por: ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : 'sistema',
    extras: { forma: 'codigo', codigo_hash: codigoHash, gerado_em: agoraDemo(), tentativas: 0 } satisfies ExtrasCodigo as unknown as Record<string, unknown>,
  })
  guardarTentativas(tx, usuario.email_login, null)
  evento(tx, ctx, 'conta.codigo_acesso.gerar', usuario.id, `${nomeDoAtor(ctx.ator)} gerou um código de acesso para ${usuario.email_login} (vale ${VALIDADE_CODIGO_HORAS} horas)`, { valido_ate: expira })
  return expira
}

export interface NovaConta {
  email: string
  papel: Papel
  vinculos: { setor: string; modo: 'gestao' | 'execucao' }[]
  excecoes?: { tela: string; efeito: 'liberar' | 'bloquear'; nivel?: 'ler' | 'rascunhar' | 'executar'; motivo: string }[]
}

/** Criação manual pelo Administrador, só com o e-mail: a conta nasce aguardando o primeiro acesso. */
export async function criarContaComCodigo(dados: NovaConta): Promise<CodigoGerado> {
  const ctx = exigir('conta.codigo_acesso.gerar')
  const email = dados.email.trim().toLowerCase()
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new ErroRegra('Escreva um e-mail válido.')
  const codigo = sortear(3)
  const hash = await resumo(codigo)
  const id = novoId('u')
  let expiraEm = ''
  banco.transacao((tx) => {
    const repetida = tx.ler('usuario').find((u) => u.email_login.toLowerCase() === email)
    if (repetida) throw new ErroRegra(repetida.situacao === 'desativado' ? 'Já existe uma conta desativada com esse e-mail: em Pessoas, mostre os desativados e reative.' : 'Já existe uma pessoa com esse e-mail.')
    const quando = agora()
    const base = { escritorio_id: banco.escritorioId ?? '', criado_em: quando, atualizado_em: quando }
    const ordem = tx.ler('usuario').reduce((m, u) => Math.max(m, u.ordem ?? 0), 0) + 1
    const usuario: Usuario = { ...base, id, ordem, pessoa_id: `pe-${id}`, nome: email, papel: dados.papel, email_login: email, situacao: 'convidado', segundo_fator: false, ultimo_acesso: 'aguardando o primeiro acesso', preferencias: {}, extras: { sem_nome: true, forma_criacao: 'codigo' } satisfies ExtrasConta as Record<string, unknown> }
    tx.gravar('pessoa', { ...base, id: `pe-${id}`, nome: email, tipo: 'equipe' })
    tx.gravar('usuario', usuario)
    for (const v of dados.papel === 'administrador' ? [] : dados.vinculos) tx.gravar('vinculo_setor', { ...base, id: `vs-${id}-${v.setor}`, usuario_id: id, setor_id: v.setor, modo: v.modo, vigente_de: agoraDemo().slice(0, 10) })
    ;(dados.excecoes ?? []).forEach((x, i) => tx.gravar('excecao_tela', { ...base, id: `x-${id}-${i}`, usuario_id: id, tela_ou_ferramenta: x.tela, efeito: x.efeito, nivel_max: x.nivel, motivo: x.motivo, vigente_de: agoraDemo().slice(0, 10), vigente_ate: null }))
    evento(tx, ctx, 'conta.usuario.salvar', id, `${nomeDoAtor(ctx.ator)} criou a conta de ${email}`)
    expiraEm = gravarCodigo(tx, ctx, usuario, hash)
  })
  return { usuarioId: id, email, codigo, expiraEm }
}

/** Gera (de novo) o código de uma conta que ainda não entrou; o anterior deixa de valer na hora. */
export async function gerarCodigoAcesso(usuarioId: Id): Promise<CodigoGerado> {
  const ctx = exigir('conta.codigo_acesso.gerar')
  const codigo = sortear(3)
  const hash = await resumo(codigo)
  let email = ''
  let expiraEm = ''
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    if (u.situacao !== 'convidado') throw new ErroRegra('Só uma conta que ainda não entrou recebe código de acesso.')
    email = u.email_login
    expiraEm = gravarCodigo(tx, ctx, u, hash)
  })
  return { usuarioId, email, codigo, expiraEm }
}

/** Só conta que ainda espera o primeiro acesso: o resto se desativa pela ficha. */
function contaPendente(tx: Transacao, usuarioId: Id): Usuario {
  const u = contaDe(tx, usuarioId)
  if (u.situacao !== 'convidado') throw new ErroRegra('Esta conta não está mais aguardando o primeiro acesso.')
  return u
}

/** Desfazer de revogar ou cancelar: só enquanto nada novo aconteceu com a conta. */
function devolverCodigos(tx: Transacao, email: string, codigos: Convite[]) {
  if (codigoVigente(tx.ler('convite'), email)) throw new ErroRegra('Já existe um código novo valendo para esta conta.')
  for (const c of codigos) tx.gravar('convite', { ...c, atualizado_em: agora() })
}

/** Cancela a conta que ainda não entrou: o código deixa de valer e a conta fica desativada. Devolve o desfazer. */
export function cancelarContaPendente(usuarioId: Id): () => void {
  const ctx = exigir('conta.codigo_acesso.revogar')
  let antes: { usuario: Usuario; codigos: Convite[] } | null = null
  banco.transacao((tx) => {
    const u = contaPendente(tx, usuarioId)
    antes = { usuario: u, codigos: recusarCodigos(tx, u.email_login) }
    gravarConta(tx, u, { situacao: 'desativado', ultimo_acesso: 'conta cancelada antes do primeiro acesso' }, { sem_primeiro_acesso: true })
    evento(tx, ctx, 'conta.codigo_acesso.revogar', u.id, `${nomeDoAtor(ctx.ator)} cancelou a conta de ${u.email_login}; o código deixou de valer`)
  })
  return () => {
    const a = antes as { usuario: Usuario; codigos: Convite[] } | null
    if (!a) return
    banco.transacao((tx) => {
      if (contaDe(tx, a.usuario.id).situacao !== 'desativado') throw new ErroRegra('A conta já mudou: nada para desfazer.')
      devolverCodigos(tx, a.usuario.email_login, a.codigos)
      tx.gravar('usuario', { ...a.usuario, atualizado_em: agora() })
      evento(tx, ctx, 'conta.usuario.salvar', a.usuario.id, `${nomeDoAtor(ctx.ator)} desfez o cancelamento da conta de ${a.usuario.email_login}`)
    })
  }
}

/** Revoga o código sem mexer na conta: ela segue aguardando, sem código válido. Devolve o desfazer. */
export function revogarCodigoAcesso(usuarioId: Id): () => void {
  const ctx = exigir('conta.codigo_acesso.revogar')
  let email = ''
  let codigos: Convite[] = []
  banco.transacao((tx) => {
    const u = contaPendente(tx, usuarioId)
    email = u.email_login
    codigos = recusarCodigos(tx, email)
    if (!codigos.length) throw new ErroRegra('Não há código valendo para revogar.')
    evento(tx, ctx, 'conta.codigo_acesso.revogar', u.id, `${nomeDoAtor(ctx.ator)} revogou o código de acesso de ${email}`)
  })
  return () =>
    banco.transacao((tx) => {
      const u = contaPendente(tx, usuarioId)
      devolverCodigos(tx, email, codigos)
      evento(tx, ctx, 'conta.usuario.salvar', u.id, `${nomeDoAtor(ctx.ator)} desfez a revogação do código de ${email}`)
    })
}

/** Reativa a conta desativada. Quem nunca entrou volta a aguardar o primeiro acesso, sem código válido. */
export function reativarConta(usuarioId: Id): 'ativo' | 'convidado' {
  const ctx = exigir('conta.usuario.salvar')
  let situacao: 'ativo' | 'convidado' = 'ativo'
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    if (u.situacao !== 'desativado') throw new ErroRegra('Só uma conta desativada é reativada.')
    situacao = extrasDaConta(u).sem_primeiro_acesso ? 'convidado' : 'ativo'
    gravarConta(tx, u, { situacao, ultimo_acesso: situacao === 'convidado' ? 'aguardando o primeiro acesso' : 'reativada agora' })
    // Desativada por fora do "Cancelar", a conta pode ter código aberto: ele não volta a valer.
    if (situacao === 'convidado') recusarCodigos(tx, u.email_login)
    evento(tx, ctx, 'conta.usuario.salvar', u.id, `${nomeDoAtor(ctx.ator)} reativou a conta de ${u.email_login}${situacao === 'convidado' ? ', que volta a aguardar o primeiro acesso' : ''}`)
  })
  return situacao
}

/* ---------- Desativação e repasse ---------- */

/** O que está no nome da pessoa agora: tarefas abertas, conversas não resolvidas e setores em que é a responsável padrão. */
export function pendenciasDe(usuarioId: Id) {
  return {
    tarefas: banco.ler('tarefa').filter((t) => !t.arquivado_em && t.responsavel_tipo === 'usuario' && t.responsavel_id === usuarioId && t.status !== 'concluida' && t.status !== 'cancelada'),
    conversas: banco.ler('conversa').filter((c) => c.responsavel_id === usuarioId && c.status !== 'resolvida'),
    setores: banco.ler('setor').filter((x) => x.responsavel_padrao_id === usuarioId),
  }
}

/** Atende o setor: o Administrador atende todos; os demais, os dos seus vínculos vigentes. */
const atendeSetor = (u: Usuario, setor: Id, vinculos: VinculoSetor[]) => u.papel === 'administrador' || vinculos.some((v) => v.usuario_id === u.id && v.setor_id === setor && !v.vigente_ate)

/** Quem pode receber o repasse: conta ativa que atende ao menos um setor do que está no nome da pessoa. */
export function destinosDeRepasse(usuarioId: Id): Usuario[] {
  const p = pendenciasDe(usuarioId)
  const setores = [...p.tarefas.map((t) => t.setor_id), ...p.conversas.map((c) => c.setor_id), ...p.setores.map((x) => x.id)]
  const vinculos = banco.ler('vinculo_setor')
  return banco.ler('usuario').filter((u) => u.id !== usuarioId && u.situacao === 'ativo' && (!setores.length || setores.some((s) => atendeSetor(u, s, vinculos))))
}

/** O que cada destino recebe e o que fica sem responsável, por não ser de um setor dele. */
export function planoDeRepasse(usuarioId: Id, para: Usuario | undefined) {
  const p = pendenciasDe(usuarioId)
  const vinculos = banco.ler('vinculo_setor')
  const vai = (setor: Id) => !!para && atendeSetor(para, setor, vinculos)
  const dividir = <T,>(linhas: T[], setorDe: (l: T) => Id) => ({ passam: linhas.filter((l) => vai(setorDe(l))), ficam: linhas.filter((l) => !vai(setorDe(l))) })
  return { tarefas: dividir(p.tarefas, (t) => t.setor_id), conversas: dividir(p.conversas, (c) => c.setor_id), setores: dividir(p.setores, (x) => x.id) }
}

export interface Contagem {
  tarefas: number
  conversas: number
  setores: number
}

/**
 * Desativa a conta e repassa o que estava no nome dela, numa gravação só. O que
 * é de um setor que a outra pessoa não atende fica sem responsável (a conversa
 * volta como "nova").
 */
export function desativarConta(usuarioId: Id, paraId: Id | null): { passaram: Contagem; soltas: Contagem } {
  const ctx = exigir('conta.usuario.salvar')
  const feito = { passaram: { tarefas: 0, conversas: 0, setores: 0 }, soltas: { tarefas: 0, conversas: 0, setores: 0 } }
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    const quando = agora()
    const para = paraId ? contaDe(tx, paraId) : undefined
    if (para && (para.id === u.id || para.situacao !== 'ativo')) throw new ErroRegra('Repasse para uma pessoa ativa.')
    const conta = regraDaConta(u, { ...u, situacao: 'desativado', ultimo_acesso: 'desativada agora' }, tx.ler('usuario'))
    const plano = planoDeRepasse(u.id, para)
    const { tarefas, conversas, setores } = plano
    if (!para && [tarefas, conversas, setores].some((x) => x.ficam.length)) throw new ErroRegra('Escolha para quem repassar o que está no nome dela.')
    gravarConta(tx, conta, {})
    evento(tx, ctx, 'conta.usuario.salvar', u.id, `${nomeDoAtor(ctx.ator)} desativou a conta de ${u.nome}`)
    if (!para) return
    for (const t of [...tarefas.passam, ...tarefas.ficam]) {
      const passa = tarefas.passam.includes(t)
      tx.gravar('tarefa', { ...t, responsavel_id: passa ? para.id : null, responsavel_tipo: passa ? t.responsavel_tipo : null, extras: { ...t.extras, responsavel_nome: passa ? para.nome : undefined, responsavel_tipo_tela: passa ? 'pessoa' : undefined, responsavel_setor: undefined }, atualizado_em: quando })
      registrarEvento(tx, ctx, { nome: 'tarefa.reatribuir', ferramenta: 'tarefa.reatribuir', texto: passa ? `${nomeDoAtor(ctx.ator)} passou “${t.titulo}” de ${u.nome} para ${para.nome}` : `“${t.titulo}”, que era de ${u.nome}, ficou sem responsável: ${para.nome} não atende o setor`, setor_id: t.setor_id, cliente_id: t.cliente_id ?? null, resultado_ref: t.id })
    }
    for (const c of [...conversas.passam, ...conversas.ficam]) {
      const passa = conversas.passam.includes(c)
      const tela = c.extras?.tela as Record<string, unknown> | undefined
      tx.gravar('conversa', { ...c, responsavel_id: passa ? para.id : null, status: passa ? c.status : 'nova', ...(tela ? { extras: { ...c.extras, tela: { ...tela, responsavel: passa ? para.nome : undefined } } } : {}), atualizado_em: quando })
      registrarEvento(tx, ctx, { nome: 'conversa.atualizar', ferramenta: 'conversa.atualizar', texto: passa ? `${nomeDoAtor(ctx.ator)} passou uma conversa de ${u.nome} para ${para.nome}` : `A conversa que era de ${u.nome} voltou como nova: ${para.nome} não atende o setor`, setor_id: c.setor_id, cliente_id: c.cliente_id ?? null, resultado_ref: c.id })
    }
    for (const x of [...setores.passam, ...setores.ficam]) {
      const passa = setores.passam.includes(x)
      tx.gravar('setor', { ...x, responsavel_padrao_id: passa ? para.id : null, atualizado_em: quando })
      registrarEvento(tx, ctx, { nome: 'setor.configurar', ferramenta: 'setor.configurar', texto: passa ? `${nomeDoAtor(ctx.ator)} pôs ${para.nome} como responsável padrão de ${x.nome_exibido}` : `${x.nome_exibido} ficou sem responsável padrão: ${para.nome} não atende o setor`, resultado_ref: x.id })
    }
    feito.passaram = { tarefas: tarefas.passam.length, conversas: conversas.passam.length, setores: setores.passam.length }
    feito.soltas = { tarefas: tarefas.ficam.length, conversas: conversas.ficam.length, setores: setores.ficam.length }
  })
  return feito
}

/* ---------- Primeiro acesso ---------- */

const SEM_SEGUNDO_FATOR = 'Para este papel a verificação em duas etapas é obrigatória: configure antes de entrar.'

/** O fim do primeiro acesso, por código ou por convite: a única porta de "convidado" para "ativa". */
function ativarConta(tx: Transacao, u: Usuario, nome: string, hashes: string[] | null, mais: Partial<ExtrasConta> = {}) {
  const quando = agoraDemo()
  gravarConta(tx, u, { nome, situacao: 'ativo', segundo_fator: !!hashes, ultimo_acesso: 'agora (primeiro acesso)' }, { sem_nome: false, sem_primeiro_acesso: false, termo_aceito_em: quando, ...mais, ...(hashes ? { verificacao: { codigos: hashes, ligada_em: quando } } : {}) })
  const pessoa = tx.obter('pessoa', u.pessoa_id)
  if (pessoa) tx.gravar('pessoa', { ...pessoa, nome, atualizado_em: agora() })
}

/** Os códigos de recusa da API (o bloqueio usa o de limite de taxa). */
export type MotivoRecusa = 'CODIGO_INVALIDO' | 'CODIGO_VENCIDO' | 'CODIGO_JA_USADO' | 'LIMITE_TAXA'
export type Conferencia = { ok: true; usuarioId: Id; conviteId: Id } | { ok: false; motivo: MotivoRecusa; restantes?: number; liberaEm?: string }

/**
 * Tentativas com e-mail sem código: contam igual e duram o mesmo que as de uma
 * conta (no banco), para a tela não revelar quem tem conta.
 */
const chaveTentativas = (email: string) => `equipe:tentativas:${resumoSimples(email)}`
type Tentativas = { n: number; ate?: string | null }
const tentativasSemConta = (email: string) => banco.obter('registro_tela', chaveTentativas(email))?.valor as Tentativas | undefined
function guardarTentativas(tx: Transacao, email: string, valor: Tentativas | null) {
  const id = chaveTentativas(email)
  const atual = tx.obter('registro_tela', id)
  if (!valor) return atual ? tx.remover('registro_tela', id) : undefined
  tx.gravar('registro_tela', { ...(atual ?? { id, escritorio_id: banco.escritorioId ?? '', criado_em: agora() }), valor, atualizado_em: agora() })
}

/**
 * Confere e-mail e código. "Vencido" e "já usado" só aparecem para quem tem o
 * código certo; para o resto (inclusive o código trocado por um mais novo), a
 * resposta é a mesma, exista a conta ou não.
 */
export async function conferirCodigo(emailDigitado: string, codigo: string): Promise<Conferencia> {
  const email = emailDigitado.trim().toLowerCase()
  const hashes = [await resumo(codigo), resumoSimples(normalizarCodigo(codigo))]
  const linhas = banco
    .ler('convite')
    .filter((c) => ehConviteDeCodigo(c) && c.destino === email)
    .sort((a, b) => extrasDoCodigo(b).gerado_em.localeCompare(extrasDoCodigo(a).gerado_em))
  const vigente = codigoVigente(banco.ler('convite'), email)
  const semConta = vigente ? undefined : tentativasSemConta(email)
  const bloqueio = vigente ? extrasDoCodigo(vigente).bloqueado_ate : semConta?.ate
  if (bloqueio && new Date(bloqueio).getTime() > Date.now()) return { ok: false, motivo: 'LIMITE_TAXA', liberaEm: new Date(bloqueio).toISOString() }

  // Código revogado ou trocado conta como código errado.
  const achado = linhas.find((c) => hashes.includes(extrasDoCodigo(c).codigo_hash) && (!c.recusado_em || c.aceito_em))
  if (achado) {
    const usuario = banco.ler('usuario').find((u) => u.email_login.toLowerCase() === email)
    if (achado.aceito_em || usuario?.situacao === 'ativo') return { ok: false, motivo: 'CODIGO_JA_USADO' }
    if (usuario?.situacao === 'convidado') {
      if (new Date(achado.expira_em).getTime() <= agoraDaDemonstracao()) return { ok: false, motivo: 'CODIGO_VENCIDO' }
      return { ok: true, usuarioId: usuario.id, conviteId: achado.id }
    }
  }

  const anteriores = vigente ? extrasDoCodigo(vigente).tentativas : (semConta?.n ?? 0)
  const n = (bloqueio ? 0 : anteriores) + 1
  const ate = n >= MAX_TENTATIVAS ? new Date(Date.now() + BLOQUEIO_MINUTOS * 60_000) : null
  if (vigente) banco.transacao((tx) => tx.gravar('convite', { ...vigente, extras: { ...vigente.extras, tentativas: ate ? 0 : n, bloqueado_ate: ate?.toISOString() ?? null }, atualizado_em: agora() }))
  else banco.transacao((tx) => guardarTentativas(tx, email, { n: ate ? 0 : n, ate: ate?.toISOString() ?? null }))
  if (ate) return { ok: false, motivo: 'LIMITE_TAXA', liberaEm: ate.toISOString() }
  return { ok: false, motivo: 'CODIGO_INVALIDO', restantes: MAX_TENTATIVAS - n }
}

export interface PrimeiroAcesso {
  usuarioId: Id
  conviteId: Id
  nome: string
  telefone?: string
  /** Preenchido quando a pessoa configurou a verificação em duas etapas. */
  codigosRecuperacao?: string[] | null
}

/** Fecha o primeiro acesso por código: a conta fica ativa e o código, usado. A senha é simulada e não é guardada. */
export async function concluirPrimeiroAcesso(d: PrimeiroAcesso): Promise<void> {
  const nome = d.nome.trim()
  if (!nome) throw new ErroRegra('Diga o seu nome.')
  const hashes = d.codigosRecuperacao ? await resumirRecuperacao(d.codigosRecuperacao) : null
  const ctx = contextoSistema
  banco.transacao((tx) => {
    const u = contaDe(tx, d.usuarioId)
    const c = tx.obter('convite', d.conviteId)
    if (!c || !ehConviteDeCodigo(c) || c.destino !== u.email_login || c.aceito_em || c.recusado_em || u.situacao !== 'convidado') throw new ErroRegra('Este código não vale mais. Peça um novo ao Administrador do escritório.')
    if (!hashes && exigeSegundoFator(u.papel, politicaDe(tx))) throw new ErroRegra(SEM_SEGUNDO_FATOR)
    if (new Date(c.expira_em).getTime() <= agoraDaDemonstracao()) throw new ErroRegra('O código venceu enquanto você preenchia. Peça um novo ao Administrador do escritório.')
    const quando = agoraDemo()
    tx.gravar('convite', { ...c, aceito_em: quando, atualizado_em: agora() })
    ativarConta(tx, u, nome, hashes, d.telefone?.trim() ? { telefone: d.telefone.trim() } : {})
    evento(tx, ctx, 'conta.codigo_acesso.usar', u.id, `${nome} fez o primeiro acesso com o código`)
    if (hashes) evento(tx, ctx, 'conta.segundo_fator.ligar', u.id, `${nome} ligou a verificação em duas etapas`)
  })
}

/** Aceite do convite por e-mail (01, 2.4): só com convite vigente; fecha o convite e ativa a conta. */
export async function aceitarConvite(usuarioId: Id, d: { nome: string; codigosRecuperacao: string[] | null }): Promise<void> {
  const nome = d.nome.trim()
  if (!nome) throw new ErroRegra('Diga o seu nome.')
  const hashes = d.codigosRecuperacao ? await resumirRecuperacao(d.codigosRecuperacao) : null
  const ctx = contextoSistema
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    const convite = conviteDeEmailPendente(tx.ler('convite'), u.email_login)
    if (u.situacao !== 'convidado' || !convite) throw new ErroRegra('Este convite não vale mais. Se a sua conta foi criada com código, use “Primeiro acesso com código”.')
    if (new Date(convite.expira_em).getTime() <= agoraDaDemonstracao()) throw new ErroRegra('Este convite venceu. Peça ao Administrador do escritório para reenviar.')
    if (!hashes && exigeSegundoFator(u.papel, politicaDe(tx))) throw new ErroRegra(SEM_SEGUNDO_FATOR)
    tx.gravar('convite', { ...convite, aceito_em: agoraDemo(), atualizado_em: agora() })
    ativarConta(tx, u, nome, hashes)
    evento(tx, ctx, 'conta.convite.aceitar', u.id, `${nome} aceitou o convite`)
    if (hashes) evento(tx, ctx, 'conta.segundo_fator.ligar', u.id, `${nome} ligou a verificação em duas etapas`)
  })
}

/* ---------- Verificação em duas etapas ---------- */

/** Códigos de recuperação novos, em texto, para mostrar uma vez. */
export const sortearCodigosRecuperacao = () => Array.from({ length: TOTAL_CODIGOS_RECUPERACAO }, () => sortear(2))

/** Liga ou troca o aplicativo autenticador, gravando os códigos de recuperação que a pessoa acabou de ver. */
export async function salvarVerificacao(usuarioId: Id, codigos: string[], opcoes: { naEntrada?: boolean } = {}): Promise<void> {
  const hashes = await resumirRecuperacao(codigos)
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    const nome = u.segundo_fator ? 'conta.segundo_fator.trocar' : 'conta.segundo_fator.ligar'
    // Na entrada ainda não há sessão: a senha certa é a prova de quem é. Por isso a porta só serve
    // para ligar, numa conta ativa que ainda não tem a verificação; trocar é em Minha conta.
    if (opcoes.naEntrada) {
      naPortaDeEntrada(nome, usuarioId)
      if (u.situacao !== 'ativo' || u.segundo_fator) throw new ErroRegra('A verificação em duas etapas desta conta se troca em Minha conta.')
    }
    const ctx = opcoes.naEntrada ? contextoSistema : exigirDono(nome, usuarioId)
    gravarConta(tx, u, { segundo_fator: true }, { verificacao: { codigos: hashes, ligada_em: agoraDemo() } })
    evento(tx, ctx, nome, u.id, u.segundo_fator ? `${u.nome} trocou o aplicativo da verificação em duas etapas` : `${u.nome} ligou a verificação em duas etapas`)
  })
}

export function desligarVerificacao(usuarioId: Id): void {
  const ctx = exigirDono('conta.segundo_fator.desligar', usuarioId)
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    if (exigeSegundoFator(u.papel, politicaDe(tx))) throw new ErroRegra('A verificação em duas etapas é obrigatória para o seu papel.')
    gravarConta(tx, u, { segundo_fator: false }, { verificacao: null })
    evento(tx, ctx, 'conta.segundo_fator.desligar', u.id, `${u.nome} desligou a verificação em duas etapas`)
  })
}

/** Gera códigos de recuperação novos; os anteriores deixam de valer. */
export async function gerarCodigosRecuperacao(usuarioId: Id): Promise<string[]> {
  const ctx = exigirDono('conta.segundo_fator.gerar_codigos', usuarioId)
  const codigos = sortearCodigosRecuperacao()
  const hashes = await Promise.all(codigos.map(resumo))
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    if (!u.segundo_fator) throw new ErroRegra('Ligue a verificação em duas etapas antes.')
    gravarConta(tx, u, {}, { verificacao: { codigos: hashes, ligada_em: extrasDaConta(u).verificacao?.ligada_em ?? agoraDemo() } })
    evento(tx, ctx, 'conta.segundo_fator.gerar_codigos', u.id, `${u.nome} gerou novos códigos de recuperação`)
  })
  return codigos
}

/** Usa um código de recuperação na entrada: vale uma vez. */
export async function usarCodigoRecuperacao(usuarioId: Id, codigo: string): Promise<boolean> {
  const hash = await resumo(codigo)
  let ok = false
  banco.transacao((tx) => {
    const u = tx.obter('usuario', usuarioId)
    if (!u) return
    naPortaDeEntrada('conta.segundo_fator.usar_codigo', usuarioId)
    const v = extrasDaConta(u).verificacao
    if (esperaDaSegundaEtapa(u) || !v?.codigos.includes(hash)) return
    ok = true
    gravarConta(tx, u, {}, { verificacao: { ...v, codigos: v.codigos.filter((c) => c !== hash) } })
    evento(tx, contextoSistema, 'conta.segundo_fator.usar_codigo', u.id, `${u.nome} entrou com um código de recuperação (restam ${v.codigos.length - 1})`)
  })
  return ok
}

/** O Administrador redefine a verificação de outra pessoa; nunca vê o segredo nem os códigos. */
export function redefinirVerificacao(usuarioId: Id): () => void {
  const ctx = exigir('conta.segundo_fator.redefinir')
  if (ctx.ator.tipo === 'pessoa' && ctx.ator.perfil.usuario_id === usuarioId) throw new ErroRegra('A sua própria verificação se troca em Minha conta.')
  let antes: Usuario | undefined
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    antes = u
    gravarConta(tx, u, { segundo_fator: false }, { verificacao: null, segunda_etapa: null })
    evento(tx, ctx, 'conta.segundo_fator.redefinir', u.id, `${nomeDoAtor(ctx.ator)} redefiniu a verificação em duas etapas de ${u.nome}`)
  })
  return () => {
    const a = antes
    if (!a) return
    banco.transacao((tx) => {
      // Só o que a redefinição tirou: o resto da conta pode ter mudado de lá para cá.
      const u = contaDe(tx, a.id)
      if (u.segundo_fator) throw new ErroRegra('A pessoa já configurou uma verificação nova.')
      gravarConta(tx, u, { segundo_fator: a.segundo_fator }, { verificacao: extrasDaConta(a).verificacao ?? null })
      evento(tx, ctx, 'conta.usuario.salvar', u.id, `${nomeDoAtor(ctx.ator)} desfez a redefinição da verificação de ${u.nome}`)
    })
  }
}

/* ---------- Tentativas da segunda etapa ---------- */

/** Até quando a segunda etapa espera (relógio de verdade); vazio se não está esperando. */
export function esperaDaSegundaEtapa(u: Usuario | undefined, quando = Date.now()): string | undefined {
  const ate = extrasDaConta(u).segunda_etapa?.bloqueada_ate
  return ate && Date.parse(ate) > quando ? ate : undefined
}

export function errouSegundaEtapa(usuarioId: Id): { liberaEm: string } | { restantes: number } {
  let resultado: { liberaEm: string } | { restantes: number } = { restantes: MAX_TENTATIVAS }
  banco.transacao((tx) => {
    // Sem a conta no banco (ficha do UI Lab) não há o que gravar.
    const u = tx.obter('usuario', usuarioId)
    if (!u) return
    naPortaDeEntrada('conta.segundo_fator.conferir', usuarioId)
    const espera = esperaDaSegundaEtapa(u)
    if (espera) return void (resultado = { liberaEm: espera })
    const antes = extrasDaConta(u).segunda_etapa
    const n = (antes?.bloqueada_ate ? 0 : (antes?.tentativas ?? 0)) + 1
    const ate = n >= MAX_TENTATIVAS ? new Date(Date.now() + BLOQUEIO_MINUTOS * 60_000).toISOString() : null
    gravarConta(tx, u, {}, { segunda_etapa: { tentativas: ate ? 0 : n, bloqueada_ate: ate } })
    resultado = ate ? { liberaEm: ate } : { restantes: MAX_TENTATIVAS - n }
  })
  return resultado
}

/** Zera a contagem depois do acerto. Durante a espera não há acerto que a encurte. */
export function acertouSegundaEtapa(usuarioId: Id): void {
  banco.transacao((tx) => {
    const u = tx.obter('usuario', usuarioId)
    if (!u) return
    naPortaDeEntrada('conta.segundo_fator.conferir', usuarioId)
    if (extrasDaConta(u).segunda_etapa && !esperaDaSegundaEtapa(u)) gravarConta(tx, u, {}, { segunda_etapa: null })
  })
}

/** Sem outro Administrador ativo, ninguém no escritório redefine a verificação desta conta. */
export function ehUnicoAdministrador(u: Usuario | undefined, contas: Usuario[]): boolean {
  return !!u && u.papel === 'administrador' && u.situacao === 'ativo' && !contas.some((x) => x.id !== u.id && x.papel === 'administrador' && x.situacao === 'ativo')
}

/* ---------- Perfil de trabalho (o que o diretório mostra) ---------- */

/** Telefone de trabalho e foto: da própria pessoa, ou do Administrador. */
export function atualizarPerfil(usuarioId: Id, perfil: { telefone?: string; foto?: string }): void {
  const ctx = exigir('conta.perfil.atualizar')
  if (ctx.ator.tipo === 'pessoa' && ctx.ator.perfil.usuario_id !== usuarioId && ctx.ator.perfil.papel !== 'administrador') throw new ErroPermissao('conta.perfil.atualizar', 'Só a própria pessoa ou o Administrador muda o perfil.')
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    gravarConta(tx, u, {}, perfil)
    evento(tx, ctx, 'conta.perfil.atualizar', u.id, `${nomeDoAtor(ctx.ator)} atualizou o contato de trabalho de ${u.nome}`)
  })
}
