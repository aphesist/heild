import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Cofre, CofreRemoto, GuardaMemoria, KmsLocal, type PoliticaConector } from '@heild/cofre'
import { normalizarCnpj } from '@heild/dominio'
import { extensaoConectores, politicasDoCofre } from '@heild/conectores'
import { extensaoIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { conectoresDeNotas, extensaoNotas, procedimentosDeNotas } from '@heild/notas'
import { comPapel, conectar, criarProcessos, FornecedorDemonstracao, PAPEL_DEPOSITO, PortaEventos, type Processos } from '@heild/processos'
import { AC_TESTE_PEM, gerarA1 } from '../../pacotes/cofre/testes/a1.ts'
import { FORNECEDOR, procNFe } from '../../pacotes/notas/testes/documentos.ts'
import { simulador, type Simulador } from '../../pacotes/notas/testes/simulador.ts'
import { criarApp } from '../src/app.ts'
import { conferirDataApi } from '../src/banco/data-api.ts'
import { autoridadesDoCofre, conferirBancoFechado, conferirDemonstracao, guardaDoAmbiente, papelDoAmbiente, TABELAS_FECHADAS } from '../src/cofre/ambiente.ts'
import { criarCofreInterno, criarCofrePublico } from '../src/cofre/app.ts'
import { config } from '../src/config.ts'
import { conectar as conectarDaApi, sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos, type ProcessosDaApi } from '../src/b2.ts'
import { entrar, ferramenta } from './ajuda.ts'

/**
 * E4A pela API, com cada processo no seu lugar e no login dele do banco (`app_api`, `app_worker`,
 * `app_cofre`, `app_deposito`; só a publicação usa o dono): o app manda o certificado ao cofre (HTTP), aceita o
 * termo na API, o worker captura pelo cofre (HTTP interno, com token de serviço) no governo
 * simulado, e as notas aparecem na API.
 */
const ESC = 'esc-andrade'
const CLIENTE = 'c2'
const TOKENS = { worker: 'token-do-worker-no-teste-com-mais-de-32-caracteres', api: 'token-da-api-no-teste-com-mais-de-32-caracteres' }
/** Tudo o que os três processos HTTP escreveriam no log, no nível mais falante. */
const registros: string[] = []
const logs = { write: (linha: string) => void registros.push(linha) }
/** O par do selo: a privada só na API, a pública no worker e no cofre. */
const par = generateKeyPairSync('ed25519')
/** Um banco que emite o próprio certificado para a conta. */
const BANCO: PoliticaConector = { hosts: ['banco.teste'], capacidades: { cobrar: { servico: 'cobranca', tipos: ['oauth'], pedidos: [{ metodo: 'POST', url: 'https://banco.teste/cob', autenticacao: [{ forma: 'mtls', emissor: 'fornecedor' }, { forma: 'oauth2_cliente', url_token: 'https://banco.teste/token' }] }] } } }
const adm = sqlAdmin()
let m: Simulador
let worker: Processos
let agendar: () => Promise<unknown>
let doApi: ProcessosDaApi
let app: FastifyInstance
let publico: FastifyInstance
let interno: FastifyInstance
let sqlCofre: ReturnType<typeof conectar>
let sqlDeposito: ReturnType<typeof conectar>
let sessoes: ReturnType<typeof conectarDaApi>
let token: string
let cnpj: string

const depositar = (corpo: object, t: string | null = token) => publico.inject({ method: 'POST', url: '/cofre/v1/credenciais', payload: corpo, headers: t ? { authorization: `Bearer ${t}` } : {} })
const ler = async (nome: string, entrada: Record<string, unknown>) => (await ferramenta(app, token, nome, entrada, { chave: null })).corpo.dados
async function esperar(ok: () => Promise<boolean>, ms = 25_000) {
  for (const fim = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 150))) if (Date.now() > fim) throw new Error('Tempo esgotado.')
}

