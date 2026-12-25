import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { CHAMADORES, Cofre, GuardaMemoria, KmsLocal, type CredencialPublica } from '@heild/cofre'
import { comEscritorio, conectar, criarProcessos, FornecedorDemonstracao, type ContextoExec, type Sql } from '@heild/processos'
import { esperar, integrante, pessoa, semear, type Semente } from '../../processos/testes/ambiente.ts'
import { AC_TESTE_PEM, gerarA1, servidorHttps, type PedidoRecebido, type RespostaSimulada } from '../../cofre/testes/a1.ts'
import { captura, consulta, definirConector, envio, ErroConector, extensaoConectores, politicasDoCofre, type AlvoCaptura, type DefinicaoConector, type OpcoesExtensaoConectores } from '../src/index.ts'

export const URL_BANCO = process.env.DATABASE_URL!
import { conferirAtoDosTestes } from '../../cofre/testes/ambiente.ts'
export { cartao } from '../../cofre/testes/ambiente.ts'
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
const mtls = [{ forma: 'mtls' as const }]
const bearer = [{ forma: 'bearer' as const }]
const doPago = (caminho: string, metodo: 'GET' | 'POST' = 'GET') => ({ metodo, url: `https://api.pago.teste/${caminho}`, autenticacao: bearer })

