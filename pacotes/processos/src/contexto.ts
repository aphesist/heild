import type { Tx } from './banco.ts'
import type { Ator, Decisao, Modulo, Perfil } from './dominio.ts'

/** Origem da chamada, como no evento (5.1), mais `mcp` para o servidor MCP. */
export type Origem = 'tela' | 'chat' | 'job' | 'evento' | 'mcp'

/** Quem age, em qual escritório e por qual porta. É o `ctx` de toda ferramenta e de toda execução. */
export interface ContextoExec {
  escritorio_id: string
  ator: Ator
  origem: Origem
}

export const prioridadePorOrigem: Record<Origem, number> = {
  // AGENTICO 4.6: pedido de pessoa no chat, depois evento, depois job em segundo plano.
  chat: 30,
  tela: 30,
  mcp: 30,
  evento: 20,
  job: 10,
}

export const idDoAtor = (a: Ator) => (a.tipo === 'pessoa' ? a.perfil.usuario_id : a.tipo === 'integrante' ? a.id : null)
export const nomeDoAtor = (a: Ator) =>
  a.tipo === 'pessoa' ? a.perfil.nome : a.tipo === 'integrante' ? (a.nome ?? a.id) : a.tipo === 'pessoa_cliente' ? a.nome : (a.nome ?? 'Sistema')
export const tipoDoAtor = (a: Ator): 'pessoa' | 'integrante' | 'sistema' => (a.tipo === 'pessoa' ? 'pessoa' : a.tipo === 'integrante' ? 'integrante' : 'sistema')

/** O que dá acesso a uma pessoa, com as datas: o que vale hoje e o que começa ou acaba depois. */
interface Acesso {
  hoje: string
  base: Omit<Perfil, 'vinculos' | 'excecoes' | 'modulos'>
  vinculos: Vigencia<Perfil['vinculos'][number]>[]
  excecoes: Vigencia<Perfil['excecoes'][number]>[]
  modulos: Vigencia<Modulo[]>[]
}
/** `ate` é o último dia que vale; `depois`, o primeiro que não vale mais. Datas em `AAAA-MM-DD`, no fuso do banco. */
interface Vigencia<T> {
  de: string
  ate: string | null
  depois: string | null
  o: T
}

async function lerAcesso(tx: Tx, usuario_id: string): Promise<Acesso | null> {
  const [u] = await tx`select id, nome, papel, situacao, current_date::text as hoje from usuario where id = ${usuario_id} and arquivado_em is null`
  if (!u || u.situacao !== 'ativo') return null
  const datas = tx`vigente_de::text as de, vigente_ate::text as ate, (vigente_ate + 1)::text as depois`
  const [esc] = await tx`select carteira_ligada from escritorio where id = escritorio_atual()`
  const vinculos = await tx`
    select s.codigo as setor, v.modo, ${datas} from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id
    where v.usuario_id = ${usuario_id} and v.arquivado_em is null and (v.vigente_ate is null or v.vigente_ate >= current_date)`
  const excecoes = await tx`
    select tela_ou_ferramenta as tela, efeito, nivel_max, motivo, ${datas} from excecao_tela
    where usuario_id = ${usuario_id} and arquivado_em is null and (vigente_ate is null or vigente_ate >= current_date)
    -- Duas para a mesma tela: vale a que restringe mais.
    order by efeito = 'liberar', array_position(array['ler', 'rascunhar', 'executar'], coalesce(nivel_max, 'executar')), id`
  const carteira = await tx`select cliente_id from carteira_cliente where usuario_id = ${usuario_id} and arquivado_em is null`
  const assin = await tx`select modulos, ${datas} from assinatura where dono_tipo = 'escritorio' and arquivado_em is null and (vigente_ate is null or vigente_ate >= current_date)`
  const v = <T>(l: Record<string, unknown>, o: T): Vigencia<T> => ({ de: l.de as string, ate: l.ate as string | null, depois: l.depois as string | null, o })
  return {
    hoje: u.hoje,
    base: { usuario_id: u.id, nome: u.nome, papel: u.papel, carteira: carteira.map((c) => c.cliente_id as string), carteira_ligada: Boolean(esc?.carteira_ligada) },
    vinculos: vinculos.map((l) => v(l, { setor: l.setor, modo: l.modo })),
    excecoes: excecoes.map((l) => v(l, { tela: l.tela, efeito: l.efeito, nivel_max: l.nivel_max ?? undefined, motivo: l.motivo ?? undefined })),
    modulos: assin.map((l) => v(l, l.modulos as Modulo[])),
  }
}

/** O perfil como ele é em `dia`, com o que hoje já está gravado. */
function perfilEm(a: Acesso, dia: string): Perfil {
  const nele = <T>(l: Vigencia<T>[]) => l.filter((x) => x.de <= dia && (x.ate === null || x.ate >= dia)).map((x) => x.o)
  return { ...a.base, vinculos: nele(a.vinculos), excecoes: nele(a.excecoes), modulos: [...new Set(nele(a.modulos).flat())] }
}