beforeAll(async () => {
  m = await simulador()
  const conectores = conectoresDeNotas()
  sqlCofre = conectar(config.pgCofre, 4)
  sqlDeposito = conectar(config.pgDeposito, 2)
  sessoes = conectarDaApi(config.pgDeposito, 'heild-deposito-teste', 2)
  const cofre = new Cofre({ sql: sqlCofre, sql_deposito: sqlDeposito, eventos: new PortaEventos({ send: () => Promise.reject(new Error('O cofre não enfileira.')) } as never), kms: new KmsLocal(), guarda: new GuardaMemoria(), politicas: new Map([...politicasDoCofre(conectores), ['banco', BANCO]]), confirmados: 'todos', autoridades: [AC_TESTE_PEM], rede: m.rede, chaves_do_selo: [par.publicKey] })
  publico = criarCofrePublico({ cofre, sql: comPapel(sessoes, PAPEL_DEPOSITO), logs })
  interno = criarCofreInterno({ cofre, tokens: TOKENS, logs })
  await interno.listen({ port: 0, host: '127.0.0.1' })
  const remoto = new CofreRemoto({ url: `http://127.0.0.1:${(interno.server.address() as AddressInfo).port}`, token: TOKENS.worker })
  const montar = () => extensaoConectores({ conectores, confirmados: 'todos', cofre: remoto, rede: m.rede, sem_agenda: true })
  const subir = (url: string, publicado: boolean, ext = montar()) => criarProcessos({ url, publicado, modo: 'worker', fornecedor: new FornecedorDemonstracao(), procedimentos: [...procedimentosDosIntegrantes, ...procedimentosDeNotas], extensoes: [extensaoIntegrantes(), ext, extensaoNotas({ conectores: () => ext.conectores })], conectores: ext.paraOMotor, selo: { publicas: [par.publicKey] }, filas: { esperaInicialSegundos: 1 } })
  // O passo de publicação, com o dono; o worker que fica no ar não é dono de nada.
  await (await subir(config.pgAdmin, false)).parar()
  const ext = montar()
  worker = await subir(config.pgWorker, true, ext)
  await worker.iniciarWorkers({ intervalo: 0.5 })
  // Sem o relógio do pg-boss: o teste faz o papel do minuto que passa.
  agendar = () => ext.conectores.agendar()
  process.env.HEILD_CARTAO_CHAVE_PRIVADA = par.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  try {
    doApi = await ligarProcessos(sqlApi())
  } finally {
    delete process.env.HEILD_CARTAO_CHAVE_PRIVADA
  }
  app = criarApp({ logs, processos: doApi, relogios: false })
  token = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  cnpj = normalizarCnpj((await adm`select documento from cliente where escritorio_id = ${ESC} and id = ${CLIENTE}`)[0]!.documento as string)!
})
afterAll(async () => {
  await app?.close()
  await desligarProcessos(doApi)
  await worker?.parar()
  await Promise.all([publico?.close(), interno?.close()])
  await sqlCofre?.end()
  await sqlDeposito?.end()
  await sessoes?.end()
  await m?.fechar()
})

