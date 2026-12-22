import type { Perfil } from '@heild/dominio'
import type { Cliente } from './clientes.ts'
import type { Configuracao } from './config.ts'
import { formato, novoSegredo, pkceConfere, PREFIXO, sha256, type PedidoAssinado } from './cripto.ts'
import { retornoLocal } from './fornecedores.ts'
import type { OrigemExterna, Portas, Tx } from './portas.ts'

/**
 * O ciclo da autorização: código (60 s, uma vez), conexão (90 dias), token de acesso (15 min) e de
 * renovação (rotativo). No banco só há hash. Reuso de código ou de renovação é sinal de vazamento:
 * derruba a conexão inteira (OAuth 2.1, 4.3.1; RFC 9700, 4.14).
 */
export class ErroDeConcessao extends Error {
  readonly codigo: 'invalid_grant' | 'invalid_scope' | 'invalid_target'
  constructor(codigo: ErroDeConcessao['codigo'], mensagem: string) {
    super(mensagem)
    this.codigo = codigo
  }
}

export interface Tokens {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

const em = (segundos: number) => new Date(Date.now() + segundos * 1000).toISOString()
const passou = (d: unknown) => new Date(String(d)) <= new Date()

/** A chave do escritório está ligada, e este fornecedor foi aceito? */
export async function escritorioAceita(tx: Tx, fornecedor: string): Promise<'sim' | 'desligado' | 'fornecedor'> {
  const [e] = await tx`select ligado, fornecedores from mcp_escritorio`
  if (!e?.ligado) return 'desligado'
  return (e.fornecedores as string[]).includes(fornecedor) ? 'sim' : 'fornecedor'
}

export async function criarCodigo(p: Portas, c: Configuracao, o: { pedido: PedidoAssinado; pessoa: NonNullable<PedidoAssinado['pessoa']>; escopos: string[] }): Promise<string> {
  const codigo = novoSegredo(PREFIXO.codigo)
  const u = o.pessoa
  await p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
    await tx`delete from mcp_codigo where escritorio_id = ${u.escritorio_id} and expira_em < now() - interval '1 day'`
    await tx`insert into mcp_codigo (escritorio_id, codigo_hash, usuario_id, client_id, redirecionamento, desafio, recurso, escopos, aal, auth_id, expira_em)
      values (${u.escritorio_id}, ${sha256(codigo)}, ${u.usuario_id}, ${o.pedido.client_id}, ${o.pedido.retorno}, ${o.pedido.desafio}, ${c.recurso}, ${o.escopos}, ${u.aal}, ${u.auth_id}, ${em(c.codigoSegundos)})`
  })
  return codigo
}

/** Resultado de dentro da transação: o erro não desfaz o que ficou marcado (código usado, conexão derrubada). */
type Desfecho = Tokens | { erro: ErroDeConcessao }
const falha = (codigo: ErroDeConcessao['codigo'], m: string) => ({ erro: new ErroDeConcessao(codigo, m) })
const abrir = (d: Desfecho): Tokens => {
  if ('erro' in d) throw d.erro
  return d
}
const INVALIDO = 'O código ou o token não vale (errado, vencido, já usado ou revogado).'

const porHash = async (p: Portas, funcao: 'codigo' | 'token', h: string): Promise<string | null> =>
  p.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    const [r] = funcao === 'codigo' ? await tx`select heild_interno.mcp_escritorio_do_codigo(${h}) as id` : await tx`select heild_interno.mcp_escritorio_do_token(${h}) as id`
    return (r?.id as string | null) ?? null
  }) as Promise<string | null>

