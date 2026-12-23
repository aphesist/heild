import type { Perfil } from '@heild/dominio'
import type { Cliente } from './clientes.ts'
import type { Configuracao } from './config.ts'
import type { Conector } from './conectores.ts'
import { formato, novoSegredo, pkceConfere, PREFIXO, sha256, type PedidoAssinado } from './cripto.ts'
import { retornoLocal } from './fornecedores.ts'
import type { OrigemExterna, Portas, Tx } from './portas.ts'

/**
 * O ciclo da autorização: código (60 s, uma vez), conexão (90 dias), token de acesso (15 min) e de
 * renovação (rotativo). No banco só há hash. Reuso de código ou de renovação é sinal de vazamento:
 * derruba a conexão inteira e recusa as propostas pendentes (OAuth 2.1, 4.3.1; RFC 9700, 4.14).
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
const quandoFoi = (d: unknown) => new Date(String(d)).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })
const passou = (d: unknown) => new Date(String(d)) <= new Date()

/** A chave do escritório está ligada, e este fornecedor foi aceito? */
export async function escritorioAceita(tx: Tx, fornecedor: string, travar = false): Promise<'sim' | 'desligado' | 'fornecedor'> {
  // Travada até o fim da transação: desligar ao mesmo tempo espera, e então vê a conexão nova.
  const [e] = travar ? await tx`select ligado, fornecedores from mcp_escritorio for share` : await tx`select ligado, fornecedores from mcp_escritorio`
  if (!e?.ligado) return 'desligado'
  return (e.fornecedores as string[]).includes(fornecedor) ? 'sim' : 'fornecedor'
}

export async function criarCodigo(p: Portas, c: Configuracao, o: { pedido: PedidoAssinado; pessoa: NonNullable<PedidoAssinado['pessoa']>; conector: Conector; escopos: string[]; endereco: string }): Promise<string> {
  const codigo = novoSegredo(PREFIXO.codigo)
  const u = o.pessoa
  await p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
    await tx`delete from mcp_codigo where escritorio_id = ${u.escritorio_id} and expira_em < now() - interval '1 day'`
    await tx`insert into mcp_codigo (escritorio_id, codigo_hash, usuario_id, client_id, conector_id, redirecionamento, desafio, recurso, escopos, aal, auth_id, endereco, expira_em)
      values (${u.escritorio_id}, ${sha256(codigo)}, ${u.usuario_id}, ${o.pedido.client_id}, ${o.conector.id}, ${o.pedido.retorno}, ${o.pedido.desafio}, ${c.recurso}, ${o.escopos}, ${u.aal}, ${u.auth_id}, ${o.endereco}, ${em(c.codigoSegundos)})`
    await marcarUso(tx, o.pedido.client_id)
  })
  return codigo
}

