import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { Cofre, GuardaMemoria, KmsLocal, type CredencialPublica } from '@heild/cofre'
import { comEscritorio, conectar, criarProcessos, FornecedorDemonstracao, type ContextoExec, type Sql } from '@heild/processos'
import { esperar, integrante, pessoa, semear, type Semente } from '../../processos/testes/ambiente.ts'
import { AC_TESTE_PEM, gerarA1, servidorHttps, type PedidoRecebido, type RespostaSimulada } from '../../cofre/testes/a1.ts'
import { captura, consulta, definirConector, envio, ErroConector, extensaoConectores, politicasDoCofre, type AlvoCaptura, type DefinicaoConector } from '../src/index.ts'

export const URL_BANCO = process.env.DATABASE_URL!
export { esperar, gerarA1, integrante, pessoa, semear, type Semente }

const json = (r: { status: number; corpo: Uint8Array }) => {
  if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', 'Muitas consultas.', { codigo_externo: '429' })
  if (r.status === 401) throw new ErroConector('CREDENCIAL', 'O órgão recusou a credencial.', { codigo_externo: '401' })
  if (r.status === 422) throw new ErroConector('RECUSADO', 'O fornecedor recusou.', { codigo_externo: '422' })
  if (r.status === 404) throw new ErroConector('NAO_ENCONTRADO', 'Isto não existe na fonte.', { codigo_externo: '404' })
  if (r.status === 425) throw new ErroConector('DADO_NAO_PUBLICADO', 'O período ainda não saiu.', { codigo_externo: '425' })
  if (r.status !== 200) throw new ErroConector('INDISPONIVEL', 'Fora do ar.', { codigo_externo: String(r.status) })
  return JSON.parse(Buffer.from(r.corpo).toString()) as any
}

/** Governo de mentira: captura por cliente com A1, uma página por chamada. */
export const orgao = definirConector({
  id: 'orgao', nome: 'Órgão de Teste', familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '1', setor: 'fiscal',
  hosts: ['orgao.gov.teste'], credenciais_aceitas: ['a1_cliente'], modo_teste: 'nenhum', risco_mudanca: 'baixo',
  capacidades: {
    documentos: captura({
      nome: 'documentos', nivel: 'A', descricao: 'Documentos', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', cursor_inicial: { n: 0 }, frequencia_segundos: 3600, max_paginas: 3, tempo_ms: 5_000,
      buscar: async (cursor, x) => {
        const r = json(await x.http({ metodo: 'GET', url: `https://orgao.gov.teste/docs?de=${cursor.n as number}&cnpj=${x.cliente!.documento}`, autenticacao: [{ forma: 'mtls' }] }))
        const v = z.object({ docs: z.array(z.object({ n: z.number(), corpo: z.string() })), ultimo: z.number(), ha_mais: z.boolean(), espera: z.number().optional() }).parse(r)
        return { itens: v.docs.map((d) => ({ id_externo: String(d.n), tipo: 'doc', conteudo: d.corpo })), cursor: { n: v.ultimo }, ha_mais: v.ha_mais, ...(v.espera ? { proxima_em: new Date(x.agora().getTime() + v.espera * 1000) } : {}) }
      },
      processar: async (item, f) => {
        const t = item.conteudo.toString()
        if (t === 'quebra') throw new Error('não deu')
        if (t === 'invalido') throw new ErroConector('ESQUEMA_EXTERNO', 'Documento fora do formato.')
        await f.evento({ nome: 'teste.documento', texto: t, cliente_id: item.cliente_id, visivel: false })
        if (t === 'pede') await f.pedir({ capacidade: 'ciencia', entrada: { chave: item.id_externo } })
        return { situacao: t === 'igual' ? 'duplicado' : 'novo', ref: `ref-${item.id_externo}` }
      },
      aoConcluirLote: async (r, f) => {
        await f.evento({ nome: 'teste.lote', texto: `${r.resultados.length} documentos`, cliente_id: r.cliente_id })
      },
    }),
    ciencia: envio({
      nome: 'ciencia', nivel: 'A', descricao: 'Ciência', servico: 'captura', credencial: ['a1_cliente'], entrada: z.object({ chave: z.string() }).strict(), saida: z.object({ protocolo: z.string() }), chave: (e) => e.chave,
      executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://orgao.gov.teste/ciencia/${e.chave}`, autenticacao: [{ forma: 'mtls' }] })),
      consultar: async (chave, _e, x) => {
        const r = await x.http({ metodo: 'GET', url: `https://orgao.gov.teste/ciencia/${chave}`, autenticacao: [{ forma: 'mtls' }] })
        return r.status === 404 ? null : json(r)
      },
    }),
    espiar: consulta({ nome: 'espiar', nivel: 'A', descricao: 'Sai da lista', servico: 'captura', credencial: null, entrada: z.object({ url: z.string() }).strict(), saida: z.unknown(), executar: async (e, x) => json(await x.http({ metodo: 'GET', url: e.url })) }),
  },
})

