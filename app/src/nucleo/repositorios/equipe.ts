import { agoraDemo } from '@/dados/timesheet-tempo'
import { banco } from '../banco'
import type { Transacao } from '../banco/banco'
import type { Convite, Evento, Id, Papel, Usuario } from '../modelo/entidades'
import { autorizar, ErroPermissao, ErroRegra } from '../permissoes/autorizar'
import { contextoSistema, nomeDoAtor, type Contexto } from '../permissoes/perfil'
import { resumoSimples } from '../semente/equipe-demo'
import { contextoAtual } from './contexto'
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
 * O "agora" das validades: o dia da demonstração, com a hora do relógio. A
 * pausa por tentativas demais é contada no relógio de verdade, porque a pessoa
 * espera por ela.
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

function gravarCodigo(tx: Transacao, ctx: Contexto, usuario: Usuario, codigoHash: string): string {
  const quando = agora()
  const expira = new Date(agoraDaDemonstracao() + VALIDADE_CODIGO_HORAS * 3_600_000).toISOString()
  for (const c of tx.ler('convite')) if (ehConviteDeCodigo(c) && c.destino === usuario.email_login && !c.recusado_em && !c.aceito_em) tx.gravar('convite', { ...c, recusado_em: quando, atualizado_em: quando })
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
    extras: { forma: 'codigo', codigo_hash: codigoHash, gerado_em: quando, tentativas: 0 } satisfies ExtrasCodigo as unknown as Record<string, unknown>,
  })
  tentativasSemConta.delete(usuario.email_login)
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
    if (tx.ler('usuario').some((u) => u.email_login.toLowerCase() === email)) throw new ErroRegra('Já existe uma pessoa com esse e-mail.')
    const quando = agora()
    const base = { escritorio_id: banco.escritorioId ?? '', criado_em: quando, atualizado_em: quando }
    const ordem = tx.ler('usuario').reduce((m, u) => Math.max(m, u.ordem ?? 0), 0) + 1
    const usuario: Usuario = { ...base, id, ordem, pessoa_id: `pe-${id}`, nome: email, papel: dados.papel, email_login: email, situacao: 'convidado', segundo_fator: false, ultimo_acesso: 'aguardando o primeiro acesso', preferencias: {}, extras: { sem_nome: true, forma_criacao: 'codigo' } satisfies ExtrasConta as Record<string, unknown> }
    tx.gravar('pessoa', { ...base, id: `pe-${id}`, nome: email, tipo: 'equipe' })
    tx.gravar('usuario', usuario)
    for (const v of dados.papel === 'administrador' ? [] : dados.vinculos) tx.gravar('vinculo_setor', { ...base, id: `vs-${id}-${v.setor}`, usuario_id: id, setor_id: v.setor, modo: v.modo, vigente_de: quando.slice(0, 10) })
    ;(dados.excecoes ?? []).forEach((x, i) => tx.gravar('excecao_tela', { ...base, id: `x-${id}-${i}`, usuario_id: id, tela_ou_ferramenta: x.tela, efeito: x.efeito, nivel_max: x.nivel, motivo: x.motivo, vigente_de: quando.slice(0, 10), vigente_ate: null }))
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

/** Cancela a conta que ainda não entrou: o código deixa de valer e a conta fica desativada. Devolve o desfazer. */
export function cancelarContaPendente(usuarioId: Id): () => void {
  const ctx = exigir('conta.codigo_acesso.revogar')
  let antes: { usuario: Usuario; codigos: Convite[] } | null = null
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    const codigos = tx.ler('convite').filter((c) => ehConviteDeCodigo(c) && c.destino === u.email_login && !c.recusado_em && !c.aceito_em)
    antes = { usuario: u, codigos }
    const quando = agora()
    for (const c of codigos) tx.gravar('convite', { ...c, recusado_em: quando, atualizado_em: quando })
    gravarConta(tx, u, { situacao: 'desativado', ultimo_acesso: 'conta cancelada antes do primeiro acesso' })
    evento(tx, ctx, 'conta.codigo_acesso.revogar', u.id, `${nomeDoAtor(ctx.ator)} cancelou a conta de ${u.email_login}; o código deixou de valer`)
  })
  return () => {
    const a = antes as { usuario: Usuario; codigos: Convite[] } | null
    if (!a) return
    banco.transacao((tx) => {
      tx.gravar('usuario', { ...a.usuario, atualizado_em: agora() })
      for (const c of a.codigos) tx.gravar('convite', { ...c, atualizado_em: agora() })
      evento(tx, ctx, 'conta.usuario.salvar', a.usuario.id, `${nomeDoAtor(ctx.ator)} desfez o cancelamento da conta de ${a.usuario.email_login}`)
    })
  }
}