/** O aplicativo foi usado (a limpeza dos registros conta daqui). Uma escrita por dia basta. */
const marcarUso = (tx: Tx, client_id: string) => tx`update mcp_cliente set ultimo_uso_em = now() where client_id = ${client_id} and (ultimo_uso_em is null or ultimo_uso_em < now() - interval '1 day')`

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
  const origem: OrigemExterna = { conexao_id: '', aplicativo: '', fornecedor: cliente.fornecedor }
  const sessao = previa ? await p.sessaoDaConexao({ escritorio_id: esc, usuario_id: String(previa.usuario_id), aal: previa.aal as 'aal1', auth_id: previa.auth_id as string | null, origem }) : null

  return abrir(
    await p.noEscritorio(esc, 'mcp-aberto', async (tx): Promise<Desfecho> => {
      const [k] = await tx`select * from mcp_codigo where codigo_hash = ${h} for update`
      if (!k || k.client_id !== cliente.client_id) return falha('invalid_grant', INVALIDO)
      if (k.usado_em) {
        if (k.conexao_id) await derrubar(p, tx, { escritorio_id: esc, conexao_id: String(k.conexao_id), por: null, motivo: 'codigo_reusado', perfil: null })
        return falha('invalid_grant', INVALIDO)
      }
      // Sem `redirect_uri` passa (OAuth 2.1 tirou do pedido: o PKCE já prende o código); se vier, é igual.
      // Usado na primeira tentativa, certa ou errada: não se adivinha o verificador de um código.
      await tx`update mcp_codigo set usado_em = now() where codigo_hash = ${h}`
      if (passou(k.expira_em) || (corpo.redirect_uri !== undefined && k.redirecionamento !== corpo.redirect_uri) || k.recurso !== c.recurso || !pkceConfere(corpo.code_verifier, String(k.desafio))) return falha('invalid_grant', INVALIDO)
      if (!sessao || (await escritorioAceita(tx, cliente.fornecedor, true)) !== 'sim') return falha('invalid_grant', INVALIDO)
      // Travado contra a remoção ao mesmo tempo: ou o código não vale, ou a conexão já nasce visível para ela.
      const [conector] = await tx`select id, nome from mcp_conector where id = ${k.conector_id} and removido_em is null for share`
      if (!conector) return falha('invalid_grant', INVALIDO)
      const nome = String(conector.nome)
      const destino = new URL(String(k.redirecionamento)).host
      const [conexao] = await tx`insert into mcp_conexao (escritorio_id, usuario_id, client_id, conector_id, aplicativo, fornecedor, destino, escopos, recurso, aal, auth_id, expira_em)
        values (${esc}, ${k.usuario_id}, ${cliente.client_id}, ${conector.id}, ${nome}, ${cliente.fornecedor}, ${retornoLocal(String(k.redirecionamento)) ? 'este computador' : destino}, ${k.escopos}, ${k.recurso}, ${k.aal}, ${k.auth_id}, ${em(c.conexaoDias * 86_400)})
        returning id, expira_em`
      await tx`update mcp_codigo set conexao_id = ${conexao.id} where codigo_hash = ${h}`
      // Quem foi enganado a autorizar descobre aqui, e o Administrador também. Na mesma transação: sem aviso, sem conexão.
      await p.avisarConexao(tx, { escritorio_id: esc, usuario_id: String(k.usuario_id), conexao_id: String(conexao.id), titulo: `Um assistente foi conectado à conta de ${sessao.perfil.nome}`, corpo: `Conector: ${nome}. Autorizado em ${quandoFoi(k.criado_em)}, do endereço ${k.endereco}. Se não foi você, ou se ninguém reconhece esta conexão, revogue agora.` })
      await p.evento(tx, { escritorio_id: esc, perfil: sessao.perfil, sessao: `mcp:${conexao.id}`, origem: 'tela' }, { visivel: true, nome: 'mcp.conexao.autorizar', texto: `${sessao.perfil.nome} ligou o assistente ${nome} (${(k.escopos as string[]).join(', ')})`, ref: String(conexao.id) })
      await tx`delete from mcp_token where escritorio_id = ${esc} and expira_em < now() - interval '1 day'`
      return emitir(tx, c, { escritorio_id: esc, conexao_id: String(conexao.id), client_id: cliente.client_id, pai: null, escopos: k.escopos as string[], ate: String(conexao.expira_em) })
    }),
  )
}

/** Pares que uma mesma renovação dá, no máximo. */
const IRMAOS = 2

/**
 * Troca o token de renovação por outro par. O velho ainda serve por um minuto, enquanto nenhum dos
 * que saíram dele foi usado: é a janela de duas trocas ao mesmo tempo ou de uma resposta que se
 * perdeu, e por isso dá no máximo dois pares. O primeiro sucessor usado confirma a troca e descarta o
 * irmão. Fora disso, o velho de volta é vazamento. O irmão descartado que volta pode ser só o mesmo
 * assistente atrasado ou alguém que copiou o token: não vale, e a pessoa e o Administrador são avisados.
 */
