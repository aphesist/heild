import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TABELAS_INTERNAS } from '@heild/arquivos'
import { config } from '../src/config.ts'
import { marcaDaLinha } from '../src/executor/sincronizar.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, sha, type Mundo } from './e2-ajuda.ts'

/** Vazamento entre escritórios e entre clientes: documentos, índice, URLs, contas e as portas genéricas. */
let m: Mundo
let andrade: string
let horizonte: string
let colaborador: string
let doc: string
let guiaC3: string
const login: Record<string, { token: string; login_id: string }> = {}
const alvo = { tarefa: '', link: '', raiz: '', envio: '', conversa: '', servico: '' }
const get = (t: string, url: string) => m.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${t}` } })
async function documento(token: string, esc: string, cliente_id: string, nome = 'das-10-2026.pdf') {
  const e = await enviar(m, token, nome, { cliente_id })
  const r = await ferramenta(m.app, token, 'documento.registrar', { envio_id: e.envio_id, tipo: 'guia' })
  const id = r.corpo.dados.documento_id as string
  await esperar(async () => (await banco()`select leitura_estado, estado from documento_arquivo where escritorio_id = ${esc} and id = ${id}`)[0]!, (x) => x.leitura_estado !== 'pendente' && x.estado === 'disponivel')
  return id
}

beforeAll(async () => {
  m = await montarMundo()
  andrade = await entrar(m.app, { escritorio_id: 'esc-andrade', papel: 'administrador' })
  horizonte = await entrar(m.app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
  colaborador = await entrar(m.app, { escritorio_id: 'esc-andrade', usuario_id: 'u7' })
  await mkdir(path.join(m.pasta, 'esc-andrade', 'V'), { recursive: true })
  alvo.raiz = (await ferramenta(m.app, andrade, 'armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor', raizes: [{ localizacao: 'V' }] })).corpo.dados.raizes[0]
  doc = await documento(andrade, 'esc-andrade', 'c2')
  guiaC3 = await documento(andrade, 'esc-andrade', 'c3')
  login.c2 = await convidarEAceitar(m, andrade, { cliente_id: 'c2', nome: 'Vera Fictícia', email: 'vera@exemplo.test', papel: 'socio' })
  login.c3 = await convidarEAceitar(m, andrade, { cliente_id: 'c3', nome: 'Tito Fictício', email: 'tito@exemplo.test', papel: 'socio' })
  login.h = await convidarEAceitar(m, horizonte, { cliente_id: 'h-c1', nome: 'Hugo Fictício', email: 'hugo@exemplo.test', papel: 'socio' })
  alvo.envio = (await enviar(m, login.c2.token, 'extrato.ofx')).envio_id
  alvo.link = (await ferramenta(m.app, login.c2.token, 'documento.compartilhar', { documento_ids: [doc], destinatario_nome: 'Banco' })).corpo.dados.link_id
  const [t] = await banco()`select id from tarefa where escritorio_id = 'esc-andrade' and cliente_id = 'c2' and arquivado_em is null order by id limit 1`
  alvo.tarefa = t.id
  await banco()`update tarefa set status = 'aguardando_cliente', setor_id = 'contabil', aguardando_detalhe = ${banco().json({ itens: ['Extrato'] })} where escritorio_id = 'esc-andrade' and id = ${t.id}`
  alvo.conversa = (await ferramenta(m.app, login.c2.token, 'conversa.escrever_no_app', { corpo: 'Oi' })).corpo.dados.conversa_id
  expect(alvo.link && alvo.envio && alvo.conversa && alvo.raiz).toBeTruthy()
})
afterAll(() => m?.parar())

/** Toda ferramenta da E2 que recebe id, com o id de c2 da Andrade. */
const comIdAlheio = (): [string, Record<string, unknown>][] => [
  ['documento.obter_link', { documento_id: doc }], ['documento.obter_link', { documento_id: doc, baixar: true }], ['documento.obter', { documento_id: doc, texto: true }], ['documento.listar_entregas', { documento_id: doc }],
  ['documento.atualizar', { documento_id: doc, nome_arquivo: 'x.pdf' }], ['documento.classificar', { documento_id: doc, tipo: 'guia' }], ['documento.mover', { documento_id: doc, pasta: 'Interno' }], ['documento.arquivar', { documento_id: doc, motivo: 'teste de acesso' }],
  ['documento.forcar_visibilidade', { documento_id: doc, visivel: true, motivo: 'teste de acesso' }], ['documento.confirmar_origem', { documento_id: doc, cliente_id: null }], ['documento.registrar_entrega', { documento_id: doc, acao: 'visto' }], ['documento.enviar_cliente', { documento_id: doc }],
  ['documento.assinar_ciencia', { documento_id: doc }], ['documento.recusar_ciencia', { documento_id: doc, motivo: 'teste de acesso' }], ['documento.enviar_para_mim', { documento_ids: [doc] }], ['documento.compartilhar', { documento_ids: [doc], destinatario_nome: 'Alguém' }], ['documento.revogar_link', { link_id: alvo.link }],
  ['guia.informar_pagamento', { documento_id: doc, pago_em: '2026-11-20', valor_centavos: 100 }], ['documento.registrar', { envio_id: alvo.envio }], ['raiox.obter', { raiz_id: alvo.raiz }], ['raiox.rodar', { raiz_id: alvo.raiz }], ['raiox.decidir', { raiz_id: alvo.raiz, pasta: 'x', cliente_id: null }],
  ['conta_cliente.revogar', { login_id: login.c2.login_id, motivo: 'teste de acesso' }], ['conta_cliente.reenviar_convite', { login_id: login.c2.login_id, cliente_id: 'c2' }], ['conta_cliente.convidar', { cliente_id: 'c2', nome: 'Intruso', email: 'intruso@exemplo.test', papel: 'socio' }],
  ['pendencia.enviar', { tarefa_id: alvo.tarefa, item: 'Extrato', informacao: 'x' }], ['pendencia.nao_tenho', { tarefa_id: alvo.tarefa, item: 'Extrato', justificativa: 'não tenho mesmo' }], ['pendencia.conferir', { tarefa_id: alvo.tarefa, item: 'Extrato', decisao: 'aceitar' }], ['pedido.cancelar', { pedido_id: alvo.tarefa, motivo: 'teste de acesso' }],
  ['conversa.escrever_no_app', { conversa_id: alvo.conversa, corpo: 'invasão' }], ['conversa.escrever_no_app', { pedido_id: alvo.tarefa, corpo: 'invasão' }], ['servico_avulso.recusar', { servico_avulso_id: 'sa-alteracao' }], ['sessao.trocar_empresa', { cliente_id: 'c2' }], ['documento.preparar_envio', { cliente_id: 'c2', nome_arquivo: 'a.pdf', tipo_conteudo: 'application/pdf', tamanho_bytes: 10 }],
]
const estado = async () =>
  (await banco()`select (select md5(string_agg(d::text, '' order by id)) from documento d where escritorio_id = 'esc-andrade' and cliente_id = 'c2') as d, (select count(*)::int from registro_entrega where escritorio_id = 'esc-andrade') as e,
    (select md5(string_agg(t::text, '' order by id)) from tarefa t where escritorio_id = 'esc-andrade' and cliente_id = 'c2') as t, (select count(*)::int from mensagem where escritorio_id = 'esc-andrade') as m, (select md5(string_agg(c::text, '' order by id)) from conta_cliente c where escritorio_id = 'esc-andrade') as c,
    (select md5(string_agg(l::text, '' order by id)) from link_compartilhado l) as l, (select count(*)::int from envio_arquivo where escritorio_id = 'esc-andrade' and cliente_id = 'c2') as v`)[0]

describe('id de outro', () => {
  it.each([['administrador de outro escritório', () => horizonte], ['cliente de outro escritório', () => login.h!.token], ['outro cliente do mesmo escritório', () => login.c3!.token]] as const)('%s não passa por nenhuma ferramenta', async (_n, quem) => {
    const antes = await estado()
    for (const [nome, e] of comIdAlheio()) {
      const r = await ferramenta(m.app, quem(), nome, e)
      expect([nome, r.status, r.corpo.resultado]).toEqual([nome, expect.any(Number), expect.stringMatching(/^(erro|negado)$/)])
      // Recusado por ser de outro, e não por entrada malfeita.
      expect(['NAO_ENCONTRADO', 'NEGADO', 'FORA_DO_APP_CLIENTE'], nome).toContain(r.corpo.codigo)
      expect(r.status, nome).toBeGreaterThanOrEqual(400)
      expect(r.status, `${nome}: ${JSON.stringify(r.corpo)}`).toBeLessThan(500)
      expect(JSON.stringify(r.corpo), nome).not.toMatch(/das-10-2026|tmp\/|X-Amz|Padaria/)
    }
    expect(await estado()).toEqual(antes)
  })

  it('listas, busca e sincronização só trazem o próprio', async () => {
    for (const [t, nome] of [[horizonte, 'documento.listar'], [login.c3.token, 'documento.listar_no_app'], [login.h.token, 'documento.listar_no_app']] as const) {
      const r = await ferramenta(m.app, t, nome, { busca: 'padaria exemplo', limite: 100 }, { chave: null })
      expect(r.status).toBe(200)
      expect(r.corpo.dados.documentos.map((d: { id: string }) => d.id)).not.toContain(doc)
    }
    // A função da busca fixa o escritório por dentro: quem pergunta de outro não acha nada.
    const [f0] = await banco().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ app_metadata: { escritorio_id: 'esc-horizonte' } })}, true), set_config('role', 'api_executor', true)`
      return tx`select array(select heild_interno.documentos_com_texto('padaria exemplo')) as ids`
    })
    expect(f0!.ids).not.toContain(doc)
    // Filtrar pelo cliente do outro não atravessa: nada, ou recusa.
    const f = await ferramenta(m.app, horizonte, 'documento.listar', { cliente_id: 'c2' }, { chave: null })
    expect(f.corpo.dados?.documentos ?? []).toEqual([])
    const s = (await get(login.c3.token, '/v1/sincronizar')).json().tabelas as Record<string, Record<string, unknown>[]>
    for (const [t, ls] of Object.entries(s)) for (const l of ls) if (l.cliente_id) expect([t, l.cliente_id]).toEqual([t, 'c3'])
    for (const t of ['fechamento_timesheet', 'sessao_trabalho', 'lead', 'item_confirmacao', ...TABELAS_INTERNAS]) expect(s[t] ?? [], t).toEqual([])
    expect(s.documento!.every((d) => d.visivel_ao_cliente === true || d.origem === 'upload_cliente_app')).toBe(true)
    for (const t of TABELAS_INTERNAS) expect(Object.keys((await get(andrade, '/v1/sincronizar')).json().tabelas)).not.toContain(t)
  })

  it('cursor de uma lista não serve em outra nem em outra sessão de cliente', async () => {
    const a = await ferramenta(m.app, andrade, 'documento.listar', { limite: 1 }, { chave: null })
    expect(a.corpo.dados.cursor).toBeTruthy()
    const r = await ferramenta(m.app, login.c3.token, 'documento.listar_no_app', { cursor: a.corpo.dados.cursor }, { chave: null })
    expect(r.status).toBe(400)
    expect(r.corpo.codigo).toBe('CURSOR_INVALIDO')
  })

  it('por baixo da API, a RLS esconde as tabelas internas do outro escritório', async () => {
    const cru = postgres(config.pgApi, { max: 1 })
    const jwt = (e: string) => JSON.stringify({ sub: 'x', role: 'authenticated', app_metadata: { escritorio_id: e } })
    try {
      for (const t of TABELAS_INTERNAS) {
        const [n] = await cru.begin(async (tx) => {
          await tx`select set_config('request.jwt.claims', ${jwt('esc-horizonte')}, true), set_config('role', 'api_executor', true)`
          return tx`select count(*)::int as n from ${tx(t)} where escritorio_id <> 'esc-horizonte'`
        })
        expect([t, n!.n]).toEqual([t, 0])
        // O navegador (papel authenticated) não lê nem do próprio escritório.
        await expect(cru.begin(async (tx) => {
          await tx`select set_config('request.jwt.claims', ${jwt('esc-andrade')}, true), set_config('role', 'authenticated', true)`
          return tx`select 1 from ${tx(t)} limit 1`
        }), t).rejects.toThrow(/permission denied/)
      }
      const [{ sem }] = await banco()`select count(*)::int as sem from pg_class where relname = any(${[...TABELAS_INTERNAS]}) and not (relrowsecurity and relforcerowsecurity)` as unknown as [{ sem: number }]
      expect(sem).toBe(0)
    } finally {
      await cru.end()
    }
  })
})

