import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { autorizar, SetorEsquema, type Contexto, type Perfil } from '@heild/dominio'
import { autenticarCliente, ErroDeCliente, leitorDeDocumentos, obterCliente, registrarCliente, type Cliente } from './clientes.ts'
import { conectorDoPedido, NAO_LIBERADO, type Conector } from './conectores.ts'
import { criarCodigo, ErroDeConcessao, escritorioAceita, renovar, revogarPorToken, trocarCodigo } from './concessoes.ts'
import { CAMINHO_MCP, type Configuracao } from './config.ts'
import type { Buscador } from './busca-segura.ts'
import { abrirPedido, assinarPedido, desafioValido, novoSegredo, sha256, type PedidoAssinado } from './cripto.ts'
import { ESCOPOS_DO_RECURSO, ESCOPOS_DO_SERVIDOR, escoposConcedidos, GERAL, lerEscopo } from './escopos.ts'
import { fornecedor, retornoConfere, retornoLocal } from './fornecedores.ts'
import { entrarNoSupabase } from './login.ts'
import { cabecalhosDaPagina, paginaDeConsentimento, paginaDeEntrada, paginaDeErro } from './pagina.ts'
import type { Pessoa, Portas } from './portas.ts'
import { umaLinha } from './texto.ts'

/**
 * O servidor de autorização (OAuth 2.1; autorização do MCP de 28/07/2026): metadados, registro
 * dinâmico, autorização com PKCE, consentimento, token e revogação.
 *
 * Defesas, cada uma com teste em `testes/seguranca.test.ts`: retorno exato, conferido antes de
 * qualquer redirecionamento (redirecionamento aberto); `iss` em toda resposta de autorização, também
 * no erro (mix-up, RFC 9207); pedido assinado e amarrado ao navegador por cookie (CSRF); código de
 * uso único preso ao aplicativo, ao retorno e ao PKCE; token só deste recurso (RFC 8707).
 */

export const metadadosDoRecurso = (c: Configuracao) => ({
  resource: c.recurso,
  resource_name: 'Heild',
  authorization_servers: [c.emissor],
  scopes_supported: ESCOPOS_DO_RECURSO,
  bearer_methods_supported: ['header'],
})

export const metadadosDoServidor = (c: Configuracao) => ({
  issuer: c.emissor,
  authorization_endpoint: `${c.emissor}/oauth/autorizar`,
  token_endpoint: `${c.emissor}/oauth/token`,
  registration_endpoint: `${c.emissor}/oauth/registrar`,
  revocation_endpoint: `${c.emissor}/oauth/revogar`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  scopes_supported: ESCOPOS_DO_SERVIDOR,
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true,
  ui_locales_supported: ['pt-BR'],
})

class ErroDeFormulario extends Error {
  readonly codigo: string
  constructor(mensagem: string, codigo = 'invalid_request') {
    super(mensagem)
    this.codigo = codigo
  }
}

/** Parâmetro repetido é erro (OAuth 2.1, 3.1): dois `redirect_uri` não podem ser lidos de dois jeitos. */
function unicos(q: URLSearchParams): Record<string, string> {
  const r: Record<string, string> = {}
  for (const [k, v] of q) {
    if (Object.hasOwn(r, k)) throw new ErroDeFormulario(`Parâmetro repetido: ${umaLinha(k, 40)}.`)
    r[k] = v
  }
  return r
}