/* ---------- Primeiro acesso ---------- */

/** Os códigos de recusa da API (o bloqueio usa o de limite de taxa). */
export type MotivoRecusa = 'CODIGO_INVALIDO' | 'CODIGO_VENCIDO' | 'CODIGO_JA_USADO' | 'LIMITE_TAXA'
export type Conferencia = { ok: true; usuarioId: Id; conviteId: Id } | { ok: false; motivo: MotivoRecusa; restantes?: number; liberaEm?: string }

/** Tentativas com e-mail sem código: contam igual, para a tela não revelar quem tem conta. */
const tentativasSemConta = new Map<string, { n: number; ate?: number }>()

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
  const bloqueio = vigente ? extrasDoCodigo(vigente).bloqueado_ate : tentativasSemConta.get(email)?.ate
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

  const anteriores = vigente ? extrasDoCodigo(vigente).tentativas : (tentativasSemConta.get(email)?.n ?? 0)
  const n = (bloqueio ? 0 : anteriores) + 1
  const ate = n >= MAX_TENTATIVAS ? new Date(Date.now() + BLOQUEIO_MINUTOS * 60_000) : null
  if (vigente) banco.transacao((tx) => tx.gravar('convite', { ...vigente, extras: { ...vigente.extras, tentativas: ate ? 0 : n, bloqueado_ate: ate?.toISOString() ?? null }, atualizado_em: agora() }))
  else tentativasSemConta.set(email, { n: ate ? 0 : n, ate: ate?.getTime() })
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
  const hashes = d.codigosRecuperacao ? await Promise.all(d.codigosRecuperacao.map(resumo)) : null
  const ctx = contextoSistema
  banco.transacao((tx) => {
    const u = contaDe(tx, d.usuarioId)
    const c = tx.obter('convite', d.conviteId)
    if (!c || c.aceito_em || c.recusado_em || u.situacao !== 'convidado') throw new ErroRegra('Este código não vale mais. Peça um novo ao Administrador do escritório.')
    if (new Date(c.expira_em).getTime() <= agoraDaDemonstracao()) throw new ErroRegra('O código venceu enquanto você preenchia. Peça um novo ao Administrador do escritório.')
    const quando = agora()
    tx.gravar('convite', { ...c, aceito_em: quando, atualizado_em: quando })
    gravarConta(tx, u, { nome, situacao: 'ativo', segundo_fator: !!hashes, ultimo_acesso: 'agora (primeiro acesso)' }, { sem_nome: false, termo_aceito_em: quando, ...(d.telefone?.trim() ? { telefone: d.telefone.trim() } : {}), ...(hashes ? { verificacao: { codigos: hashes, ligada_em: quando } } : {}) })
    const pessoa = tx.obter('pessoa', u.pessoa_id)
    if (pessoa) tx.gravar('pessoa', { ...pessoa, nome, atualizado_em: quando })
    evento(tx, ctx, 'conta.codigo_acesso.usar', u.id, `${nome} fez o primeiro acesso com o código`)
    if (hashes) evento(tx, ctx, 'conta.segundo_fator.ligar', u.id, `${nome} ligou a verificação em duas etapas`)
  })
}