export async function renovar(p: Portas, c: Configuracao, cliente: Cliente, corpo: Record<string, string>): Promise<Tokens> {
  if (corpo.resource !== undefined && corpo.resource !== c.recurso) throw new ErroDeConcessao('invalid_target', 'O token só vale para o MCP da Heild.')
  if (!formato('renovacao', corpo.refresh_token)) throw new ErroDeConcessao('invalid_grant', INVALIDO)
  const h = sha256(corpo.refresh_token)
  const esc = await porHash(p, 'token', h)
  if (!esc) throw new ErroDeConcessao('invalid_grant', INVALIDO)
  const [previa] = await p.noEscritorio(esc, 'mcp-aberto', (tx) => tx`select c.id, c.usuario_id, c.aal, c.auth_id from mcp_token t join mcp_conexao c on c.escritorio_id = t.escritorio_id and c.id = t.conexao_id where t.token_hash = ${h}`)
  const sessao = previa
    ? await p.sessaoDaConexao({ escritorio_id: esc, usuario_id: String(previa.usuario_id), aal: previa.aal as 'aal1', auth_id: previa.auth_id as string | null, origem: { conexao_id: String(previa.id), aplicativo: '', fornecedor: cliente.fornecedor } })
    : null

  return abrir(
    await p.noEscritorio(esc, 'mcp-aberto', async (tx): Promise<Desfecho> => {
      // A conexão trava primeiro: duas renovações ao mesmo tempo entram em fila, e a segunda vê a primeira.
      const [x] = await tx`select c.* from mcp_conexao c where c.id = (select t.conexao_id from mcp_token t where t.token_hash = ${h} and t.tipo = 'renovacao') for update`
      const [t] = await tx`select k.usado_em, k.expira_em, k.pai_hash, k.descartado_em, k.reaparecido_em,
          (select count(*)::int from mcp_token s where s.escritorio_id = k.escritorio_id and s.conexao_id = k.conexao_id and s.tipo = 'renovacao' and s.pai_hash = k.token_hash) as sucessores,
          k.usado_em > now() - make_interval(secs => ${c.renovacaoJanelaSegundos}) and not exists (select 1 from mcp_token s where s.escritorio_id = k.escritorio_id and s.conexao_id = k.conexao_id and s.tipo = 'renovacao' and s.pai_hash = k.token_hash and s.usado_em is not null) as na_janela
        from mcp_token k where k.token_hash = ${h} and k.tipo = 'renovacao'`
      if (!x || !t || x.client_id !== cliente.client_id) return falha('invalid_grant', INVALIDO)
      if (t.descartado_em) {
        if (!t.reaparecido_em && !x.revogado_em) {
          await tx`update mcp_token set reaparecido_em = now() where token_hash = ${h}`
          await reapareceu(p, tx, { escritorio_id: esc, conexao_id: String(x.id), usuario_id: String(x.usuario_id), aplicativo: String(x.aplicativo) })
        }
        return falha('invalid_grant', INVALIDO)
      }
      if (t.usado_em && !t.na_janela) {
        await derrubar(p, tx, { escritorio_id: esc, conexao_id: String(x.id), por: null, motivo: 'renovacao_reusada', perfil: null })
        return falha('invalid_grant', INVALIDO)
      }
      if (t.usado_em && Number(t.sucessores) >= IRMAOS) return falha('invalid_grant', INVALIDO)
      if (x.revogado_em || passou(x.expira_em) || passou(t.expira_em) || x.recurso !== c.recurso || !sessao) return falha('invalid_grant', INVALIDO)
      if ((await escritorioAceita(tx, String(x.fornecedor))) !== 'sim') return falha('invalid_grant', INVALIDO)
      if (!(await tx`select 1 from mcp_conector where id = ${x.conector_id} and removido_em is null`).length) return falha('invalid_grant', INVALIDO)
      // O login que autorizou ainda é o desta conta? (Sem login do Supabase, só na demonstração.)
      const ligado = x.auth_id ? (await tx`select 1 from conta_auth where auth_id::text = ${x.auth_id} and tipo = 'equipe' and usuario_id = ${x.usuario_id}`).length > 0 : !!p.tokenDeDemonstracao
      if (!ligado) {
        await derrubar(p, tx, { escritorio_id: esc, conexao_id: String(x.id), por: null, motivo: 'login_desligado', perfil: null })
        return falha('invalid_grant', INVALIDO)
      }
      const escopos = x.escopos as string[]
      // Pedir mais do que foi dado não passa; pedir menos recebe o que já tinha (a resposta diz qual).
      const pedidos = (corpo.scope ?? '').split(' ').filter((e) => e && e !== 'offline_access' && e !== 'leitura')
      if (pedidos.some((e) => !escopos.includes(e))) return falha('invalid_scope', 'O escopo pedido passa do que a pessoa autorizou.')
      if (!t.usado_em) {
        await tx`update mcp_token set usado_em = now() where token_hash = ${h}`
        if (t.pai_hash) {
          // Confirmou a troca: o irmão deixa de valer (e fica marcado), e o acesso que saiu com ele some.
          const irmaos = (await tx`update mcp_token set descartado_em = now() where escritorio_id = ${esc} and conexao_id = ${x.id} and tipo = 'renovacao' and pai_hash = ${t.pai_hash} and token_hash <> ${h} returning token_hash`).map((i) => String(i.token_hash))
          if (irmaos.length) await tx`delete from mcp_token where escritorio_id = ${esc} and conexao_id = ${x.id} and tipo = 'acesso' and pai_hash = any(${irmaos})`
        }
      }
      // A renovação já trocada fica 30 dias, para o reuso dela ainda ser reconhecido; depois sai.
      await tx`delete from mcp_token where escritorio_id = ${esc} and conexao_id = ${x.id} and ((tipo = 'acesso' and expira_em < now()) or (tipo = 'renovacao' and coalesce(usado_em, descartado_em) < now() - interval '30 days'))`
      return emitir(tx, c, { escritorio_id: esc, conexao_id: String(x.id), client_id: cliente.client_id, pai: h, escopos, ate: String(x.expira_em) })
    }),
  )
}