/**
 * Perfil materializado de uma pessoa (Fundações 3.2), lido do banco sob RLS.
 * Interface mínima da B2: a B1 é dona do perfil com cache e invalidação por `conta.*`;
 * quando entregar, este carregador passa a chamar o dela.
 */
export async function carregarPerfil(tx: Tx, usuario_id: string): Promise<Perfil | null> {
  const a = await lerAcesso(tx, usuario_id)
  return a && perfilEm(a, a.hoje)
}

/** Quem decide espera a perda de acesso que está sendo gravada, e ela espera a decisão (`derrubar_decisoes`, no banco). */
export const travarAcesso = (tx: Tx, escritorio_id: string) => tx`select pg_advisory_xact_lock_shared(hashtextextended(${`heild.acesso:${escritorio_id}`}, 0))`

/**
 * Até quando esta pessoa pode isto, pelo que já está gravado: o começo do primeiro dia em que não pode mais. Cada
 * dia em que algo começa ou acaba passa pela mesma regra de acesso, então vale o caminho que dura mais. Nulo,
 * nada vence. Quem não pode nem hoje não decide.
 */
export async function podeAte(tx: Tx, usuario_id: string, pode: (p: Perfil) => Decisao): Promise<{ hoje: Decisao; ate: Date | null }> {
  const a = await lerAcesso(tx, usuario_id)
  const hoje: Decisao = a ? pode(perfilEm(a, a.hoje)) : { permitido: false, motivo: 'A conta não está ativa.' }
  if (!a || !hoje.permitido) return { hoje, ate: null }
  const dias = new Set([...a.vinculos, ...a.excecoes, ...a.modulos].flatMap((x: Vigencia<unknown>) => [x.de, x.depois ?? '']).filter((d) => d > a.hoje))
  const fim = [...dias].sort().find((d) => !pode(perfilEm(a, d)).permitido)
  if (!fim) return { hoje, ate: null }
  const [r] = await tx`select ${fim}::date::timestamptz as ate`
  return { hoje, ate: new Date(r!.ate as string) }
}

export async function contextoDePessoa(tx: Tx, escritorio_id: string, usuario_id: string, origem: Origem): Promise<ContextoExec> {
  const perfil = await carregarPerfil(tx, usuario_id)
  if (!perfil) throw new ErroPermissao('conta', 'Conta inativa ou inexistente.')
  return { escritorio_id, origem, ator: { tipo: 'pessoa', perfil } }
}

/**
 * Integrante agindo em nome de alguém (R4): o dono é recarregado a cada execução. O integrante
 * compartilhado do setor sem pessoa por trás (evento, job) age sem dono: tudo o que for
 * irreversível vira cartão para uma pessoa.
 */
export async function contextoDeIntegrante(tx: Tx, escritorio_id: string, integrante_id: string, origem: Origem, dono_id?: string | null): Promise<ContextoExec> {
  const [i] = await tx`select id, nome_exibido, setor, situacao from integrante where id = ${integrante_id}`
  if (!i || i.situacao !== 'ativo') throw new ErroPermissao('integrante', 'Integrante pausado ou inexistente.')
  const dono = dono_id ? await carregarPerfil(tx, dono_id) : undefined
  if (dono_id && !dono) throw new ErroPermissao('integrante', 'A pessoa por trás do integrante não está ativa.')
  return { escritorio_id, origem, ator: { tipo: 'integrante', id: i.id, nome: i.nome_exibido ?? i.setor, dono: dono ?? undefined } }
}

export async function integranteDoSetor(tx: Tx, setor: string): Promise<string | null> {
  const [i] = await tx`select id from integrante where setor = ${setor} and tipo = 'padrao_setor' and situacao = 'ativo' order by criado_em limit 1`
  return i?.id ?? null
}

/** Erros tipados e acionáveis (AGENTICO 5): o mesmo código chega à tela, ao integrante e ao MCP. */
export class ErroHeild extends Error {
  readonly codigo: string
  readonly campo: string | null
  readonly acao_sugerida: unknown
  constructor(codigo: string, mensagem: string, campo: string | null = null, acao_sugerida: unknown = null) {
    super(mensagem)
    this.codigo = codigo
    this.campo = campo
    this.acao_sugerida = acao_sugerida
  }
}
export class ErroPermissao extends ErroHeild {
  constructor(ferramenta: string, motivo: string) {
    super('NEGADO', motivo, null, null)
    this.ferramenta = ferramenta
  }
  readonly ferramenta: string
}
/** Falha de regra: não se repete (retentativa não muda o resultado). */
export class ErroRegra extends ErroHeild {}
export class ErroEntrada extends ErroHeild {
  readonly erros: { campo: string; mensagem: string }[]
  constructor(erros: { campo: string; mensagem: string }[]) {
    super('ENTRADA_INVALIDA', erros.map((e) => `${e.campo}: ${e.mensagem}`).join('; '), erros[0]?.campo ?? null)
    this.erros = erros
  }
}
/** Falha passageira (conector fora, outra execução com o efeito em voo): o pg-boss tenta de novo. */
export class ErroPassageiro extends Error {}