describe('URL pré-assinada', () => {
  const link = async () => (await ferramenta(m.app, login.c2.token, 'documento.obter_link', { documento_id: doc }, { chave: null })).corpo.dados
  it('é de um objeto só, por 5 minutos, só para ler', async () => {
    const l = await link()
    const u = new URL(l.url)
    expect(u.pathname).toContain('/esc-andrade/')
    expect((Date.parse(l.expira_em) - Date.now()) / 1000).toBeLessThanOrEqual(300)
    expect((await fetch(u)).status).toBe(200)
    // Trocar o objeto, a validade, o nome ou o método quebra a assinatura.
    const [outro] = await banco()`select chave_processamento as k from documento_arquivo where escritorio_id = 'esc-andrade' and id = ${guiaC3}`
    const trocas: [string, (x: URL) => void][] = [['objeto', (x) => void (x.pathname = x.pathname.replace(/tmp\/.*/, outro!.k))], ['validade', (x) => x.searchParams.set('X-Amz-Expires', '600000')], ['nome', (x) => x.searchParams.set('response-content-disposition', 'inline')], ['sem assinatura', (x) => x.searchParams.delete('X-Amz-Signature')]]
    for (const [n, mudar] of trocas) {
      const x = new URL(u)
      mudar(x)
      expect([n, (await fetch(x)).status]).toEqual([n, 403])
    }
    expect((await fetch(u, { method: 'PUT', body: 'x' })).status).toBe(403)
    m.objetos.definirAgora(() => new Date(Date.now() + 301_000))
    expect((await fetch(u)).status).toBe(403)
    m.objetos.definirAgora(null)
  })

  it('a de envio só aceita os bytes, o tamanho e o tipo combinados, dentro do prazo', async () => {
    const bytes = Buffer.from('%PDF-1.4 combinado')
    const p = (await ferramenta(m.app, login.c2.token, 'documento.preparar_envio', { nome_arquivo: 'a.pdf', tipo_conteudo: 'application/pdf', tamanho_bytes: bytes.length, sha256: sha(bytes) }, { chave: null })).corpo.dados
    expect(new URL(p.url).pathname).toContain('/esc-andrade/')
    const { 'content-length': _n, ...h } = p.cabecalhos
    void _n
    const put = async (corpo: Uint8Array, cab: Record<string, string> = h) => (await fetch(p.url, { method: 'PUT', headers: cab, body: corpo as BodyInit })).status
    expect(await put(Buffer.from('%PDF-1.4 combinadX'))).toBe(400)
    expect(await put(Buffer.concat([bytes, bytes]))).toBeGreaterThanOrEqual(400)
    expect(await put(bytes, { ...h, 'content-type': 'text/html' })).toBe(403)
    m.objetos.definirAgora(() => new Date(Date.now() + 3_600_000))
    expect(await put(bytes)).toBe(403)
    m.objetos.definirAgora(null)
    expect(await put(bytes)).toBe(200)
    expect(await put(bytes)).toBe(412) // uma vez só: nada troca o que já foi conferido
  })
})