export function rotasOAuth(app: FastifyInstance, p: Portas, c: Configuracao, buscar: Buscador): void {
  const seguro = c.emissor.startsWith('https:')
  const documentos = leitorDeDocumentos(buscar)
  // As buscas de endereço ainda não conhecido têm limite próprio: por quem pede e no total.
  const podeBuscar = (req: FastifyRequest) => () => !p.consumir(`mcp-documento:${req.ip}`, 10) && !p.consumir('mcp-documento', 120)
  const acharCliente = (req: FastifyRequest, id: unknown) => obterCliente(p.sql, c, documentos, id, podeBuscar(req))
  const COOKIE = seguro ? '__Host-heild-mcp' : 'heild-mcp'

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, corpo, pronto) => pronto(null, new URLSearchParams(corpo as string)))

  app.setErrorHandler((e: Error & { statusCode?: number }, req, rep) => {
    // Nem a mensagem nem o corpo do pedido voltam: o detalhe fica no log do servidor.
    if (e instanceof ErroDeCliente) return semCliente(rep, e)
    if (e.statusCode && e.statusCode < 500) return rep.code(e.statusCode).send({ error: 'invalid_request' })
    req.log.error({ erro: e.message, rota: req.routeOptions.url }, 'erro no servidor de autorização')
    return rep.code(500).send({ error: 'server_error' })
  })

  /* ---------- Metadados ---------- */

  for (const rota of ['/.well-known/oauth-protected-resource', `/.well-known/oauth-protected-resource${CAMINHO_MCP}`]) app.get(rota, async () => metadadosDoRecurso(c))
  app.get('/.well-known/oauth-authorization-server', async () => metadadosDoServidor(c))

  /* ---------- Registro dinâmico (compatibilidade) ---------- */

  app.post('/oauth/registrar', async (req, rep) => {
    if (p.consumir(`mcp-registrar:${req.ip}`, 60)) return rep.code(429).header('Retry-After', '60').send({ error: 'temporarily_unavailable' })
    try {
      return rep.code(201).send(await registrarCliente(p.sql, c, req.body))
    } catch (e) {
      if (e instanceof ErroDeCliente) return rep.code(e.codigo === 'temporarily_unavailable' ? 503 : 400).send({ error: e.codigo, error_description: e.message })
      throw e
    }
  })

  /* ---------- Autorização ---------- */

  const pagina = (rep: FastifyReply, status: number, html: string, retorno?: string) => rep.code(status).headers(cabecalhosDaPagina(retorno)).send(html)
  const recusar = (rep: FastifyReply, mensagem: string, titulo = 'Não dá para continuar', status = 400) => pagina(rep, status, paginaDeErro(titulo, mensagem))
  const semCliente = (rep: FastifyReply, e: ErroDeCliente) => (e.codigo === 'temporarily_unavailable' ? recusar(rep, e.message, 'Espere um pouco', 429) : recusar(rep, e.message, 'Assistente não reconhecido'))
  /** Volta para o assistente: só com retorno já conferido. `iss` vai sempre, com ou sem erro. */
  const voltar = (rep: FastifyReply, retorno: string, estado: string | null, dados: Record<string, string>) => {
    const u = new URL(retorno)
    for (const [k, v] of Object.entries({ ...dados, ...(estado !== null ? { state: estado } : {}), iss: c.emissor })) u.searchParams.set(k, v)
    return rep.code(303).header('Location', u.href).header('Referrer-Policy', 'no-referrer').send()
  }

  app.get('/oauth/autorizar', async (req, rep) => {
    if (p.consumir(`mcp-autorizar:${req.ip}`, 60)) return recusar(rep, 'Muitas tentativas em pouco tempo. Espere um minuto.', 'Espere um pouco', 429)
    let q: Record<string, string>
    let cliente: Cliente
    try {
      q = unicos(new URL(req.url, c.emissor).searchParams)
      cliente = await acharCliente(req, q.client_id)
    } catch (e) {
      if (e instanceof ErroDeCliente) return semCliente(rep, e)
      if (e instanceof ErroDeFormulario) return recusar(rep, e.message, 'Assistente não reconhecido')
      throw e
    }
    // Antes de confirmar o retorno, nada redireciona: o erro fica nesta tela.
    if (!q.redirect_uri || !retornoConfere(q.redirect_uri, cliente.redirecionamentos)) return recusar(rep, 'O endereço de retorno não é o que este assistente registrou.', 'Assistente não reconhecido')
    const estado = q.state ?? null
    const erro = (error: string, error_description: string) => voltar(rep, q.redirect_uri, estado !== null && estado.length <= 2048 ? estado : null, { error, error_description })
    if (estado !== null && estado.length > 2048) return erro('invalid_request', 'state longo demais')
    if (q.response_type !== 'code') return erro('unsupported_response_type', 'So response_type=code')
    if (q.code_challenge_method !== 'S256' || !desafioValido(q.code_challenge)) return erro('invalid_request', 'PKCE com S256 e obrigatorio')
    if (q.resource !== undefined && q.resource !== c.recurso) return erro('invalid_target', 'O recurso nao e o MCP da Heild')
    if (!lerEscopo(q.scope)) return erro('invalid_scope', 'Escopo desconhecido')

    const cookie = lerCookie(req, COOKIE) ?? novoSegredo('')
    const pedido = await assinarPedido(c.segredo, c.emissor, { client_id: cliente.client_id, retorno: q.redirect_uri, estado, escopo: q.scope ?? '', desafio: q.code_challenge, navegador: sha256(cookie) })
    rep.header('Set-Cookie', `${COOKIE}=${cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600${seguro ? '; Secure' : ''}`)
    return pagina(rep, 200, paginaDeEntrada({ pedido, fornecedor: fornecedor(cliente.fornecedor)!.nome, demonstracao: !!p.tokenDeDemonstracao }))
  })

  /** O formulário veio da nossa tela, neste navegador, há menos de 10 minutos? */
  const doFormulario = async (req: FastifyRequest): Promise<{ form: URLSearchParams; pedido: PedidoAssinado; texto: string } | null> => {
    const origem = req.headers.origin
    const sitio = req.headers['sec-fetch-site']
    if (origem !== undefined ? origem !== c.emissor : sitio !== undefined && sitio !== 'same-origin') return null
    if (!(req.body instanceof URLSearchParams)) return null
    const texto = req.body.get('pedido')
    const pedido = await abrirPedido(c.segredo, c.emissor, texto, lerCookie(req, COOKIE))
    return pedido ? { form: req.body, pedido, texto: texto! } : null
  }
  const VENCIDO = 'Esta tela venceu ou foi aberta em outro navegador. Comece de novo pelo assistente.'

  app.post('/oauth/autorizar/entrar', async (req, rep) => {
    const f = await doFormulario(req)
    if (!f) return recusar(rep, VENCIDO, 'Não dá para continuar', 403)
    const cliente = await acharCliente(req, f.pedido.client_id)
    const email = umaLinha(f.form.get('email') ?? '', 200).toLowerCase()
    const deNovo = (erro: string, status = 401) => pagina(rep, status, paginaDeEntrada({ pedido: f.texto, fornecedor: fornecedor(cliente.fornecedor)!.nome, demonstracao: !!p.tokenDeDemonstracao, erro, email }))
    const conta = email || `${f.form.get('escritorio_id')}:${f.form.get('usuario_id')}`
    if (p.consumir(`mcp-entrar-ip:${req.ip}`, 30) || p.consumir(`mcp-entrar:${sha256(conta)}`, c.entradasPorMinuto)) return deNovo('Muitas tentativas em pouco tempo. Espere um minuto e tente de novo.', 429)

    let autorizacao: string | null = null
    let encerrar = async () => {}
    if (p.tokenDeDemonstracao) {
      const t = await p.tokenDeDemonstracao(f.form.get('escritorio_id') ?? '', f.form.get('usuario_id') ?? '')
      if (!t) return deNovo('Não há conta ativa com esses dados.')
      autorizacao = `Bearer ${t}`
    } else {
      const r = await entrarNoSupabase(c, email, f.form.get('senha') ?? '', (f.form.get('codigo') ?? '').trim())
      if (!r.ok) {
        if (r.motivo === 'indisponivel') return deNovo('O login está fora do ar agora. Tente de novo em alguns minutos.', 503)
        if (r.motivo === 'limite') return deNovo('Muitas pessoas estão entrando ao mesmo tempo, e o serviço de login pediu uma pausa. A sua senha não foi recusada: espere alguns minutos e tente de novo.', 429)
        if (r.motivo === 'fator') return deNovo('A sua verificação em duas etapas não usa aplicativo autenticador, e esta tela só aceita o código dele. Cadastre um autenticador em Configurações, na Heild, e volte aqui.', 403)
        return deNovo(r.motivo === 'credenciais' ? 'E-mail ou senha não conferem.' : r.motivo === 'falta_codigo' ? 'Falta o código do autenticador: informe a senha de novo, com o código.' : 'O código do autenticador não confere.')
      }
      autorizacao = r.autorizacao
      encerrar = r.encerrar
    }
    let pessoa: Pessoa
    try {
      pessoa = await p.entrar(autorizacao)
    } catch (e) {
      const codigo = (e as { codigo?: string }).codigo
      if (codigo === 'EXIGE_MFA') return deNovo('Administrador e Gestor precisam da verificação em duas etapas. Ative em Configurações, na Heild, e volte aqui.', 403)
      if (codigo) return deNovo('Esta conta não pode ligar assistentes: só contas ativas da equipe do escritório.', 403)
      throw e
    } finally {
      await encerrar()
    }
    const comPessoa: PedidoAssinado = { ...f.pedido, pessoa: { escritorio_id: pessoa.escritorio_id, usuario_id: pessoa.usuario_id, aal: pessoa.aal, auth_id: pessoa.auth_id } }
    const tela = await montarConsentimento(cliente, comPessoa, pessoa.perfil)
    if ('recusa' in tela) return recusar(rep, tela.recusa, 'Ainda não está ligado', 403)
    return pagina(rep, 200, tela.html, f.pedido.retorno)
  })

  app.post('/oauth/autorizar/decidir', async (req, rep) => {
    const f = await doFormulario(req)
    const quem = f?.pedido.pessoa
    if (!f || !quem) return recusar(rep, VENCIDO, 'Não dá para continuar', 403)
    const { pedido, form } = f
    const cliente = await acharCliente(req, pedido.client_id)
    // O documento do aplicativo pode ter mudado desde a primeira tela.
    if (!retornoConfere(pedido.retorno, cliente.redirecionamentos)) return recusar(rep, 'O endereço de retorno não é o que este assistente registrou.', 'Assistente não reconhecido')
    const decisoes = form.getAll('decisao')
    if (decisoes.length !== 1 || decisoes[0] !== 'autorizar') return voltar(rep, pedido.retorno, pedido.estado, { error: 'access_denied', error_description: 'A pessoa recusou' })
    const sessao = await p.sessaoDaConexao({ ...quem, origem: { conexao_id: '', aplicativo: '', fornecedor: cliente.fornecedor } })
    if (!sessao) return recusar(rep, 'A sua conta não está ativa.', 'Não dá para continuar', 403)
    const o = await opcoes(cliente, pedido, quem.escritorio_id, sessao.perfil)
    if ('recusa' in o) return recusar(rep, o.recusa, 'Ainda não está ligado', 403)
    // Só o que a tela ofereceu: o que vier a mais no formulário não entra.
    const setores = o.setores.map((s) => s.id).filter((s) => form.getAll('setor').includes(s))
    if (!setores.length) {
      const tela = await montarConsentimento(cliente, pedido, sessao.perfil, 'Escolha pelo menos um setor, ou recuse.')
      return 'recusa' in tela ? recusar(rep, tela.recusa, 'Ainda não está ligado', 403) : pagina(rep, 400, tela.html, pedido.retorno)
    }
    const codigo = await criarCodigo(p, c, { pedido, pessoa: quem, conector: o.conector, escopos: escoposConcedidos(setores, o.propor && form.get('propor') === '1'), endereco: req.ip })
    return voltar(rep, pedido.retorno, pedido.estado, { code: codigo })
  })

  /** O que esta pessoa pode dar a este aplicativo: os setores dela dentro do que ele pediu. */
  async function opcoes(cliente: Cliente, pedido: PedidoAssinado, escritorio_id: string, perfil: Perfil): Promise<{ recusa: string } | { conector: Conector; escritorio: string; setores: { id: string; nome: string }[]; propor: boolean; jaTem: number }> {
    const [estado, conector, nome, linhas, jaTem] = await p.noEscritorio(escritorio_id, perfil.usuario_id, async (tx) => {
      const [e] = await tx`select coalesce(nullif(nome_fantasia, ''), razao_social) as nome from escritorio limit 1`
      const k = await conectorDoPedido(tx, cliente, pedido.retorno)
      const [n] = k ? await tx`select count(*)::int as n from mcp_conexao where usuario_id = ${perfil.usuario_id} and conector_id = ${k.id} and revogado_em is null and expira_em > now()` : []
      return [await escritorioAceita(tx, cliente.fornecedor), k, String(e?.nome ?? ''), await tx`select id, nome_exibido from setor where ativo and arquivado_em is null order by ordem nulls last, nome_exibido`, Number(n?.n ?? 0)] as const
    })
    const quem = fornecedor(cliente.fornecedor)!
    if (estado === 'desligado') return { recusa: 'O seu escritório não ligou a conexão com assistentes de IA. Quem liga é o Administrador, em Configurações.' }
    if (estado === 'fornecedor') return { recusa: `O Administrador do seu escritório ainda não aceitou compartilhar dados com ${quem.empresa} (${quem.nome}).` }
    if (!conector) return { recusa: NAO_LIBERADO }
    const escopo = lerEscopo(pedido.escopo)!
    const ctx: Contexto = { ator: { tipo: 'pessoa', perfil }, origem: 'api_externa' }
    const conhecidos = new Set<string>(SetorEsquema.options)
    const setores = [
      { id: GERAL, nome: 'Cadastro de clientes e itens sem setor' },
      ...linhas.filter((s) => conhecidos.has(String(s.id)) && autorizar(ctx, 'tarefa.listar', { setor_id: String(s.id) }, 'ler').permitido).map((s) => ({ id: String(s.id), nome: String(s.nome_exibido) })),
    ].filter((s) => !escopo.setores || escopo.setores.includes(s.id))
    if (!setores.length) return { recusa: 'O assistente pediu setores que a sua conta não tem.' }
    return { conector, escritorio: nome, setores, propor: escopo.propor, jaTem }
  }

  async function montarConsentimento(cliente: Cliente, pedido: PedidoAssinado, perfil: Perfil, erro?: string): Promise<{ recusa: string } | { html: string }> {
    const o = await opcoes(cliente, pedido, pedido.pessoa!.escritorio_id, perfil)
    if ('recusa' in o) return o
    const f = fornecedor(cliente.fornecedor)!
    const html = paginaDeConsentimento({
      pedido: await assinarPedido(c.segredo, c.emissor, pedido),
      aplicativo: o.conector.nome,
      fornecedor: f.nome,
      empresa: f.empresa,
      origem: cliente.tipo === 'documento' ? new URL(cliente.client_id).hostname : 'registro do aplicativo',
      destino: pedido.retorno,
      local: retornoLocal(pedido.retorno),
      pessoa: perfil.nome,
      escritorio: o.escritorio,
      setores: o.setores,
      propor: o.propor,
      dias: c.conexaoDias,
      jaTem: o.jaTem,
      erro,
    })
    return { html }
  }

  /* ---------- Token e revogação ---------- */

  const comCliente = async (req: FastifyRequest, rep: FastifyReply, fazer: (cliente: Cliente, corpo: Record<string, string>) => Promise<unknown>) => {
    if (p.consumir(`mcp-token:${req.ip}`, 1_200)) return rep.code(429).header('Retry-After', '60').send({ error: 'temporarily_unavailable' })
    try {
      if (!(req.body instanceof URLSearchParams)) throw new ErroDeFormulario('O corpo precisa ser application/x-www-form-urlencoded.')
      const corpo = unicos(req.body)
      const cliente = await autenticarCliente(p.sql, c, documentos, corpo, req.headers.authorization, podeBuscar(req))
      return rep.code(200).header('Pragma', 'no-cache').send(await fazer(cliente, corpo))
    } catch (e) {
      if (e instanceof ErroDeCliente) {
        if (e.codigo === 'temporarily_unavailable') return rep.code(503).header('Retry-After', '60').send({ error: e.codigo })
        if (req.headers.authorization) rep.header('WWW-Authenticate', 'Basic realm="heild"')
        return rep.code(401).send({ error: 'invalid_client', error_description: e.message })
      }
      if (e instanceof ErroDeConcessao) return rep.code(400).send({ error: e.codigo, error_description: e.message })
      if (e instanceof ErroDeFormulario) return rep.code(400).send({ error: e.codigo, error_description: e.message })
      throw e
    }
  }

  app.post('/oauth/token', (req, rep) =>
    comCliente(req, rep, async (cliente, corpo) => {
      if (corpo.grant_type === 'authorization_code') return trocarCodigo(p, c, cliente, corpo)
      if (corpo.grant_type === 'refresh_token') return renovar(p, c, cliente, corpo)
      throw new ErroDeFormulario('Só authorization_code e refresh_token.', 'unsupported_grant_type')
    }),
  )
  app.post('/oauth/revogar', (req, rep) =>
    comCliente(req, rep, async (cliente, corpo) => {
      await revogarPorToken(p, cliente, corpo.token)
      return {}
    }),
  )
}

function lerCookie(req: FastifyRequest, nome: string): string | undefined {
  const valores = (req.headers.cookie ?? '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(`${nome}=`))
    .map((x) => x.slice(nome.length + 1))
  return valores.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(valores[0]) ? valores[0] : undefined
}