describe('E4A pela API', () => {
  it('do certificado no cofre à nota na lista, sem configurar mais nada', async () => {
    const em = `${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00`
    m.publicar('nfe', cnpj, 'procNFe_v4.00.xsd', procNFe({ destinatario: cnpj, emitente: FORNECEDOR, numero: 31, em, valor: 2_500 }))
    const a1 = gerarA1({ cnpj })
    const d = await depositar({ tipo: 'a1_cliente', cliente_id: CLIENTE, pfx_b64: a1.pfx.toString('base64'), senha: a1.senha })
    expect(d.statusCode).toBe(201)
    expect(d.json().dados).toMatchObject({ situacao: 'a_vincular' })
    for (const segredo of [...a1.segredos, a1.senha]) expect(d.body).not.toContain(segredo)
    const credencial_id = d.json().dados.id as string

    const v = await ferramenta(app, token, 'credencial.vincular', { credencial_id, servicos_autorizados: ['captura'], termo_versao: 'v1', outro_sistema: 'nao' })
    expect(v).toMatchObject({ status: 200, corpo: { dados: { situacao: 'ativa' } } })
    await esperar(async () => {
      await agendar()
      return (await ler('nota.listar_entradas', { cliente_id: CLIENTE })).notas.length === 1
    })
    const lista = await ler('nota.listar_entradas', { cliente_id: CLIENTE })
    expect(lista.notas[0]).toMatchObject({ numero: '31', emitida_em: expect.stringMatching(/^\d{4}-.+Z$/) })
    expect(await ler('nota.obter', { nota_id: lista.notas[0].id })).toMatchObject({ numero: '31', original_guardado: true })
    await esperar(async () => (await ler('captura.saude', { cliente_id: CLIENTE })).capturas.every((c: { situacao: string }) => c.situacao === 'ok'))
    expect((await ler('captura.saude', { cliente_id: CLIENTE })).capturas).toHaveLength(3)

    // Datas pela conexão da API: a espera do órgão é respeitada também aqui.
    expect(await ferramenta(app, token, 'notas.capturar_agora', { cliente_id: CLIENTE, documento: 'nfe' })).toMatchObject({ status: 422, corpo: { codigo: 'LIMITE_EXTERNO', acao_sugerida: { tentar_de_novo_em: expect.any(String) } } })
    expect(await ler('notas.verificar_completude', { cliente_id: CLIENTE, competencia: em.slice(0, 7) })).toMatchObject({ notas: 1, entradas_centavos: 2_500 })
    expect(await ler('perfil_captura.obter', { cliente_id: CLIENTE })).toBeTruthy()
    expect(await ler('conector.ver', {})).toBeTruthy()
    expect((await ler('credencial.usar', { credencial_id })).usos.length).toBeGreaterThan(0)

    // A vencida não volta, mesmo pela API.
    await adm`update credencial set valido_ate = now() - interval '1 day', situacao = 'substituida' where escritorio_id = ${ESC} and id = ${credencial_id}`
    expect(await ferramenta(app, token, 'credencial.vincular', { credencial_id, servicos_autorizados: ['captura'], termo_versao: 'v1' })).toMatchObject({ status: 422, corpo: { codigo: 'CREDENCIAL_VENCIDA' } })
    const cadeia = await ferramenta(app, token, 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(cadeia.corpo.dados).toMatchObject({ ok: true })
  })

  it('cada processo entra com o login dele e só assume o próprio papel', async () => {
    const quem = async (sql: { unsafe: (t: string) => PromiseLike<unknown> }) => ((await sql.unsafe(`select session_user as login, (select rolsuper or rolbypassrls from pg_roles where rolname = session_user) as forte`)) as { login: string; forte: boolean }[])[0]
    expect([await quem(sqlApi()), await quem(worker.sql), await quem(sqlCofre), await quem(sqlDeposito)]).toEqual(['app_api', 'app_worker', 'app_cofre', 'app_deposito'].map((login) => ({ login, forte: false })))
    // Fora do papel, o login não lê nada; e trocar de papel só vale para o dele.
    for (const sql of [sqlApi(), worker.sql, sqlCofre, sqlDeposito]) await expect(sql.unsafe('select 1 from credencial')).rejects.toThrow(/permission denied/)
    for (const [sql, papel] of [[sqlApi(), 'worker_executor'], [sqlApi(), 'cofre_executor'], [worker.sql, 'cofre_executor'], [sqlCofre, 'api_executor'], [sqlCofre, 'worker_executor'], [sqlCofre, 'postgres'], [sqlCofre, 'deposito_executor'], [sqlDeposito, 'cofre_executor'], [sqlDeposito, 'api_executor'], [sqlApi(), 'deposito_executor']] as const) await expect(sql.unsafe(`set role ${papel}`), papel).rejects.toThrow(/permission denied/)
  })

  it('o token da API não usa certificado: recusado pela porta interna, com o registro de quem tentou', async () => {
    const [c] = await adm`select c.id, x.id as conexao_id from credencial c join conexao x on x.escritorio_id = c.escritorio_id and x.conector_id = 'nfe_distribuicao' where c.escritorio_id = ${ESC} and c.tipo = 'a1_cliente' and c.cofre_ref is not null order by c.criado_em limit 1`
    await adm`update credencial set situacao = 'ativa', valido_ate = now() + interval '90 days' where id = ${c!.id}`
    const pedido = { escritorio_id: ESC, credencial_id: c!.id as string, conexao_id: c!.conexao_id as string, conector: 'nfe_distribuicao', capacidade: 'nfe.ciencia', cliente_id: CLIENTE, uso: { tipo: 'assinar_evento_nfe', evento: { nome: 'ciencia', chave: `3525${'0'.repeat(38)}12`, justificativa: null } } }
    const pedir = (rota: string, t: string, corpo: object) => interno.inject({ method: 'POST', url: `/interno/v1/${rota}`, payload: corpo, headers: { authorization: `Bearer ${t}` } })
    const negado = await pedir('usar', TOKENS.api, pedido)
    expect(negado.json()).toMatchObject({ codigo: 'CHAMADOR_NAO_AUTORIZADO' })
    expect(negado.statusCode).toBeGreaterThanOrEqual(400)
    expect(await adm`select chamador, situacao, codigo from credencial_uso where credencial_id = ${c!.id} and capacidade = 'nfe.ciencia' order by ordem desc limit 1`).toEqual([{ chamador: 'api', situacao: 'negado', codigo: 'CHAMADOR_NAO_AUTORIZADO' }])
    expect((await pedir('confirmar', TOKENS.api, { escritorio_id: ESC, credencial_id: c!.id, conector: 'nfe_distribuicao', capacidade: 'nfe.distribuir' })).statusCode).toBeGreaterThanOrEqual(400)
    // O worker também não passa do que o termo autorizou (aqui, só a captura).
    expect((await pedir('usar', TOKENS.worker, pedido)).json()).toMatchObject({ codigo: 'SERVICO_NAO_AUTORIZADO' })
    await adm`update credencial set servicos_autorizados = '{captura,manifestacao_ciencia}' where id = ${c!.id}`
    const assinado = await pedir('usar', TOKENS.worker, pedido)
    expect(assinado.statusCode, assinado.body).toBe(200)
    expect(assinado.body).toContain('<tpEvento>210210</tpEvento>')
  })

  it('a manifestação aprovada na API sai: o selo que ela assina é o que o worker e o cofre conferem', async () => {
    await adm`update credencial set servicos_autorizados = '{captura,manifestacao_ciencia,manifestacao_conclusiva}' where escritorio_id = ${ESC} and tipo = 'a1_cliente' and situacao = 'ativa'`
    const [nota] = (await ler('nota.listar_entradas', { cliente_id: CLIENTE })).notas
    const r = await ferramenta(app, token, 'notas.manifestar', { cliente_id: CLIENTE, nota_id: nota.id, evento: 'confirmada' })
    const execucao_id = r.corpo.execucao_id as string
    expect(execucao_id, JSON.stringify(r.corpo)).toBeTruthy()
    // A API põe o pedido na fila; a linha da execução nasce quando o worker o pega.
    const ver = async () => (await adm`select estado, cartao_id, erro from execucao where id = ${execucao_id}`)[0] ?? { estado: null, cartao_id: null, erro: null }
    await esperar(async () => ['aguardando_cartao', 'falhou'].includes((await ver()).estado as string))
    const { cartao_id, erro } = await ver()
    expect(erro).toBe(null)
    expect((await ferramenta(app, token, 'aprovacao.decidir', { cartao_id, decisao: 'aprovar' })).status).toBe(200)
    await esperar(async () => ['concluida', 'falhou'].includes((await ver()).estado as string))
    expect(await ver()).toMatchObject({ estado: 'concluida', erro: null })
    expect(m.eventos.size).toBe(1)
    expect((await adm`select selo_decisao from cartao_aprovacao where id = ${cartao_id}`)[0]!.selo_decisao).toMatch(/^[A-Za-z0-9+/]{86}==$/)
  })

  it('a porta pública do cofre só recebe, e recusa sem expor o que veio', async () => {
    const a1 = gerarA1({ cnpj: FORNECEDOR })
    const corpo = { tipo: 'a1_cliente', cliente_id: CLIENTE, pfx_b64: a1.pfx.toString('base64'), senha: a1.senha }
    expect((await depositar(corpo, null)).statusCode).toBe(401)
    expect((await depositar(corpo)).json()).toMatchObject({ codigo: 'TITULAR_NAO_CONFERE' })
    const errada = await depositar({ ...corpo, senha: 'senha-que-nao-abre' })
    expect(errada.statusCode).toBe(422)
    expect(errada.body).not.toContain('senha-que-nao-abre')
    expect(await depositar({ ...corpo, escritorio_id: 'esc-horizonte' })).toMatchObject({ statusCode: 400 })
    expect((await publico.inject({ method: 'POST', url: '/cofre/v1/credenciais', payload: '{"senha":"torto', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } })).body).not.toContain('torto')
    expect((await depositar({ ...corpo, pfx_b64: 'A'.repeat(300_000) })).statusCode).toBe(413)
    // Quem não é da equipe do cliente: outro escritório não acha o cliente, e o cliente não envia o de outro.
    const deFora = await entrar(app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
    expect((await depositar(corpo, deFora)).json()).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    const outroCliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    expect((await depositar(corpo, outroCliente)).statusCode).toBe(403)
    expect((await publico.inject({ method: 'POST', url: '/interno/v1/usar', payload: {} })).statusCode).toBe(404)
  })

  it('a porta interna exige o token de serviço', async () => {
    const usar = (autorizacao?: string) => interno.inject({ method: 'POST', url: '/interno/v1/usar', payload: { qualquer: 1 }, headers: autorizacao ? { authorization: autorizacao } : {} })
    expect((await usar()).statusCode).toBe(401)
    expect((await usar(`Bearer ${token}`)).statusCode).toBe(401)
    expect((await usar(`Bearer ${TOKENS.worker}`)).statusCode).toBe(400)
    expect(() => criarCofreInterno({ cofre: null as never, tokens: { worker: 'curto' }, logs: false })).toThrow(/32/)
    expect(() => criarCofreInterno({ cofre: null as never, tokens: { worker: TOKENS.api, api: TOKENS.api }, logs: false })).toThrow(/diferentes/)
  })

  it('a chave local só com a flag e o banco nesta máquina; fora disso, KMS, papel e cadeia da ICP-Brasil', () => {
    const aqui = 'postgres://x@127.0.0.1/heild'
    const pasta = mkdtempSync(path.join(tmpdir(), 'cofre-'))
    const dev = { HEILD_COFRE_LOCAL: '1', HEILD_COFRE_PASTA: pasta }
    for (const [env, url] of [[{}, aqui], [{ ...dev, NODE_ENV: 'production' }, aqui], [{ ...dev, HEILD_AMBIENTE: 'producao' }, aqui], [dev, 'postgres://x@db.exemplo.supabase.co/postgres']] as const) {
      expect(() => guardaDoAmbiente(env, url)).toThrow(/KMS/)
      expect(() => papelDoAmbiente(env, url)).toThrow(/HEILD_COFRE_PAPEL/)
      expect(() => autoridadesDoCofre(env, url, 'deposito')).toThrow(/HEILD_ICP_CADEIA/)
    }
    expect(guardaDoAmbiente(dev, aqui)).toMatchObject({ kms: { nome: 'local' } })
    expect([papelDoAmbiente(dev, aqui), autoridadesDoCofre(dev, aqui, 'os_dois')]).toEqual(['os_dois', 'dispensada'])
    expect(() => guardaDoAmbiente({ HEILD_COFRE_BUCKET: 'b' }, aqui)).toThrow(/HEILD_AMBIENTE/)
    expect(guardaDoAmbiente({ HEILD_COFRE_BUCKET: 'b', HEILD_AMBIENTE: 'homologacao' }, 'postgres://x@db/heild')).toMatchObject({ kms: { nome: 'aws' }, guarda: { nome: 's3' } })
    expect(papelDoAmbiente({ HEILD_COFRE_PAPEL: 'uso' }, 'postgres://x@db/heild')).toBe('uso')
    expect(() => papelDoAmbiente({ ...dev, HEILD_COFRE_PAPEL: 'tudo' }, aqui)).toThrow(/deposito ou uso/)
    const pem = path.join(pasta, 'icp.pem')
    writeFileSync(pem, AC_TESTE_PEM)
    expect(autoridadesDoCofre({ HEILD_ICP_CADEIA: pem }, 'postgres://x@db/heild', 'deposito')).toHaveLength(1)
    rmSync(pasta, { recursive: true })
  })

  it('o cofre não sobe com a Data API alcançando as tabelas dele, nem o depósito de verdade com a demonstração ligada', async () => {
    // As tabelas da lista são as da migração: nenhuma fica de fora sem alguém notar. `conexao_armazenamento` é da E2.
    const minhas = await adm`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege('worker_executor', c.oid, 'select') and (c.relname like 'cone%' or c.relname like 'credencial%' or c.relname in ('nota', 'nota_evento')) and c.relname not in ('conector_core', 'conexao_armazenamento') order by 1`
    expect([...TABELAS_FECHADAS].sort()).toEqual(minhas.map((l) => l.t))
    for (const sql of [sqlCofre, sqlDeposito]) await expect(conferirBancoFechado(sql)).resolves.toBeUndefined()
    await adm`grant select on public.nota to service_role`
    try {
      await expect(conferirBancoFechado(sqlCofre)).rejects.toThrow(/Data API tem direito em nota\./)
    } finally {
      await adm`revoke all on public.nota from service_role`
    }
    expect(() => conferirDemonstracao({ HEILD_COFRE_BUCKET: 'b' }, 'deposito', true)).toThrow(/HEILD_DEMONSTRACAO=0/)
    expect(() => conferirDemonstracao({ HEILD_COFRE_BUCKET: 'b' }, 'deposito', false)).not.toThrow()
    expect(() => conferirDemonstracao({}, 'os_dois', true)).not.toThrow()
  })

  it('a API confere que a Data API está desligada, e só avisa quando o projeto não responde', async () => {
    const pedidos: string[] = []
    const erro = (code: string) => JSON.stringify({ code, details: null, hint: null, message: 'x' })
    /** Uma resposta por pergunta; a última se repete. */
    const responder = (...rs: [number, string?][]) => ((url: string) => {
      pedidos.push(url)
      const [status, corpo] = rs.length > 1 ? rs.shift()! : rs[0]!
      return Promise.resolve(new Response(corpo ?? '[]', { status }))
    }) as unknown as typeof fetch
    const o = { url: 'https://projeto.exemplo', chave: 'chave-de-servico', demonstracao: false, espera_ms: 1 }
    expect(await conferirDataApi({ ...o, buscar: responder([503, erro('PGRST002')]) })).toBe('desligada')
    expect(pedidos).toHaveLength(2)
    // O banco fora do ar e o serviço caído também respondem 503, e não são prova de que está desligada.
    for (const corpo of [erro('PGRST000'), erro('PGRST001'), '<html>fora do ar</html>']) expect(await conferirDataApi({ ...o, buscar: responder([503, corpo]) }), corpo).toBe('sem_resposta')
    // Ligada, recarregando o esquema: a primeira resposta engana, a segunda não.
    await expect(conferirDataApi({ ...o, buscar: responder([503, erro('PGRST002')], [200]) })).rejects.toThrow(/ligada/)
    await expect(conferirDataApi({ ...o, buscar: responder([200]) })).rejects.toThrow(/ligada \(respondeu 200\)/)
    await expect(conferirDataApi({ ...o, buscar: responder([401]) })).rejects.toThrow(/ligada/)
    expect(await conferirDataApi({ ...o, buscar: (() => Promise.reject(new Error('fora'))) as never })).toBe('sem_resposta')
    expect(pedidos[0]).toBe('https://projeto.exemplo/rest/v1/credencial?select=id&limit=0')
    for (const fora of [{ demonstracao: true }, { url: null }, { chave: null }]) expect(await conferirDataApi({ ...o, ...fora, buscar: responder([200]) })).toBe('nao_se_aplica')
  })

  it('configuração torta do cofre não derruba a API: só o que depende dele responde o que falta', async () => {
    const antes = { ...process.env }
    Object.assign(process.env, { HEILD_ICP_CADEIA: '/nao/existe.pem', HEILD_COFRE_URL: 'nada', HEILD_COFRE_TOKEN: 'curto' })
    const outra = await ligarProcessos(sqlApi())
    const x = criarApp({ logs: false, processos: outra, relogios: false })
    try {
      expect((await ferramenta(x, token, 'conector.ver', {}, { chave: null })).status).toBe(200)
      expect((await ferramenta(x, token, 'nota.listar_entradas', { cliente_id: CLIENTE }, { chave: null })).status).toBe(200)
    } finally {
      await x.close()
      await desligarProcessos(outra)
      for (const k of ['HEILD_ICP_CADEIA', 'HEILD_COFRE_URL', 'HEILD_COFRE_TOKEN']) if (antes[k] === undefined) delete process.env[k]
        else process.env[k] = antes[k]
    }
  })

  it('o certificado que o fornecedor emite chega pela mesma porta, no arquivo único ou no par, e some da memória dela', async () => {
    const recebidos: { visto: string[]; buffers: Buffer[] }[] = []
    const falso = {
      depositar: async (_ctx: unknown, d: { certificado?: Record<string, unknown> }) => {
        const partes = Object.entries(d.certificado ?? {})
        recebidos.push({ visto: partes.map(([k, v]) => `${k}=${Buffer.isBuffer(v) ? v.toString() : String(v)}`), buffers: partes.flatMap(([, v]) => (Buffer.isBuffer(v) ? [v] : [])) })
        return { id: 'x' }
      },
    } as unknown as Cofre
    const porta = criarCofrePublico({ cofre: falso, sql: comPapel(sessoes, PAPEL_DEPOSITO), logs })
    const b64 = (x: string) => Buffer.from(x).toString('base64')
    // Outra pessoa: o limite de envios é por pessoa, e os outros testes contam com o dele.
    const deFora = await entrar(app, { escritorio_id: 'esc-horizonte', usuario_id: 'h-u3' })
    const enviar = (certificado?: object) => porta.inject({ method: 'POST', url: '/cofre/v1/credenciais', payload: { tipo: 'oauth', destino: 'banco', campos: { client_id: 'i', client_secret: 's' }, ...(certificado ? { certificado } : {}) }, headers: { authorization: `Bearer ${deFora}` } })
    const certos = [undefined, { pfx_b64: b64('arquivo'), senha: '' }, { certificado_b64: b64('o crt'), chave_b64: b64('a chave') }]
    for (const c of certos) expect((await enviar(c)).statusCode).toBe(201)
    expect(recebidos.map((r) => r.visto)).toEqual([[], ['pfx=arquivo', 'senha='], ['certificado=o crt', 'chave=a chave']])
    for (const b of recebidos.flatMap((r) => r.buffers)) expect(b.every((x) => x === 0)).toBe(true)
    // Metade de um e metade de outro não é nenhum dos dois, e a recusa não repete o que veio.
    for (const c of [{ certificado_b64: b64('o crt') }, { pfx_b64: b64('arquivo'), senha: '', chave_b64: b64('chave-secreta') }]) {
      const r = await enviar(c)
      expect(r.statusCode).toBe(400)
      expect(r.body).not.toContain(b64('chave-secreta'))
    }
    expect(recebidos).toHaveLength(3)
    await porta.close()
  })

  it('o segredo não vaza pelas portas HTTP: log, resposta e erro, no nível mais falante', async () => {
    const a1 = gerarA1({ cnpj })
    const corpo = { tipo: 'a1_cliente', cliente_id: CLIENTE, pfx_b64: a1.pfx.toString('base64'), senha: a1.senha }
    const chave = 'k'.repeat(32)
    const respostas = [
      await depositar(corpo),
      await depositar({ ...corpo, senha: `${a1.senha}-errada` }),
      await depositar({ ...corpo, tipo: 'nada' }),
      await publico.inject({ method: 'POST', url: `/cofre/v1/credenciais?senha=${a1.senha}`, payload: corpo }),
      await interno.inject({ method: 'POST', url: '/interno/v1/usar', payload: { segredo: a1.senha }, headers: { authorization: `Bearer ${TOKENS.api}` } }),
      await app.inject({ method: 'POST', url: `/v1/webhooks/nada/${chave}?t=1`, payload: '{}' }),
      await app.inject({ method: 'GET', url: `/v1/webhooks/nada/${chave}` }),
    ]
    expect(respostas.map((r) => r.statusCode)).toEqual([201, 422, 400, 401, 400, 404, 404])
    const tudo = [...registros, ...respostas.map((r) => r.body)].join('\n')
    expect(registros.length).toBeGreaterThan(20)
    expect(tudo).toContain('/v1/webhooks/nada/[chave]')
    for (const x of [...a1.segredos, a1.senha, corpo.pfx_b64.slice(0, 200), TOKENS.worker, TOKENS.api, chave]) expect(tudo).not.toContain(x)
  })

  it('nem o certificado do banco, a chave dele, a senha ou o segredo da conta', async () => {
    const c = gerarA1({ cnpj, do_banco: 'cliente', senha: 'senha-do-arquivo-do-banco' })
    const quem = await entrar(app, { escritorio_id: 'esc-horizonte', usuario_id: 'h-u1' })
    const b64 = (x: string) => Buffer.from(x).toString('base64')
    const campos = { client_id: 'conta-no-banco', client_secret: 'segredo-da-conta-no-banco' }
    const enviar = (certificado: object) => depositar({ tipo: 'oauth', destino: 'banco', campos, certificado }, quem)
    const corpos = [{ pfx_b64: c.pfx.toString('base64'), senha: c.senha }, { certificado_b64: b64(c.certificado_pem), chave_b64: b64(c.chave_pem) }]
    const respostas = [await enviar(corpos[0]!), await enviar(corpos[1]!), await enviar({ ...corpos[0]!, senha: `${c.senha}-errada` }), await enviar({ ...corpos[1]!, chave_b64: b64(c.chave_pem.slice(0, 900)) })]
    expect(respostas.map((r) => r.statusCode)).toEqual([201, 201, 422, 422])
    const [banco] = await adm`select (select string_agg(e::text, ' ') from evento e where escritorio_id = 'esc-horizonte') as eventos, (select string_agg(x::text, ' ') from credencial x where escritorio_id = 'esc-horizonte') as credenciais`
    expect(banco!.credenciais).toContain('banco')
    const tudo = [...registros, ...respostas.map((r) => r.body), JSON.stringify(banco)].join('\n')
    for (const x of [...c.segredos, c.senha!, campos.client_secret, corpos[0]!.pfx_b64!.slice(0, 200), corpos[1]!.chave_b64!.slice(0, 200), 'PRIVATE KEY']) expect(tudo).not.toContain(x)
  })

  it('webhook de conector que não existe é 404, com corpo de qualquer tipo; as outras rotas seguem lendo JSON', async () => {
    const r = await app.inject({ method: 'POST', url: `/v1/webhooks/nada/${'a'.repeat(32)}`, payload: '<x/>', headers: { 'content-type': 'text/xml' } })
    expect(r.statusCode).toBe(404)
    expect((await ferramenta(app, token, 'conector.ver', {}, { chave: null })).status).toBe(200)
  })

  it('restaurar a demonstração apaga também o que é da F4', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${token}` } })
    expect(r.statusCode).toBe(200)
    expect((await adm`select (select count(*) from nota where escritorio_id = ${ESC})::int as notas, (select count(*) from credencial where escritorio_id = ${ESC})::int as credenciais`)[0]).toEqual({ notas: 0, credenciais: 0 })
  })
})
