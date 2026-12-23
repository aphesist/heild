import type { FastifyInstance } from 'fastify'
import { autorizar, comBanco, registrarEvento, type Contexto, type Registro } from '@heild/dominio'
import { configuracaoDoAmbiente, montarMcpAberto, type Buscador, type Configuracao, type Portas, type SessaoExterna } from '@heild/mcp-aberto'
import { procedimentosDosIntegrantes } from '@heild/integrantes'
import { autorizarFerramenta } from '@heild/processos'
import { abrirSessao, emitirToken, verificarToken, type ClaimsToken, type Sessao } from './auth/sessao.ts'
import { noEscritorio, type Sql } from './banco/pg.ts'
import { config } from './config.ts'
import { recusarPorSeguranca, recusarPropostas, SISTEMA } from './executor/aprovacao.ts'
import { BancoServidor } from './executor/banco-servidor.ts'
import { gravarEventos } from './executor/cadeia.ts'
import { ErroApi } from './executor/erro.ts'
import { ler } from './executor/leitura.ts'
import { propor } from './executor/proposta.ts'
import { consumir } from './limites.ts'
import type { RegistroLeituras } from './leituras.ts'

/**
 * O encaixe do MCP aberto (`pacotes/mcp-aberto`) na API: a mesma sessão, leitura e executor da
 * tela, entregues ao pacote por portas. Nenhuma delas executa uma escrita.
 */
export interface OpcoesMcpAberto {
  configuracao?: Partial<Configuracao>
  /** Testes: de onde vem o documento de metadados do aplicativo. */
  buscar?: Buscador
}

/** As credenciais de uma chamada do MCP: o nível do login é o da conexão, nunca um presumido. */
export const claimsDe = (s: SessaoExterna): ClaimsToken => ({ sub: s.usuario_id, escritorio_id: s.escritorio_id, tipo: 'equipe', aal: s.aal, sid: `mcp:${s.origem.conexao_id}` })