export async function trocarCodigo(p: Portas, c: Configuracao, cliente: Cliente, corpo: Record<string, string>): Promise<Tokens> {
  if (corpo.resource !== undefined && corpo.resource !== c.recurso) throw new ErroDeConcessao('invalid_target', 'O token só vale para o MCP da Heild.')
  if (!formato('codigo', corpo.code)) throw new ErroDeConcessao('invalid_grant', INVALIDO)
  const h = sha256(corpo.code)
  const esc = await porHash(p, 'codigo', h)
  if (!esc) throw new ErroDeConcessao('invalid_grant', INVALIDO)
  // O perfil de agora (a conta pode ter sido desligada entre o consentimento e a troca), fora da transação.
  const [previa] = await p.noEscritorio(esc, 'mcp-aberto', (tx) => tx`select usuario_id, aal, auth_id from mcp_codigo where codigo_hash = ${h}`)
  const origem: OrigemExterna = { conexao_id: '', aplicativo: cliente.nome, fornecedor: cliente.fornecedor }
  const sessao = previa ? await p.sessaoDaConexao({ escritorio_id: esc, usuario_id: String(previa.usuario_id), aal: previa.aal as 'aal1', auth_id: previa.auth_id as string | null, origem }) : null

  return abrir(
    await p.noEscritorio(esc, 'mcp-aberto', async (tx): Promise<Desfecho> => {
      const [k] = await tx`select * from mcp_codigo where codigo_hash = ${h} for update`
      if (!k || k.client_id !== cliente.client_id) return falha('invalid_grant', INVALIDO)
      if (k.usado_em) {
        if (k.conexao_id) await derrubar(p, tx, { escritorio_id: esc, conexao_id: String(k.conexao_id), por: null, motivo: 'codigo_reusado', perfil: sessao?.perfil ?? null })
        return falha('invalid_grant', INVALIDO)
      }
      // Usado na primeira tentativa, certa ou errada: não se adivinha o verificador de um código.
      await tx`update mcp_codigo set usado_em = now() where codigo_hash = ${h}`
      if (passou(k.expira_em) || k.redirecionamento !== corpo.redirect_uri || k.recurso !== c.recurso || !pkceConfere(corpo.code_verifier, String(k.desafio))) return falha('invalid_grant', INVALIDO)
      if (!sessao || (await escritorioAceita(tx, cliente.fornecedor)) !== 'sim') return falha('invalid_grant', INVALIDO)
      const destino = new URL(String(k.redirecionamento)).host
      const [conexao] = await tx`insert into mcp_conexao (escritorio_id, usuario_id, client_id, aplicativo, fornecedor, destino, escopos, recurso, aal, auth_id, expira_em)
        values (${esc}, ${k.usuario_id}, ${cliente.client_id}, ${cliente.nome}, ${cliente.fornecedor}, ${retornoLocal(String(k.redirecionamento)) ? 'este computador' : destino}, ${k.escopos}, ${k.recurso}, ${k.aal}, ${k.auth_id}, ${em(c.conexaoDias * 86_400)})
        returning id, expira_em`
      await tx`update mcp_codigo set conexao_id = ${conexao.id} where codigo_hash = ${h}`
      await p.evento(tx, { escritorio_id: esc, perfil: sessao.perfil, sessao: `mcp:${conexao.id}`, origem: 'tela' }, { nome: 'mcp.conexao.autorizar', texto: `${sessao.perfil.nome} ligou o assistente ${cliente.nome} (${(k.escopos as string[]).join(', ')})`, ref: String(conexao.id) })
      return emitir(tx, c, { escritorio_id: esc, conexao_id: String(conexao.id), escopos: k.escopos as string[], ate: String(conexao.expira_em) })
    }),
  )
}