/** Duas mãos usaram a mesma renovação. Uma vez por token: evento à vista e aviso, sem derrubar quem está usando. */
async function reapareceu(p: Portas, tx: Tx, x: { escritorio_id: string; conexao_id: string; usuario_id: string; aplicativo: string }): Promise<void> {
  const [u] = await tx`select nome from usuario where id = ${x.usuario_id}`
  const nome = String(u?.nome ?? x.usuario_id)
  await p.avisarConexao(tx, { ...x, titulo: `Uso duplicado na conexão de ${nome} com um assistente`, corpo: `Conector: ${x.aplicativo}. O mesmo token foi usado em dois lugares. Pode ser o próprio assistente repetindo um pedido. Se você não reconhece, revogue agora e conecte de novo.` })
  await p.evento(tx, { escritorio_id: x.escritorio_id, perfil: null, sessao: `mcp:${x.conexao_id}`, origem: 'api_externa' }, { visivel: true, nome: 'mcp.conexao.uso_duplicado', texto: `A conexão do assistente ${x.aplicativo}, de ${nome}, teve um token de renovação usado em dois lugares: o segundo foi recusado`, ref: x.conexao_id })
}

async function emitir(tx: Tx, c: Configuracao, o: { escritorio_id: string; conexao_id: string; client_id: string; pai: string | null; escopos: string[]; ate: string }): Promise<Tokens> {
  const acesso = novoSegredo(PREFIXO.acesso)
  const renovacao = novoSegredo(PREFIXO.renovacao)
  // A renovação não estica a conexão: 90 dias depois do consentimento, a pessoa autoriza de novo.
  await tx`insert into mcp_token (escritorio_id, token_hash, conexao_id, tipo, pai_hash, expira_em) values
    (${o.escritorio_id}, ${sha256(acesso)}, ${o.conexao_id}, 'acesso', ${sha256(renovacao)}, ${em(c.acessoSegundos)}),
    (${o.escritorio_id}, ${sha256(renovacao)}, ${o.conexao_id}, 'renovacao', ${o.pai}, ${o.ate})`
  await marcarUso(tx, o.client_id)
  return { access_token: acesso, token_type: 'Bearer', expires_in: c.acessoSegundos, refresh_token: renovacao, scope: o.escopos.join(' ') }
}