describe('as portas genéricas', () => {
  const agora = new Date().toISOString()
  const gravar = (t: string, tabela: string, linha: object) => operacao(m.app, t, { tipo: 'linhas', gravar: [{ tabela, linha: { criado_em: agora, atualizado_em: agora, escritorio_id: 'esc-andrade', ...linha } }], remover: [] })
  it('com login, o cliente não grava documento, tarefa nem conversa por fora da ferramenta', async () => {
    const [t] = await banco()`select * from tarefa where escritorio_id = 'esc-andrade' and cliente_id = 'c2' order by id limit 1`
    const r = await gravar(login.c2.token, 'tarefa', { ...t, titulo: 'mudei' })
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect((await banco()`select titulo from tarefa where escritorio_id = 'esc-andrade' and id = ${t.id}`)[0]!.titulo).toBe(t.titulo)
    const [d] = await banco()`select * from documento where escritorio_id = 'esc-andrade' and id = ${doc}`
    const { versao_linha: _v, busca: _b, ...linha } = d as Record<string, unknown>
    void [_v, _b]
    expect((await gravar(login.c2.token, 'documento', { ...linha, id: 'doc-plantado', cliente_id: 'c3' })).status).toBeGreaterThanOrEqual(400)
    expect((await gravar(login.c2.token, 'documento', { ...linha, id: 'doc-plantado', backend_id: null })).status).toBeGreaterThanOrEqual(400)
    expect(await banco()`select id from documento where id = 'doc-plantado'`).toHaveLength(0)
  })

  it('a entrada de demonstração por empresa também não alcança outra empresa', async () => {
    const c2 = await entrar(m.app, { escritorio_id: 'esc-andrade', cliente_id: 'c2' })
    const [n] = await banco()`select * from notificacao where escritorio_id = 'esc-andrade' limit 1`
    void n
    const [t] = await banco()`select * from tarefa where escritorio_id = 'esc-andrade' and cliente_id = 'c3' order by id limit 1`
    const { versao_linha: _v, ...linha } = t as Record<string, unknown>
    void _v
    expect((await gravar(c2, 'tarefa', { ...linha, titulo: 'invadida' })).status).toBeGreaterThanOrEqual(400)
    expect((await gravar(c2, 'tarefa', { ...linha, id: 't-plantada' })).status).toBeGreaterThanOrEqual(400)
    expect(await banco()`select id from tarefa where id = 't-plantada' or (id = ${t.id} and titulo = 'invadida')`).toHaveLength(0)
    const s = (await get(c2, '/v1/sincronizar')).json().tabelas as Record<string, Record<string, unknown>[]>
    expect(s.documento!.every((d) => d.cliente_id === 'c2' && (d.visivel_ao_cliente || d.origem === 'upload_cliente_app'))).toBe(true)
    expect(s.fechamento_timesheet ?? []).toEqual([])
  })

  it('a equipe não muda dono, visibilidade ou hash do documento do índice por fora', async () => {
    for (const mud of [{ visivel_ao_cliente: false }, { hash_sha256: '0'.repeat(64) }, { cliente_id: 'c3' }]) {
      const r = await operacao(m.app, colaborador, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [doc, mud] })
      expect([r.status, r.corpo.codigo]).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
    }
    const x = await operacao(m.app, colaborador, { tipo: 'operacao', operacao: 'arquivos.documentoArquivar', argumentos: [{ documento_id: doc, motivo: 'por fora' }] })
    expect(x.corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await banco()`select arquivado_em from documento where escritorio_id = 'esc-andrade' and id = ${doc}`)[0]!.arquivado_em).toBeNull()
  })

  it('tabela interna não se lê nem se grava pela porta genérica', async () => {
    for (const t of TABELAS_INTERNAS) {
      const r = await gravar(andrade, t, { id: 'x-plantado' })
      expect(r.status, t).toBeGreaterThanOrEqual(400)
      expect(r.status, `${t}: ${JSON.stringify(r.corpo)}`).toBeLessThan(500)
    }
  })
})