export const orgao = definirConector({
  id: 'orgao', nome: 'Órgão de Teste', a_confirmar: null, familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '1', setor: 'fiscal',
  hosts: ['orgao.gov.teste'], credenciais_aceitas: ['a1_cliente'], modo_teste: 'nenhum', risco_mudanca: 'baixo',
  capacidades: {
    documentos: captura({
      nome: 'documentos', nivel: 'A', descricao: 'Documentos', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', pedidos: [{ metodo: 'GET', url: 'https://orgao.gov.teste/docs', consulta: ['de', 'cnpj'], autenticacao: mtls }], cursor_inicial: { n: 0 }, frequencia_segundos: 3600, max_paginas: 3, tempo_ms: 5_000,
      buscar: async (cursor, x) => {
        const r = json(await x.http({ metodo: 'GET', url: `https://orgao.gov.teste/docs?de=${cursor.n as number}&cnpj=${x.cliente!.documento}`, credencial: true }))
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
      nome: 'ciencia', nivel: 'A', descricao: 'Ciência', servico: 'captura', credencial: ['a1_cliente'], pedidos: (['GET', 'POST'] as const).map((metodo) => ({ metodo, url: 'https://orgao.gov.teste/ciencia/{chave}', autenticacao: mtls })), entrada: z.object({ chave: z.string() }).strict(), saida: z.object({ protocolo: z.string() }), chave: (e) => e.chave,
      executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://orgao.gov.teste/ciencia/${e.chave}`, credencial: true })),
      consultar: async (chave, _e, x) => {
        const r = await x.http({ metodo: 'GET', url: `https://orgao.gov.teste/ciencia/${chave}`, credencial: true })
        return r.status === 404 ? null : json(r)
      },
    }),
    espiar: consulta({ nome: 'espiar', nivel: 'A', descricao: 'Sai da lista', servico: 'captura', credencial: null, entrada: z.object({ url: z.string() }).strict(), saida: z.unknown(), executar: async (e, x) => json(await x.http({ metodo: 'GET', url: e.url })) }),
  },
})

/** Fornecedor pago, com chave de API, webhook e envio. */
export const pago = definirConector({
  id: 'pago', nome: 'Fornecedor Pago', a_confirmar: null, familia: 'mercado', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '2', setor: 'contabil',
  hosts: ['api.pago.teste'], credenciais_aceitas: ['token_api'], modo_teste: 'nenhum', risco_mudanca: 'medio', teto_padrao_centavos: 1000, configuracao: z.object({ remetente: z.string().optional() }).strict(),
  capacidades: {
    consultar: consulta({
      nome: 'consultar', nivel: 'A$', descricao: 'Consulta paga', servico: 'consultas', credencial: ['token_api'], pedidos: [doPago('c/{doc}')], custo: { centavos: 100, tabela_ref: 'teste:2026' }, cache_segundos: 86_400, tempo_ms: 3_000,
      entrada: z.object({ doc: z.string().min(1) }).strict(), saida: z.object({ nome: z.string() }), executar: async (e, x) => json(await x.http({ metodo: 'GET', url: `https://api.pago.teste/c/${encodeURIComponent(e.doc)}`, credencial: true })),
    }),
    ritmada: consulta({ nome: 'ritmada', nivel: 'A', descricao: 'Com ritmo', servico: 'consultas', credencial: ['token_api'], pedidos: [doPago('c/r')], ritmo: [{ escopo: 'conexao', maximo: 2, janela_segundos: 60 }], entrada: z.object({}).strict(), saida: z.unknown(), executar: async (_e, x) => json(await x.http({ metodo: 'GET', url: 'https://api.pago.teste/c/r', credencial: true })) }),
    enviar: envio({
      nome: 'enviar', nivel: 'A', descricao: 'Mensagem', servico: 'mensagens', credencial: ['token_api'], pedidos: [doPago('e/{id}', 'POST'), doPago('e/{id}')], tempo_ms: 1_000, entrada: z.object({ id: z.string() }).strict(), saida: z.object({ recibo: z.string() }), chave: (e) => e.id,
      executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://api.pago.teste/e/${x.chave}`, corpo: e.id, credencial: true })),
      // A chave vai na URL: o fornecedor não aceita a mesma duas vezes.
      repetir_e_seguro: true,
      consultar: async (chave, _e, x) => {
        const r = await x.http({ metodo: 'GET', url: `https://api.pago.teste/e/${chave}`, credencial: true })
        return r.status === 404 ? null : json(r)
      },
    }),
    enviar_cego: envio({ nome: 'enviar_cego', nivel: 'A', descricao: 'Mensagem sem consulta', servico: 'mensagens', credencial: ['token_api'], pedidos: [doPago('e/{id}', 'POST'), doPago('e/{id}')], tempo_ms: 1_000, entrada: z.object({ id: z.string() }).strict(), saida: z.object({ recibo: z.string() }), chave: (e) => e.id, executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://api.pago.teste/e/${e.id}`, credencial: true })) }),
    transmitir: envio({ nome: 'transmitir', nivel: 'A', descricao: 'Sem volta', servico: 'transmissao', irreversivel: true, cartao: { ferramenta: 'teste.transmitir' }, credencial: ['token_api'], pedidos: [doPago('e/{id}', 'POST')], entrada: z.object({ id: z.string() }).strict(), saida: z.object({ recibo: z.string() }), chave: (e) => e.id, executar: async (e, x) => json(await x.http({ metodo: 'POST', url: `https://api.pago.teste/e/${e.id}`, credencial: true })) }),
    recebidas: captura({ nome: 'recebidas', nivel: 'A', descricao: 'Recebidas', servico: 'mensagens', credencial: ['token_api'], pedidos: [], por: 'conexao', cursor_inicial: {}, frequencia_segundos: 86_400, buscar: () => Promise.resolve({ itens: [], cursor: {}, ha_mais: false }), processar: () => Promise.resolve({ situacao: 'novo' }) }),
  },
  webhook: {
    capacidade: 'recebidas',
    hmac: { algoritmo: 'sha256', codificacao: 'hex', campo: 'segredo_webhook' },
    verificar: (p, f) => f.hmac({ mensagem: p.corpo, assinatura: p.cabecalhos['x-assinatura'] ?? '' }),
    // Só este fornecedor de mentira põe a hora no corpo; a de verdade vem assinada junto do mesmo jeito.
    assinado_em: (p) => (/"em":(\d+)/.exec(Buffer.from(p.corpo).toString())?.[1] ? new Date(Number(/"em":(\d+)/.exec(Buffer.from(p.corpo).toString())![1])) : p.recebido_em),
    extrair: (p) => (JSON.parse(Buffer.from(p.corpo).toString()) as { id: string }[]).map((m) => ({ id_externo: m.id, tipo: 'mensagem', conteudo: JSON.stringify(m) })),
  },
  testar: {
    servico: 'consultas',
    pedidos: [doPago('c/teste')],
    executar: async (x) => {
      json(await x.http({ metodo: 'GET', url: 'https://api.pago.teste/c/teste', credencial: true }))
      return { detalhe: 'Respondeu.' }
    },
  },
})

const serie = (nome: string, o: object) =>
  consulta({ nome, nivel: 'A', descricao: 'Série pública', servico: 'consultas', credencial: null, cache_segundos: 3600, tempo_ms: 3_000, entrada: z.object({ codigo: z.string().min(1) }).strict(), saida: z.object({ valor: z.string() }), executar: async (e, x) => json(await x.http({ metodo: 'GET', url: `https://dados.fonte.teste/${nome}/${encodeURIComponent(e.codigo)}` })), ...o })

/** Fonte pública: sem credencial, uma resposta para todos os escritórios. */
export const fonte = definirConector({
  id: 'fonte', nome: 'Fonte Aberta', a_confirmar: null, familia: 'governo_federal', escopo: 'global', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '1', setor: 'fiscal',
  hosts: ['dados.fonte.teste'], credenciais_aceitas: [], modo_teste: 'nenhum', risco_mudanca: 'baixo', teto_padrao_centavos: 250,
  capacidades: {
    serie: serie('serie', { dado_vencido: { ate_segundos: 86_400 } }),
    do_dia: serie('do_dia', {}),
    ritmada: serie('ritmada', { dado_vencido: { ate_segundos: 86_400 }, ritmo: [{ escopo: 'fonte', maximo: 2, janela_segundos: 60 }] }),
    paga: serie('paga', { nivel: 'A$', custo: { centavos: 100, tabela_ref: 'fonte:2026' } }),
  },
})

/**
 * Órgão de fila única, com número por número (como a distribuição da NF-e): `/fila` devolve o próximo
 * trecho, `/numero/{n}` devolve um só. A recusa 425 diz em que número a fila está.
 */
export const fila_unica = definirConector({
  id: 'fila', nome: 'Fila Única', a_confirmar: null, familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1', versao_api_externa: '1', setor: 'fiscal',
  hosts: ['fila.gov.teste'], credenciais_aceitas: ['a1_cliente'], modo_teste: 'nenhum', risco_mudanca: 'baixo',
  capacidades: {
    leitura: captura({
      nome: 'leitura', nivel: 'A', descricao: 'Leitura', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', fila_unica: true, cursor_inicial: { n: 0 }, frequencia_segundos: 3600, tempo_ms: 1_000,
      pedidos: [{ metodo: 'GET', url: 'https://fila.gov.teste/fila', consulta: ['de'], autenticacao: mtls }, { metodo: 'GET', url: 'https://fila.gov.teste/numero/{n}', autenticacao: mtls }],
      buscar: async (cursor, x) => {
        const de = cursor.n as number
        const r = await x.http({ metodo: 'GET', url: `https://fila.gov.teste/fila?de=${de}`, credencial: true })
        const v = JSON.parse(Buffer.from(r.corpo).toString()) as { docs: number[]; ultimo: number }
        if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', 'Consumo indevido.', { codigo_externo: '656', tentar_de_novo_em: new Date(x.agora().getTime() + 3_600_000), ...(v.ultimo > de ? { andou: { cursor: { n: v.ultimo }, de: de + 1, ate: v.ultimo } } : {}) })
        return { itens: v.docs.map((n) => ({ id_externo: String(n), tipo: 'doc', conteudo: `doc ${n}` })), cursor: { n: v.ultimo }, ha_mais: false }
      },
      preencher: {
        maximo_por_hora: 18,
        buscar: async (n, x) => {
          const r = await x.http({ metodo: 'GET', url: `https://fila.gov.teste/numero/${n}`, credencial: true })
          if (r.status === 429) throw new ErroConector('LIMITE_EXTERNO', 'Consumo indevido.', { codigo_externo: '656', tentar_de_novo_em: new Date(x.agora().getTime() + 3_600_000) })
          if (r.status === 503) throw new ErroConector('INDISPONIVEL', 'Fora do ar.')
          return r.status === 404 ? null : { id_externo: String(n), tipo: 'doc', conteudo: `doc ${n}` }
        },
      },
      processar: () => Promise.resolve({ situacao: 'novo' }),
    }),
  },
})

/** Conector sem fonte oficial do formato: nasce desligado. */
export const incerto = definirConector({ ...orgao, id: 'incerto', nome: 'Órgão Incerto', a_confirmar: 'O formato da resposta não está publicado.' })

export const SEGREDO_WEBHOOK = 'segredo-do-webhook-de-teste'
export const assinar = (corpo: string) => createHmac('sha256', SEGREDO_WEBHOOK).update(corpo).digest('hex')

/** O mundo de fora, que cada teste muda: `responder` decide a resposta de cada pedido. */
export async function mundo() {
  const estado = { responder: (_p: PedidoRecebido): RespostaSimulada => ({ status: 500 }) }
  const hosts = [...orgao.hosts, ...fila_unica.hosts, ...pago.hosts, ...fonte.hosts]
  const orgaoSrv = await servidorHttps([...orgao.hosts, ...fila_unica.hosts], (p) => estado.responder(p), { mtls: true })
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
export async function montar(m: Mundo, o: { workers?: boolean; conectores?: DefinicaoConector[]; confirmados?: string[] | 'todos' } = {}) {
  /** Troca a conferência do motor por uma do teste. */
  const ato: { conferir?: OpcoesExtensaoConectores['conferir_ato'] } = {}
  const relogio = { adiantado: 0, agora: () => new Date(Date.now() + relogio.adiantado), passar: (segundos: number) => void (relogio.adiantado += segundos * 1000) }
  const conectores = o.conectores ?? [orgao, pago, fonte]
  const sql = conectar(URL_BANCO, 12)
  let cofre: Cofre | null = null
  const ext = extensaoConectores({ conectores, confirmados: o.confirmados ?? 'todos', sem_agenda: true, agora: relogio.agora, rede: m.rede, conferir_ato: (tx, c) => (ato.conferir ?? conferirAtoDosTestes(() => p.motor))(tx, c), cofre: { usar: (p) => cofre!.usar(p, CHAMADORES.worker) as never, confirmar: (p) => cofre!.confirmar(p, CHAMADORES.worker) } })
  const p = await criarProcessos({ url: URL_BANCO, sql, fornecedor: new FornecedorDemonstracao(), extensoes: [ext], conectores: ext.paraOMotor })
  cofre = new Cofre({ sql, eventos: p.eventos, kms: new KmsLocal(), guarda: new GuardaMemoria(), politicas: politicasDoCofre(conectores), confirmados: o.confirmados === undefined || o.confirmados === 'todos' ? 'todos' : new Set(o.confirmados), autoridades: [AC_TESTE_PEM], chaves_do_selo: 'dispensado', agora: relogio.agora, rede: m.rede })
  // Os outros arquivos não têm worker e deixam eventos na fila: aqui ela começa vazia.
  if (o.workers) await sql`delete from pgboss.job`
  if (o.workers) await p.iniciarWorkers({ intervalo: 0.5 })
  return { ...p, c: ext.conectores, cofre, relogio, ato, parar: async () => (await p.parar({ fecharSql: false }), await sql.end()) }
}
export type Ambiente = Awaited<ReturnType<typeof montar>>

export async function comA1(a: Ambiente, s: Semente, admin: ContextoExec, o: { cliente_id?: string; cnpj?: string; ate?: Date; ligar?: boolean; outro_sistema?: 'nao' | 'sim' | 'nao_sei' } = {}): Promise<CredencialPublica> {
  const cliente_id = o.cliente_id ?? s.cliente
  const a1 = gerarA1({ cnpj: o.cnpj ?? s.cnpj, ate: o.ate })
  const d = await a.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id, pfx: a1.pfx, senha: a1.senha })
  const c = await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['captura'], termo_versao: 'v1', ...(o.outro_sistema ? { outro_sistema: o.outro_sistema } : {}) })
  if (o.ligar !== false) await a.c.ligarPelaCredencial(s.esc, c.id)
  return c
}