const MOTIVOS: Record<string, string> = {
  pessoa: 'revogou',
  administrador: 'revogou',
  aplicativo: 'desconectou pelo próprio assistente',
  escritorio_desligado: 'desligou o MCP aberto, o que revogou',
  conector_removido: 'removeu o conector, o que revogou',
}
/** O que a própria Heild revoga: quem age é o sistema. Os dois reusos são sinal de vazamento. */
const POR_SEGURANCA: Record<string, { texto: string; vazamento: boolean }> = {
  codigo_reusado: { texto: 'código de autorização usado duas vezes', vazamento: true },
  renovacao_reusada: { texto: 'token de renovação usado de novo depois de trocado', vazamento: true },
  login_desligado: { texto: 'o login que autorizou não é mais desta conta', vazamento: false },
}

/**
 * A trava das propostas da conexão (a mesma de quem propõe) e os cartões pendentes dela. Quem
 * derruba várias trava todas antes do primeiro evento: a cadeia é a última trava, sempre.
 */
export async function travarPropostas(tx: Tx, escritorio_id: string, conexoes: string[]): Promise<void> {
  for (const id of [...conexoes].sort()) await tx`select pg_advisory_xact_lock(hashtextextended(${'heild-mcp-proposta:' + id}, 0))`
  await tx`select id from cartao_aprovacao where escritorio_id = ${escritorio_id} and status = 'pendente' and extras ? 'mcp_aberto' and extras -> 'mcp_aberto' ->> 'conexao_id' = any(${conexoes}) order by id for update`
}