/** Aceite do convite por e-mail (01, 2.4): fecha o convite e guarda a verificação configurada ali. */
export async function aceitarConvite(usuarioId: Id, codigosRecuperacao: string[] | null): Promise<void> {
  const hashes = codigosRecuperacao ? await Promise.all(codigosRecuperacao.map(resumo)) : null
  const ctx = contextoSistema
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    const quando = agora()
    for (const c of tx.ler('convite')) if (c.tipo === 'usuario_escritorio' && !ehConviteDeCodigo(c) && c.destino === u.email_login && !c.aceito_em && !c.recusado_em) tx.gravar('convite', { ...c, aceito_em: quando, atualizado_em: quando })
    gravarConta(tx, u, {}, { termo_aceito_em: quando, ...(hashes ? { verificacao: { codigos: hashes, ligada_em: quando } } : {}) })
    evento(tx, ctx, 'conta.convite.aceitar', u.id, `${u.nome} aceitou o convite`)
    if (hashes) evento(tx, ctx, 'conta.segundo_fator.ligar', u.id, `${u.nome} ligou a verificação em duas etapas`)
  })
}

/* ---------- Verificação em duas etapas ---------- */

/** Códigos de recuperação novos, em texto, para mostrar uma vez. */
export const sortearCodigosRecuperacao = () => Array.from({ length: TOTAL_CODIGOS_RECUPERACAO }, () => sortear(2))

/** Liga ou troca o aplicativo autenticador, gravando os códigos de recuperação que a pessoa acabou de ver. */
export async function salvarVerificacao(usuarioId: Id, codigos: string[], opcoes: { naEntrada?: boolean } = {}): Promise<void> {
  const hashes = await Promise.all(codigos.map(resumo))
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    // Na entrada ainda não há sessão: a senha certa é a prova de quem é.
    const nome = u.segundo_fator ? 'conta.segundo_fator.trocar' : 'conta.segundo_fator.ligar'
    const ctx = opcoes.naEntrada ? contextoSistema : exigirDono(nome, usuarioId)
    gravarConta(tx, u, { segundo_fator: true }, { verificacao: { codigos: hashes, ligada_em: agora() } })
    evento(tx, ctx, nome, u.id, u.segundo_fator ? `${u.nome} trocou o aplicativo da verificação em duas etapas` : `${u.nome} ligou a verificação em duas etapas`)
  })
}

export function desligarVerificacao(usuarioId: Id, politica?: string): void {
  const ctx = exigirDono('conta.segundo_fator.desligar', usuarioId)
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    if (exigeSegundoFator(u.papel, politica)) throw new ErroRegra('A verificação em duas etapas é obrigatória para o seu papel.')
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
    gravarConta(tx, u, {}, { verificacao: { codigos: hashes, ligada_em: extrasDaConta(u).verificacao?.ligada_em ?? agora() } })
    evento(tx, ctx, 'conta.segundo_fator.gerar_codigos', u.id, `${u.nome} gerou novos códigos de recuperação`)
  })
  return codigos
}

/** Usa um código de recuperação na entrada: vale uma vez. */
export async function usarCodigoRecuperacao(usuarioId: Id, codigo: string): Promise<boolean> {
  const hash = await resumo(codigo)
  let ok = false
  banco.transacao((tx) => {
    const u = contaDe(tx, usuarioId)
    const v = extrasDaConta(u).verificacao
    if (!v?.codigos.includes(hash)) return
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
    gravarConta(tx, u, { segundo_fator: false }, { verificacao: null })
    evento(tx, ctx, 'conta.segundo_fator.redefinir', u.id, `${nomeDoAtor(ctx.ator)} redefiniu a verificação em duas etapas de ${u.nome}`)
  })
  return () => {
    const a = antes
    if (!a) return
    banco.transacao((tx) => {
      tx.gravar('usuario', { ...a, atualizado_em: agora() })
      evento(tx, ctx, 'conta.usuario.salvar', a.id, `${nomeDoAtor(ctx.ator)} desfez a redefinição da verificação de ${a.nome}`)
    })
  }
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