/** Fornecedor pago, com chave de API, webhook e envio. */
export const pago = definirConector({
  id: 'pago', nome: 'Fornecedor Pago', familia: 'mercado', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '2', setor: 'contabil',
  hosts: ['api.pago.teste'], credenciais_aceitas: ['token_api'], modo_teste: 'nenhum', risco_mudanca: 'medio', teto_padrao_centavos: 1000, configuracao: z.object({ remetente: z.string().optional() }).strict(),
  capacidades: {
    consultar: consulta({
      nome: 'consultar', nivel: 'A$', descricao: 'Consulta paga', servico: 'consultas', credencial: ['token_api'], custo: { centavos: 100, tabela_ref: 'teste:2026' }, cache_segundos: 86_400, tempo_ms: 3_000,
      entrada: z.object({ doc: z.string().min(1) }).strict(), saida: z.object({ nome: z.string() }), executar: async (e, x) => json(await x.http({ metodo: 'GET', url: `https://api.pago.teste/c/${encodeURIComponent(e.doc)}`, autenticacao: [{ forma: 'bearer' }] })),
    }),
    ritmada: consulta({ nome: 'ritmada', nivel: 'A', descricao: 'Com ritmo', servico: 'consultas', credencial: ['token_api'], ritmo: [{ escopo: 'conexao', maximo: 2, janela_segundos: 60 }], entrada: z.object({}).strict(), saida: z.unknown(), executar: async (_e, x) => json(await x.http({ metodo: 'GET', url: 'https://api.pago.teste/c/r', autenticacao: [{ forma: 'bearer' }] })) }),
    enviar: envio({
      nome: 'enviar', nivel: 'A', descricao: 'Mensagem', servico: 'mensagens', credencial: ['token_api'], tempo_ms: 1_000, entrada: z.object({ id: z.string() }).strict(), saida: z.object({ recibo: z.string() }), chave: (e) => e.id,
      executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://api.pago.teste/e/${x.chave}`, corpo: e.id, autenticacao: [{ forma: 'bearer' }] })),
      consultar: async (chave, _e, x) => {
        const r = await x.http({ metodo: 'GET', url: `https://api.pago.teste/e/${chave}`, autenticacao: [{ forma: 'bearer' }] })
        return r.status === 404 ? null : json(r)
      },
    }),
    enviar_cego: envio({ nome: 'enviar_cego', nivel: 'A', descricao: 'Mensagem sem consulta', servico: 'mensagens', credencial: ['token_api'], tempo_ms: 1_000, entrada: z.object({ id: z.string() }).strict(), saida: z.object({ recibo: z.string() }), chave: (e) => e.id, executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://api.pago.teste/e/${e.id}`, autenticacao: [{ forma: 'bearer' }] })) }),
    transmitir: envio({ nome: 'transmitir', nivel: 'A', descricao: 'Sem volta', servico: 'transmissao', irreversivel: true, credencial: ['token_api'], entrada: z.object({ id: z.string() }).strict(), saida: z.object({ recibo: z.string() }), chave: (e) => e.id, executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://api.pago.teste/e/${e.id}`, autenticacao: [{ forma: 'bearer' }] })) }),
    recebidas: captura({ nome: 'recebidas', nivel: 'A', descricao: 'Recebidas', servico: 'mensagens', credencial: ['token_api'], por: 'conexao', cursor_inicial: {}, frequencia_segundos: 86_400, buscar: () => Promise.resolve({ itens: [], cursor: {}, ha_mais: false }), processar: () => Promise.resolve({ situacao: 'novo' }) }),
  },
  webhook: {
    capacidade: 'recebidas',
    verificar: (p, f) => f.hmac({ algoritmo: 'sha256', mensagem: p.corpo, assinatura: p.cabecalhos['x-assinatura'] ?? '', codificacao: 'hex', campo: 'segredo_webhook' }),
    extrair: (p) => (JSON.parse(Buffer.from(p.corpo).toString()) as { id: string }[]).map((m) => ({ id_externo: m.id, tipo: 'mensagem', conteudo: JSON.stringify(m) })),
  },
  testar: async (x) => {
    json(await x.http({ metodo: 'GET', url: 'https://api.pago.teste/c/teste', autenticacao: [{ forma: 'bearer' }] }))
    return { detalhe: 'Respondeu.' }
  },
})

const serie = (nome: string, o: object) =>
  consulta({ nome, nivel: 'A', descricao: 'Série pública', servico: 'consultas', credencial: null, cache_segundos: 3600, tempo_ms: 3_000, entrada: z.object({ codigo: z.string().min(1) }).strict(), saida: z.object({ valor: z.string() }), executar: async (e, x) => json(await x.http({ metodo: 'GET', url: `https://dados.fonte.teste/${nome}/${encodeURIComponent(e.codigo)}` })), ...o })

/** Fonte pública: sem credencial, uma resposta para todos os escritórios. */
export const fonte = definirConector({
  id: 'fonte', nome: 'Fonte Aberta', familia: 'governo_federal', escopo: 'global', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '1', setor: 'fiscal',
  hosts: ['dados.fonte.teste'], credenciais_aceitas: [], modo_teste: 'nenhum', risco_mudanca: 'baixo', teto_padrao_centavos: 250,
  capacidades: {
    serie: serie('serie', { dado_vencido: { ate_segundos: 86_400 } }),
    do_dia: serie('do_dia', {}),
    ritmada: serie('ritmada', { dado_vencido: { ate_segundos: 86_400 }, ritmo: [{ escopo: 'fonte', maximo: 2, janela_segundos: 60 }] }),
    paga: serie('paga', { nivel: 'A$', custo: { centavos: 100, tabela_ref: 'fonte:2026' } }),
  },
})

export const SEGREDO_WEBHOOK = 'segredo-do-webhook-de-teste'
export const assinar = (corpo: string) => createHmac('sha256', SEGREDO_WEBHOOK).update(corpo).digest('hex')

/** O mundo de fora, que cada teste muda: `responder` decide a resposta de cada pedido. */
export async function mundo() {
  const estado = { responder: (_p: PedidoRecebido): RespostaSimulada => ({ status: 500 }) }
  const hosts = [...orgao.hosts, ...pago.hosts, ...fonte.hosts]
  const orgaoSrv = await servidorHttps(orgao.hosts, (p) => estado.responder(p), { mtls: true })
  const pagoSrv = await servidorHttps([...pago.hosts, ...fonte.hosts], (p) => estado.responder(p))
  return {
    estado,
    hosts,
    /** Pedidos que chegaram lá, na ordem. */
    pedidos: () => [...orgaoSrv.recebidos, ...pagoSrv.recebidos],
    limpar: () => void (orgaoSrv.recebidos.length = pagoSrv.recebidos.length = 0),
    rede: { ca: [AC_TESTE_PEM], resolver: (h: string) => orgaoSrv.resolver(h) ?? pagoSrv.resolver(h) },
    fechar: () => Promise.all([orgaoSrv.fechar(), pagoSrv.fechar()]),
  }
}
export type Mundo = Awaited<ReturnType<typeof mundo>>
export const respostaJson = (corpo: unknown, o: Partial<RespostaSimulada> = {}): RespostaSimulada => ({ corpo: JSON.stringify(corpo), ...o })

/** O worker inteiro sobre o banco de teste, com relógio que o teste adianta. */
export async function montar(m: Mundo, o: { workers?: boolean; conectores?: DefinicaoConector[] } = {}) {
  const relogio = { adiantado: 0, agora: () => new Date(Date.now() + relogio.adiantado), passar: (segundos: number) => void (relogio.adiantado += segundos * 1000) }
  const conectores = o.conectores ?? [orgao, pago, fonte]
  const sql = conectar(URL_BANCO, 12)
  let cofre: Cofre | null = null
  const ext = extensaoConectores({ conectores, sem_agenda: true, agora: relogio.agora, rede: m.rede, cofre: { usar: (p) => cofre!.usar(p) as never } })
  const p = await criarProcessos({ url: URL_BANCO, sql, fornecedor: new FornecedorDemonstracao(), extensoes: [ext], conectores: ext.paraOMotor })
  cofre = new Cofre({ sql, eventos: p.eventos, kms: new KmsLocal(), guarda: new GuardaMemoria(), politicas: politicasDoCofre(conectores), agora: relogio.agora, rede: m.rede })
  // Os outros arquivos não têm worker e deixam eventos na fila: aqui ela começa vazia.
  if (o.workers) await sql`delete from pgboss.job`
  if (o.workers) await p.iniciarWorkers({ intervalo: 0.5 })
  return { ...p, c: ext.conectores, cofre, relogio, parar: async () => (await p.parar({ fecharSql: false }), await sql.end()) }
}
export type Ambiente = Awaited<ReturnType<typeof montar>>

export async function comA1(a: Ambiente, s: Semente, admin: ContextoExec, o: { cliente_id?: string; cnpj?: string; ate?: Date; ligar?: boolean } = {}): Promise<CredencialPublica> {
  const cliente_id = o.cliente_id ?? s.cliente
  const a1 = gerarA1({ cnpj: o.cnpj ?? s.cnpj, ate: o.ate })
  const d = await a.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id, pfx: a1.pfx, senha: a1.senha })
  const c = await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['captura'], termo_versao: 'v1' })
  if (o.ligar !== false) await a.c.ligarPelaCredencial(s.esc, c.id)
  return c
}