/** Revoga a conexão e apaga os tokens: a próxima chamada já não passa. Devolve se mudou. */
export async function derrubar(p: Portas, tx: Tx, o: { escritorio_id: string; conexao_id: string; por: string | null; motivo: string; perfil: Perfil | null }): Promise<boolean> {
  await travarPropostas(tx, o.escritorio_id, [o.conexao_id])
  const [x] = await tx`update mcp_conexao set revogado_em = now(), revogado_por = ${o.por}, revogado_motivo = ${o.motivo} where id = ${o.conexao_id} and revogado_em is null returning aplicativo, usuario_id`
  const seguranca = POR_SEGURANCA[o.motivo]
  if (x) await tx`delete from mcp_token where escritorio_id = ${o.escritorio_id} and conexao_id = ${o.conexao_id}`
  // Já estava revogada: só o sinal de vazamento ainda tem o que fazer, com as propostas que ficaram.
  else if (!seguranca?.vazamento) return false
  // Vazamento: o que estava pendente pode não ter vindo do assistente da pessoa, e é recusado junto.
  const recusadas = seguranca?.vazamento ? await p.recusarPorSeguranca(tx, o.escritorio_id, o.conexao_id, `Recusada por segurança: ${seguranca.texto}.`) : 0
  // Nos outros casos as propostas pendentes seguem visíveis, com o aviso, e só dá para recusar. Também o que
  // não deu para recusar (a recusa de cada um tem o próprio ponto de retorno, e a revogação vale igual).
  // O aviso é a primeira linha da prévia, que a tela mostra: o resumo do cartão não muda depois de criado.
  await tx`update cartao_aprovacao set extras = jsonb_set(
        jsonb_set(extras, '{mcp_aberto,conexao_revogada_em}', to_jsonb(now())),
        '{argumentos_tela}',
        jsonb_build_array(jsonb_build_object('rotulo', 'Atenção', 'valor', to_char(now() at time zone 'America/Sao_Paulo', '"Conexão revogada em "DD/MM/YYYY"; peça de novo ao assistente depois de reconectar. Só dá para recusar."'))) || coalesce(extras -> 'argumentos_tela', '[]'))
    where escritorio_id = ${o.escritorio_id} and status = 'pendente' and pedido_por_tipo = 'usuario' and extras ? 'mcp_aberto' and not extras -> 'mcp_aberto' ? 'conexao_revogada_em' and extras -> 'mcp_aberto' ->> 'conexao_id' = ${o.conexao_id}`
  const sobraram = seguranca ? (await tx`select 1 from cartao_aprovacao where escritorio_id = ${o.escritorio_id} and status = 'pendente' and extras ? 'mcp_aberto' and extras -> 'mcp_aberto' ->> 'conexao_id' = ${o.conexao_id}`).length : 0
  if (seguranca) {
    if (!x && !recusadas && !sobraram) return false
    const [k] = await tx`select c.aplicativo, coalesce(u.nome, c.usuario_id) as nome from mcp_conexao c left join usuario u on u.escritorio_id = c.escritorio_id and u.id = c.usuario_id where c.id = ${o.conexao_id}`
    const pendentes = (recusadas ? `, e ${recusadas === 1 ? 'a proposta pendente foi recusada' : `as ${recusadas} propostas pendentes foram recusadas`}` : '') + (seguranca.vazamento && sobraram ? `. Não deu para recusar ${sobraram}: confira na central de aprovações` : '')
    const conexao = `A conexão do assistente ${k.aplicativo}, de ${k.nome},`
    await p.evento(tx, { escritorio_id: o.escritorio_id, perfil: null, sessao: `mcp:${o.conexao_id}`, origem: 'api_externa' }, { visivel: true, nome: x ? 'mcp.conexao.revogar' : 'mcp.conexao.vazamento', texto: `${conexao} ${x ? 'foi revogada por segurança' : 'já revogada, deu sinal de vazamento'} (${seguranca.texto})${pendentes}`, ref: o.conexao_id })
  } else if (o.perfil) await p.evento(tx, { escritorio_id: o.escritorio_id, perfil: o.perfil, sessao: `mcp:${o.conexao_id}`, origem: o.motivo === 'pessoa' || o.motivo === 'administrador' || o.motivo === 'escritorio_desligado' || o.motivo === 'conector_removido' ? 'tela' : 'api_externa' }, { nome: 'mcp.conexao.revogar', texto: `${o.perfil.nome} ${MOTIVOS[o.motivo]} a conexão do assistente ${x!.aplicativo}`, ref: o.conexao_id })
  return !!x
}

/** RFC 7009: o assistente avisa que não usa mais o token. Vale para os dois tipos e derruba a conexão. */
export async function revogarPorToken(p: Portas, cliente: Cliente, token: unknown): Promise<void> {
  if (!formato('acesso', token) && !formato('renovacao', token)) return
  const h = sha256(token as string)
  const esc = await porHash(p, 'token', h)
  if (!esc) return
  const [x] = await p.noEscritorio(esc, 'mcp-aberto', (tx) => tx`select c.id, c.usuario_id, c.aal, c.auth_id, c.client_id from mcp_token t join mcp_conexao c on c.escritorio_id = t.escritorio_id and c.id = t.conexao_id where t.token_hash = ${h}`)
  if (!x || x.client_id !== cliente.client_id) return
  const sessao = await p.sessaoDaConexao({ escritorio_id: esc, usuario_id: String(x.usuario_id), aal: x.aal as 'aal1', auth_id: x.auth_id as string | null, origem: { conexao_id: String(x.id), aplicativo: '', fornecedor: cliente.fornecedor } })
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
  if (!a || a.revogado_em || passou(a.token_expira_em) || passou(a.conexao_expira_em) || a.recurso !== c.recurso || !a.ligado || !a.fornecedor_aceito || !a.conector_ativo) return null
  return a as unknown as Acesso
}