export function ligarMcpAberto(app: FastifyInstance, sql: Sql, leituras: RegistroLeituras, o: OpcoesMcpAberto = {}): void {
  const base = configuracaoDoAmbiente({ demonstracao: config.demonstracao, foraDoLocal: config.foraDoLocal, porta: config.porta, supabaseUrl: config.supabaseUrl, proxiesDeclarados: config.proxiesDeclarados })
  if (!base) return void app.log.warn('MCP aberto fora do ar: precisa de HEILD_MCP_SEGREDO e, fora da demonstração, de HEILD_MCP_URL_PUBLICA e HEILD_PROXIES_CONFIAVEIS (a lista, ou "nenhum").')

  const comoSessao = (s: SessaoExterna): Sessao => ({ claims: claimsDe(s), perfil: s.perfil, ctx: s.ctx })

  const portas: Portas = {
    sql: sql as never,
    noEscritorio: (escritorio_id, quem, fazer) => noEscritorio(sql, { sub: quem, escritorio_id }, (tx) => fazer(tx as never)),
    async entrar(autorizacao) {
      const claims = await verificarToken(autorizacao)
      if (claims.tipo !== 'equipe') throw new ErroApi('NEGADO', { mensagem: 'Só a equipe do escritório usa o MCP aberto.' })
      const s = await abrirSessao(sql, claims)
      return { escritorio_id: claims.escritorio_id, usuario_id: claims.sub, perfil: s.perfil!, aal: claims.aal ?? 'aal1', auth_id: claims.auth_sub ?? null, sid: claims.sid }
    },
    async sessaoDaConexao(c) {
      // O papel pode ter mudado desde o consentimento: o segundo fator é conferido com o perfil de agora.
      const claims: ClaimsToken = { sub: c.usuario_id, escritorio_id: c.escritorio_id, tipo: 'equipe', aal: c.aal, sid: `mcp:${c.origem.conexao_id}`, ...(c.auth_id ? { auth_sub: c.auth_id } : {}) }
      try {
        const s = await abrirSessao(sql, claims)
        const ctx: Contexto = { ator: { tipo: 'pessoa', perfil: s.perfil! }, origem: 'api_externa' }
        return { escritorio_id: c.escritorio_id, usuario_id: c.usuario_id, perfil: s.perfil!, aal: c.aal, ctx, origem: c.origem }
      } catch (e) {
        if (e instanceof ErroApi && e.status !== 500) return null
        throw e
      }
    },
    async ler(s, f, entrada, recorte) {
      const sessao = comoSessao(s)
      const r = await ler(sql, sessao, f, entrada, recorte)
      if (r.status === 200) {
        const dados = (r.corpo as { dados?: { id?: string; linhas?: { id?: string }[] } }).dados
        const ids = dados?.linhas ? dados.linhas.map((l) => String(l.id)) : dados?.id ? [String(dados.id)] : []
        const filtros = Object.fromEntries(Object.entries(entrada).filter(([k]) => k !== 'cursor' && k !== 'visao' && k !== 'limite'))
        leituras.registrar(sessao, { ferramenta: f.nome, tabela: f.tabela, ids, quantidade: ids.length, filtros })
      }
      return r
    },
    podePedir(s, ferramenta, setor) {
      // Processo não está no catálogo das telas: vale a ferramenta que a operação dele confere ao iniciar.
      const processo = procedimentosDosIntegrantes.find((x) => x.operacao === ferramenta)
      if (processo) return processo.setor === setor && autorizarFerramenta(s.ctx, processo.ferramenta, { setor_id: processo.setor }).permitido
      return autorizar(s.ctx, ferramenta, setor ? { setor_id: setor } : {}).permitido
    },
    recusarPropostas: (tx, u, conexao_id, comentario) =>
      recusarPropostas(tx as never, { claims: { sub: u.usuario_id, escritorio_id: u.escritorio_id, tipo: 'equipe', aal: u.aal, sid: u.sid }, perfil: u.perfil, ctx: { ator: { tipo: 'pessoa', perfil: u.perfil }, origem: 'tela' } }, conexao_id, comentario),
    recusarPorSeguranca: (tx, escritorio_id, conexao_id, comentario) => recusarPorSeguranca(tx as never, escritorio_id, conexao_id, comentario),
    propor: (s, p) => propor(sql, comoSessao(s), s, p),
    async evento(tx, p, e) {
      const bs = new BancoServidor(p.escritorio_id)
      const ctx: Contexto = { ator: p.perfil ? { tipo: 'pessoa', perfil: p.perfil } : SISTEMA, origem: p.origem }
      comBanco(bs, () => bs.transacao((t) => registrarEvento(t, ctx, { nome: e.nome, ferramenta: 'escritorio.configurar', texto: e.texto, resultado_ref: e.ref, visivel_na_linha_do_tempo: !!e.visivel })))
      const linhas = bs.escritas.filter((x) => x.tabela === 'evento' && x.linha).map((x) => x.linha!) as Registro[]
      await gravarEventos(tx as never, p.escritorio_id, linhas, { sessao_auth_id: p.sessao, idempotencia_chave: null })
    },
    async avisarConexao(tx, a) {
      const quando = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
      await tx`insert into notificacao (escritorio_id, destinatario_tipo, destinatario_ids, categoria, prioridade, titulo, corpo, acao, publicada_por_tipo, quando)
        select ${a.escritorio_id}, 'usuario', array_agg(id order by id), 'sistema', 'alta', ${a.titulo}, ${a.corpo}, jsonb_build_object('modulo', 'config', 'aba', 'conectores', 'conexao_mcp', ${a.conexao_id}::text), 'sistema', ${quando}
        from usuario where situacao = 'ativo' and (id = ${a.usuario_id} or papel = 'administrador')`
    },
    consumir: (chave, porMinuto) => consumir(chave, { porMinuto }),
    erro: (codigo, x) => new ErroApi(codigo, x),
    tokenDeDemonstracao: config.demonstracao
      ? async (escritorio_id, usuario_id) => {
          if (!escritorio_id || !usuario_id) return null
          const [u] = await noEscritorio(sql, { sub: 'demonstracao', escritorio_id }, (tx) => tx`select id from usuario where id = ${usuario_id} and situacao = 'ativo'`)
          return u ? (await emitirToken({ sub: String(u.id), escritorio_id, tipo: 'equipe' })).token : null
        }
      : null,
  }
  montarMcpAberto(app, portas, { ...base, ...o.configuracao }, { buscar: o.buscar })
}