export async function renovar(p: Portas, c: Configuracao, cliente: Cliente, corpo: Record<string, string>): Promise<Tokens> {
  if (corpo.resource !== undefined && corpo.resource !== c.recurso) throw new ErroDeConcessao('invalid_target', 'O token só vale para o MCP da Heild.')
  if (!formato('renovacao', corpo.refresh_token)) throw new ErroDeConcessao('invalid_grant', INVALIDO)
  const h = sha256(corpo.refresh_token)
  const esc = await porHash(p, 'token', h)
  if (!esc) throw new ErroDeConcessao('invalid_grant', INVALIDO)
  const [previa] = await p.noEscritorio(esc, 'mcp-aberto', (tx) => tx`select c.id, c.usuario_id, c.aal, c.auth_id from mcp_token t join mcp_conexao c on c.escritorio_id = t.escritorio_id and c.id = t.conexao_id where t.token_hash = ${h}`)
  const sessao = previa
    ? await p.sessaoDaConexao({ escritorio_id: esc, usuario_id: String(previa.usuario_id), aal: previa.aal as 'aal1', auth_id: previa.auth_id as string | null, origem: { conexao_id: String(previa.id), aplicativo: cliente.nome, fornecedor: cliente.fornecedor } })
    : null

  return abrir(
    await p.noEscritorio(esc, 'mcp-aberto', async (tx): Promise<Desfecho> => {
      // A conexão trava primeiro: duas renovações ao mesmo tempo entram em fila, e a segunda é reuso.
      const [x] = await tx`select c.* from mcp_conexao c where c.id = (select t.conexao_id from mcp_token t where t.token_hash = ${h} and t.tipo = 'renovacao') for update`
      const [t] = await tx`select usado_em, expira_em from mcp_token where token_hash = ${h} and tipo = 'renovacao'`
      if (!x || !t || x.client_id !== cliente.client_id) return falha('invalid_grant', INVALIDO)
      if (t.usado_em) {
        await derrubar(p, tx, { escritorio_id: esc, conexao_id: String(x.id), por: null, motivo: 'renovacao_reusada', perfil: sessao?.perfil ?? null })
        return falha('invalid_grant', INVALIDO)
      }
      if (x.revogado_em || passou(x.expira_em) || passou(t.expira_em) || x.recurso !== c.recurso || !sessao) return falha('invalid_grant', INVALIDO)
      if ((await escritorioAceita(tx, String(x.fornecedor))) !== 'sim') return falha('invalid_grant', INVALIDO)
      const escopos = x.escopos as string[]
      // Pedir mais do que foi dado não passa; pedir menos recebe o que já tinha (a resposta diz qual).
      const pedidos = (corpo.scope ?? '').split(' ').filter((e) => e && e !== 'offline_access' && e !== 'leitura')
      if (pedidos.some((e) => !escopos.includes(e))) return falha('invalid_scope', 'O escopo pedido passa do que a pessoa autorizou.')
      await tx`update mcp_token set usado_em = now() where token_hash = ${h}`
      await tx`delete from mcp_token where escritorio_id = ${esc} and conexao_id = ${x.id} and tipo = 'acesso' and expira_em < now()`
      return emitir(tx, c, { escritorio_id: esc, conexao_id: String(x.id), escopos, ate: String(x.expira_em) })
    }),
  )
}

async function emitir(tx: Tx, c: Configuracao, o: { escritorio_id: string; conexao_id: string; escopos: string[]; ate: string }): Promise<Tokens> {
  const acesso = novoSegredo(PREFIXO.acesso)
  const renovacao = novoSegredo(PREFIXO.renovacao)
  // A renovação não estica a conexão: 90 dias depois do consentimento, a pessoa autoriza de novo.
  await tx`insert into mcp_token (escritorio_id, token_hash, conexao_id, tipo, expira_em) values
    (${o.escritorio_id}, ${sha256(acesso)}, ${o.conexao_id}, 'acesso', ${em(c.acessoSegundos)}),
    (${o.escritorio_id}, ${sha256(renovacao)}, ${o.conexao_id}, 'renovacao', ${o.ate})`
  return { access_token: acesso, token_type: 'Bearer', expires_in: c.acessoSegundos, refresh_token: renovacao, scope: o.escopos.join(' ') }
}

const MOTIVOS: Record<string, string> = {
  pessoa: 'revogou',
  administrador: 'revogou',
  aplicativo: 'desconectou pelo próprio assistente',
  escritorio_desligado: 'desligou o MCP aberto, o que revogou',
  codigo_reusado: 'teve revogado por segurança (código de autorização usado duas vezes)',
  renovacao_reusada: 'teve revogado por segurança (token de renovação usado duas vezes)',
}

/**
 * A trava das propostas da conexão (a mesma de quem propõe) e os cartões pendentes dela. Quem
 * derruba várias trava todas antes do primeiro evento: a cadeia é a última trava, sempre.
 */
export async function travarPropostas(tx: Tx, escritorio_id: string, conexoes: string[]): Promise<void> {
  for (const id of [...conexoes].sort()) await tx`select pg_advisory_xact_lock(hashtextextended(${'heild-mcp-proposta:' + id}, 0))`
  await tx`select id from cartao_aprovacao where escritorio_id = ${escritorio_id} and status = 'pendente' and extras ? 'mcp_aberto' and extras -> 'mcp_aberto' ->> 'conexao_id' = any(${conexoes}) order by id for update`
}