export async function comPago(a: Ambiente, s: Semente, admin: ContextoExec) {
  const d = await a.cofre.depositar(admin, { tipo: 'token_api', destino: 'pago', campos: { token: `tok-${s.esc}`, segredo_webhook: SEGREDO_WEBHOOK } })
  await a.c.credenciais.vincular(admin, { credencial_id: d.id, servicos_autorizados: ['consultas', 'mensagens', 'transmissao'], termo_versao: 'v1' })
  const h = (await a.c.habilitar(admin, { conector: 'pago', ambiente: 'producao', aceita_termo: true })) as unknown as { id: string; webhook: string }
  await a.sql`update conexao set situacao = 'ativa' where id = ${h.id}`
  return h
}

export async function alvoDe(sql: Sql, s: Semente, cliente_id = s.cliente, capacidade = 'documentos'): Promise<AlvoCaptura> {
  const [k] = await sql`select escritorio_id, conexao_id, capacidade, alvo from conexao_cursor where escritorio_id = ${s.esc} and alvo = ${cliente_id} and capacidade = ${capacidade} limit 1`
  return { ...(k as unknown as AlvoCaptura) }
}
export const cursor = async (sql: Sql, a: AlvoCaptura) => (await sql`select * from conexao_cursor where escritorio_id = ${a.escritorio_id} and conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`)[0]!
export const doBanco = <T>(sql: Sql, esc: string, f: Parameters<typeof comEscritorio<T>>[2]) => comEscritorio(sql, esc, f)