describe('revogação com o app aberto', () => {
  it('a conexão de eventos cai e o token não serve mais', async () => {
    const x = await convidarEAceitar(m, andrade, { cliente_id: 'c2', nome: 'Nina Fictícia', email: 'nina@exemplo.test', papel: 'financeiro' })
    const base = await m.app.listen({ port: 0, host: '127.0.0.1' })
    const ctl = new AbortController()
    const r = await fetch(`${base}/v1/eventos/fluxo`, { headers: { authorization: `Bearer ${x.token}` }, signal: ctl.signal })
    expect(r.status).toBe(200)
    const fim = (async () => {
      const leitor = r.body!.getReader()
      while (!(await leitor.read()).done);
      return 'fechou'
    })().catch(() => 'fechou')
    await new Promise((ok) => setTimeout(ok, 600))
    await ferramenta(m.app, andrade, 'conta_cliente.revogar', { login_id: x.login_id, motivo: 'Saiu da empresa' })
    expect(await Promise.race([fim, new Promise((ok) => setTimeout(() => ok('aberta'), 8000))])).toBe('fechou')
    ctl.abort()
    expect((await get(x.token, '/v1/sincronizar')).statusCode).toBe(403)
  })
})

describe('o texto interno da tarefa não chega ao cliente', () => {
  const SEGREDO = 'SEGREDO-INTERNO'
  const ESC = 'esc-andrade'
  const [pend, interna, orgao, pedido] = ['tk-sig-pend', 'tk-sig-interna', 'tk-sig-orgao', 'tk-sig-pedido']
  const sinc = async (t: string, q = '') => (await get(t, `/v1/sincronizar${q}`)).json() as { tabelas: Record<string, Record<string, any>[]>; removidas: { tabela: string; marca: string; versao: number }[]; completa: boolean; versao: number }
  beforeAll(async () => {
    const sql = banco()
    const criar = (id: string, x: Record<string, unknown>) =>
      sql`insert into tarefa ${sql({
        escritorio_id: ESC, id, criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), cliente_id: 'c2', setor_id: 'contabil', atividade_id: 'CTB-002', titulo: 'Extrato do mês', descricao: `${SEGREDO} descrição`,
        origem: 'pessoa', origem_ref: `${SEGREDO}-ref`, responsavel_tipo: 'usuario', responsavel_id: 'u7', quem_conclui: 'pessoa', status: 'a_fazer', status_desde: new Date().toISOString(), prioridade: 'urgente', risco: true,
        checklist: sql.json([{ item: `${SEGREDO} item`, feito: false }]), extras: sql.json({ nota: `${SEGREDO} extra`, pedido: { tipo: 'outro', campos: { detalhe: 'meu texto' }, por: 'Vera', login_id: `${SEGREDO}-login` } }), ...x,
      } as never)}`
    await criar(pend, { status: 'aguardando_cliente', aguardando_detalhe: sql.json({ itens: ['Extrato', 'Contrato'] }) })
    await criar(interna, { titulo: `${SEGREDO} título` })
    await criar(orgao, { titulo: `${SEGREDO} órgão`, status: 'aguardando_terceiro', aguardando_detalhe: sql.json({ orgao: 'SEFAZ', itens: [`${SEGREDO} protocolo`] }) })
    await criar(pedido, { origem: 'pedido_cliente', titulo: 'Outro pedido' })
  })

  it('no sincronizar, só pendência e pedido, com os campos da tela', async () => {
    const f = await sinc(login.c2!.token)
    expect(JSON.stringify(f)).not.toContain(SEGREDO)
    const por = new Map(f.tabelas.tarefa!.map((t) => [t.id, t]))
    expect([por.has(interna), por.has(orgao)]).toEqual([false, false])
    expect(por.get(pend)).toMatchObject({ titulo: 'Extrato do mês', atividade_id: 'CTB-002', status: 'aguardando_cliente', aguardando_detalhe: { itens: ['Extrato', 'Contrato'] } })
    // O que é interno vai vazio (ou nem vai).
    expect([por.get(pend)!.checklist ?? [], por.get(pend)!.extras ?? {}]).toEqual([[], {}])
    for (const k of ['descricao', 'responsavel_id', 'origem_ref', 'concluida_por_id']) expect(por.get(pend), k).not.toHaveProperty(k)
    expect(por.get(pedido)!.extras).toEqual({ pedido: { tipo: 'outro' } })
    // A equipe continua recebendo a linha inteira.
    expect((await sinc(andrade)).tabelas.tarefa!.find((t) => t.id === pend)).toMatchObject({ descricao: `${SEGREDO} descrição`, risco: true })
  })

  it('o protocolo de um órgão não vira pendência do cliente', async () => {
    const r = await ferramenta(m.app, login.c2!.token, 'pendencia.listar', { abertas: false }, { chave: null })
    expect(r.corpo.dados.itens.map((i: { tarefa_id: string }) => i.tarefa_id)).toContain(pend)
    expect(JSON.stringify(r.corpo)).not.toContain(SEGREDO)
  })

  it('a resposta de uma escrita também vem cortada, inclusive a repetida', async () => {
    const chave = 'sigilo-da-tarefa-1'
    for (let i = 0; i < 2; i++) {
      const r = await ferramenta(m.app, login.c2!.token, 'pendencia.nao_tenho', { tarefa_id: pend, item: 'Extrato', justificativa: 'Ainda não recebi do banco' }, { chave })
      expect(r.status).toBe(200)
      expect(JSON.stringify(r.corpo)).not.toContain(SEGREDO)
    }
    const p = await ferramenta(m.app, login.c2!.token, 'pedido.cancelar', { pedido_id: pedido, motivo: 'Não preciso mais' })
    expect(p.corpo.linhas.tarefa[0]).toMatchObject({ id: pedido, status: 'cancelada' })
    expect((await banco()`select cancelada_motivo from tarefa where escritorio_id = ${ESC} and id = ${pedido}`)[0]!.cancelada_motivo).toBe('Não preciso mais')
    expect(JSON.stringify(p.corpo)).not.toContain(SEGREDO)
  })

  it('regravar a linha cortada não apaga o que o cliente não vê', async () => {
    const c2 = await entrar(m.app, { escritorio_id: ESC, cliente_id: 'c2' })
    const vista = (await sinc(c2)).tabelas.tarefa!.find((t) => t.id === pend)!
    const r = await operacao(m.app, c2, { tipo: 'linhas', gravar: [{ tabela: 'tarefa', linha: { ...vista, ordem: 77 } }], remover: [] })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    // O título é do escritório.
    expect((await operacao(m.app, c2, { tipo: 'linhas', gravar: [{ tabela: 'tarefa', linha: { ...vista, titulo: 'Outro título' } }], remover: [] })).corpo).toMatchObject({ codigo: 'NEGADO', campo: 'tarefa.titulo' })
    const [t] = await banco()`select titulo, ordem, descricao, prioridade, risco, checklist, extras, responsavel_id from tarefa where escritorio_id = ${ESC} and id = ${pend}`
    expect(t).toMatchObject({ titulo: 'Extrato do mês', ordem: 77, descricao: `${SEGREDO} descrição`, prioridade: 'urgente', risco: true, responsavel_id: 'u7' })
    expect(t!.checklist).toHaveLength(1)
    expect(t!.extras.nota).toBe(`${SEGREDO} extra`)
  })

  it('pela porta da demonstração, o cliente só grava nas tabelas do app, só liga documento que vê e não apaga o que não vê', async () => {
    const sql = banco()
    const c2 = await entrar(m.app, { escritorio_id: ESC, cliente_id: 'c2' })
    const linha = (tabela: string, l: object) => operacao(m.app, c2, { tipo: 'linhas', gravar: [{ tabela, linha: { criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), escritorio_id: ESC, cliente_id: 'c2', ...l } }], remover: [] })
    // Da empresa dele, mas não é o app que escreve ali: a permissão barra a maioria, e a lista, o que ela deixa passar.
    for (const [tabela, l, codigo] of [
      ['obrigacao', { nome: 'X' }, 'FORA_DO_APP_CLIENTE'],
      ['bpo_documento', { nome_arquivo: 'x.pdf', origem: 'app_cliente', situacao: 'recebido' }, 'NEGADO'],
    ] as const) {
      const r = await linha(tabela, { id: `x-${tabela}`, ...l })
      expect([r.status, r.corpo.codigo], `${tabela}: ${JSON.stringify(r.corpo)}`).toEqual([403, codigo])
      expect(await sql`select 1 from ${sql(tabela)} where id = ${`x-${tabela}`}`).toHaveLength(0)
    }
    // O documento novo é um envio dele. A tela o guarda na pasta interna, e ele o vê assim mesmo.
    const novo = { tipo: 'outro', nome_arquivo: 'x.pdf', mime: 'application/pdf', tamanho_bytes: 1, hash_sha256: 'x', caminho: 'x', backend_id: 'x', visivel_ao_cliente: false, origem: 'upload_cliente_app' }
    const forjado = await linha('documento', { id: 'x-doc', ...novo, origem: 'upload_equipe' })
    expect([forjado.corpo.codigo, forjado.corpo.campo], JSON.stringify(forjado.corpo)).toEqual(['NEGADO', 'documento'])
    const enviado = await linha('documento', { id: 'x-doc', ...novo })
    expect(enviado.status, JSON.stringify(enviado.corpo)).toBe(200)
    expect(enviado.corpo.linhas.documento.map((d: { id: string }) => d.id)).toContain('x-doc')
    // Entrega de documento que ele não vê: nem dizendo que baixou.
    await sql`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, visivel_ao_cliente, backend_id, caminho) values (${ESC}, 'dc-oculto', 'c2', 'outro', 'oculto.pdf', 'application/pdf', 1, 'x', 'upload_equipe', false, 'x', 'x')`
    const e = await linha('registro_entrega', { id: 'x-entrega', cliente_id: undefined, documento_id: 'dc-oculto', tipo: 'baixado', meio: 'app', quando: new Date().toISOString() })
    expect([e.corpo.codigo, e.corpo.campo], JSON.stringify(e.corpo)).toEqual(['NEGADO', 'registro_entrega.documento_id'])
    // A operação que a tela monta do que recebeu (sem `extras`) não apaga a anotação do escritório.
    const nota = { id: 'x-nota', cliente_id: 'c2', extras: { nota: { numero: '7', situacao: 'emitida' } } }
    const extrasDaNota = { ...nota.extras, nota_interna: `${SEGREDO} da nota` }
    await sql`insert into nota_emitida ${sql({ escritorio_id: ESC, id: nota.id, cliente_id: 'c2', numero: 7, situacao: 'emitida', extras: extrasDaNota } as never)}`
    const dono = await entrar(m.app, { escritorio_id: ESC, cliente_id: nota.cliente_id })
    const r = await operacao(m.app, dono, { tipo: 'operacao', operacao: 'notas.atualizar', argumentos: [nota.id, { situacao: 'cancelada', extras: { nota: { situacao: 'cancelada' } } }, { ferramenta: 'nfse.cancelar' }] })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(JSON.stringify(r.corpo)).not.toContain(SEGREDO)
    const [depois] = await sql`select situacao, extras from nota_emitida where escritorio_id = ${ESC} and id = ${nota.id}`
    expect(depois).toMatchObject({ situacao: 'cancelada', extras: { nota: { numero: '7', situacao: 'cancelada' }, nota_interna: `${SEGREDO} da nota` } })
  })

  it('a observação da ficha, o resumo da conversa e o aviso da equipe também ficam de fora', async () => {
    const sql = banco()
    const [c] = await sql`select extras from cliente where escritorio_id = ${ESC} and id = 'c2'`
    await sql`update cliente set extras = jsonb_set(extras, '{ficha,observacao}', ${sql.json(`${SEGREDO} observação`)}) where escritorio_id = ${ESC} and id = 'c2'`
    await sql`update conversa set resumo = ${`${SEGREDO} resumo`}, extras = jsonb_set(extras, '{tela}', ${sql.json({ resumo: `${SEGREDO} resumo`, previa: 'Oi' })}) where escritorio_id = ${ESC} and id = ${alvo.conversa}`
    const aviso = (id: string, tipo: string, titulo: string) =>
      sql`insert into notificacao ${sql({ escritorio_id: ESC, id, criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), destinatario_tipo: tipo, destinatario_ids: [], cliente_id: 'c2', categoria: 'cliente', prioridade: 'normal', titulo, publicada_por_tipo: 'sistema', lida_por: [], quando: 'agora' } as never)}`
    await aviso('nt-sig-equipe', 'usuario', `${SEGREDO} aviso`)
    await aviso('nt-sig-todos', 'todos', `${SEGREDO} aviso`)
    await aviso('nt-sig-cliente', 'pessoa', 'Sua guia chegou')
    try {
      const f = await sinc(login.c2!.token)
      expect(JSON.stringify(f)).not.toContain(SEGREDO)
      expect(f.tabelas.notificacao!.map((n) => n.id)).toEqual(['nt-sig-cliente'])
      // `extras` é onde a tela do escritório guarda ficha, contatos e rascunho: não vai.
      expect(f.tabelas.cliente![0]!.extras).toBeNull()
      expect(f.tabelas.conversa!.find((v) => v.id === alvo.conversa)!.extras).toBeNull()
      const r = await ferramenta(m.app, login.c2!.token, 'conversa.escrever_no_app', { corpo: 'Tudo certo?', conversa_id: alvo.conversa })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      expect(JSON.stringify(r.corpo)).not.toContain(SEGREDO)
      const [v] = await sql`select resumo, extras from conversa where escritorio_id = ${ESC} and id = ${alvo.conversa}`
      expect([v!.resumo, v!.extras.tela.resumo]).toEqual([`${SEGREDO} resumo`, `${SEGREDO} resumo`])
    } finally {
      await sql`update cliente set extras = ${sql.json(c!.extras)} where escritorio_id = ${ESC} and id = 'c2'`
    }
  })

  it('a tarefa que deixa de esperar o cliente sai do aparelho dele', async () => {
    const { versao } = await sinc(login.c2!.token)
    await banco()`update tarefa set status = 'em_andamento', aguardando_detalhe = null where escritorio_id = ${ESC} and id = ${pend}`
    const d = await sinc(login.c2!.token, `?desde=${versao}`)
    expect(d.removidas).toContainEqual({ tabela: 'tarefa', marca: marcaDaLinha('tarefa', pend), versao: expect.any(Number) })
    expect(JSON.stringify(d.tabelas)).not.toContain(pend)
  })

  it('a pessoa do cliente que perde uma área recebe tudo de novo, sem os documentos dela', async () => {
    const conta = { cliente_id: 'c2', nome: 'Lia Fictícia', email: 'lia.area@exemplo.test', papel: 'socio' }
    const x = await convidarEAceitar(m, andrade, conta)
    const antes = await sinc(x.token)
    expect(antes.tabelas.documento!.map((d) => d.id)).toContain(doc)
    expect((await sinc(x.token, `?desde=${antes.versao}`)).completa).toBe(false)
    expect((await ferramenta(m.app, andrade, 'conta_cliente.convidar', { ...conta, areas: ['chat'] })).status).toBe(200)
    const depois = await sinc(x.token, `?desde=${antes.versao}`)
    expect([depois.completa, depois.tabelas.documento!.some((d) => d.id === doc)]).toEqual([true, false])
    expect((await sinc(x.token, `?desde=${depois.versao}`)).completa).toBe(false)
  })

  it('o documento que vira holerite sai da tela de quem não lê pessoal, com quem o abriu', async () => {
    const id = await documento(andrade, ESC, 'c2')
    await banco()`insert into registro_entrega ${banco()({ escritorio_id: ESC, id: 're-virou', criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), documento_id: id, hash_no_momento: 'x', acao: 'visto', em: new Date().toISOString() } as never)}`
    const antes = await sinc(colaborador)
    expect([antes.tabelas.documento!.some((d) => d.id === id), antes.tabelas.registro_entrega!.some((r) => r.id === 're-virou')]).toEqual([true, true])
    expect((await ferramenta(m.app, andrade, 'documento.classificar', { documento_id: id, tipo: 'holerite' })).status).toBe(200)
    const d = await sinc(colaborador, `?desde=${antes.versao}`)
    for (const [tabela, i] of [['documento', id], ['registro_entrega', 're-virou']]) expect(d.removidas, tabela).toContainEqual({ tabela, marca: marcaDaLinha(tabela!, i!), versao: expect.any(Number) })
    expect(JSON.stringify(d)).not.toContain(id)
    expect((await sinc(andrade, `?desde=${antes.versao}`)).removidas.map((r) => r.marca)).not.toContain(marcaDaLinha('documento', id))
  })
})