export async function comPago(a: Ambiente, s: Semente, admin: ContextoExec) {
  const d = await a.cofre.depositar(admin, { tipo: 'token_api', destino: 'pago', campos: { token: `tok-${s.esc}`, segredo_webhook: SEGREDO_WEBHOOK } })
  await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['consultas', 'mensagens', 'transmissao'], termo_versao: 'v1' })
  const h = (await a.c.habilitar(admin, { conector: 'pago', aceita_termo: true })) as unknown as { id: string; webhook: string }
  await a.sql`update conexao set situacao = 'ativa' where id = ${h.id}`
  return h
}

export async function alvoDe(sql: Sql, s: Semente, cliente_id = s.cliente): Promise<AlvoCaptura> {
  const [k] = await sql`select escritorio_id, conexao_id, capacidade, alvo from conexao_cursor where escritorio_id = ${s.esc} and alvo = ${cliente_id} and capacidade = 'documentos'`
  return { ...(k as unknown as AlvoCaptura) }
}
export const cursor = async (sql: Sql, a: AlvoCaptura) => (await sql`select * from conexao_cursor where escritorio_id = ${a.escritorio_id} and conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`)[0]!
export const doBanco = <T>(sql: Sql, esc: string, f: Parameters<typeof comEscritorio<T>>[2]) => comEscritorio(sql, esc, f)