/** Revoga a conexão e apaga os tokens de acesso: a próxima chamada já não passa. Devolve se mudou. */
export async function derrubar(p: Portas, tx: Tx, o: { escritorio_id: string; conexao_id: string; por: string | null; motivo: keyof typeof MOTIVOS & string; perfil: Perfil | null }): Promise<boolean> {
  await travarPropostas(tx, o.escritorio_id, [o.conexao_id])
  const [x] = await tx`update mcp_conexao set revogado_em = now(), revogado_por = ${o.por}, revogado_motivo = ${o.motivo} where id = ${o.conexao_id} and revogado_em is null returning aplicativo`
  if (!x) return false
  await tx`delete from mcp_token where escritorio_id = ${o.escritorio_id} and conexao_id = ${o.conexao_id} and tipo = 'acesso'`
  // As propostas pendentes seguem de pé, e o cartão avisa quem vai decidir.
  await tx`update cartao_aprovacao set resumo_humano = resumo_humano || to_char(now() at time zone 'America/Sao_Paulo', '" (conexão revogada em "DD/MM/YYYY")"'), extras = jsonb_set(extras, '{mcp_aberto,conexao_revogada_em}', to_jsonb(now()))
    where escritorio_id = ${o.escritorio_id} and status = 'pendente' and pedido_por_tipo = 'usuario' and extras ? 'mcp_aberto' and extras -> 'mcp_aberto' ->> 'conexao_id' = ${o.conexao_id}`
  if (o.perfil) await p.evento(tx, { escritorio_id: o.escritorio_id, perfil: o.perfil, sessao: `mcp:${o.conexao_id}`, origem: o.motivo === 'pessoa' || o.motivo === 'administrador' || o.motivo === 'escritorio_desligado' ? 'tela' : 'api_externa' }, { nome: 'mcp.conexao.revogar', texto: `${o.perfil.nome} ${MOTIVOS[o.motivo]} a conexão do assistente ${x.aplicativo}`, ref: o.conexao_id })
  return true
}

/** RFC 7009: o assistente avisa que não usa mais o token. Vale para os dois tipos e derruba a conexão. */
export async function revogarPorToken(p: Portas, cliente: Cliente, token: unknown): Promise<void> {
  if (!formato('acesso', token) && !formato('renovacao', token)) return
  const h = sha256(token as string)
  const esc = await porHash(p, 'token', h)
  if (!esc) return
  const [x] = await p.noEscritorio(esc, 'mcp-aberto', (tx) => tx`select c.id, c.usuario_id, c.aal, c.auth_id, c.client_id from mcp_token t join mcp_conexao c on c.escritorio_id = t.escritorio_id and c.id = t.conexao_id where t.token_hash = ${h}`)
  if (!x || x.client_id !== cliente.client_id) return
  const sessao = await p.sessaoDaConexao({ escritorio_id: esc, usuario_id: String(x.usuario_id), aal: x.aal as 'aal1', auth_id: x.auth_id as string | null, origem: { conexao_id: String(x.id), aplicativo: cliente.nome, fornecedor: cliente.fornecedor } })
  await p.noEscritorio(esc, 'mcp-aberto', (tx) => derrubar(p, tx, { escritorio_id: esc, conexao_id: String(x.id), por: null, motivo: 'aplicativo', perfil: sessao?.perfil ?? null }))
}

/** O acesso de uma chamada: a conexão, o recorte e o estado do escritório agora. */
export interface Acesso {
  escritorio_id: string
  conexao_id: string
  usuario_id: string
  client_id: string
  aplicativo: string
  fornecedor: string
  escopos: string[]
  aal: 'aal1' | 'aal2'
  auth_id: string | null
}

/** Token de acesso → conexão viva. Nulo: qualquer motivo (o assistente só precisa saber que não vale). */
export async function conferirAcesso(p: Portas, c: Configuracao, token: string): Promise<Acesso | null> {
  if (!formato('acesso', token)) return null
  const [a] = (await p.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select * from heild_interno.mcp_acesso_por_hash(${sha256(token)})`
  })) as Record<string, unknown>[]
  if (!a || a.revogado_em || passou(a.token_expira_em) || passou(a.conexao_expira_em) || a.recurso !== c.recurso || !a.ligado || !a.fornecedor_aceito) return null
  return a as unknown as Acesso
}
