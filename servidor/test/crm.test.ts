import { createHmac } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { criarProcessos, FornecedorDemonstracao, type Processos } from '@heild/processos'
import { extensaoIntegrantes, instalarIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { extensaoCrm, gesEmailTriar } from '@heild/crm'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { chave, entrar, ferramenta, operacao } from './ajuda.ts'

/** E6 pela API da B1: o webhook sem sessão, as ferramentas do CRM na mesma rota e o cartão do CRM. */

const ESC = 'esc-andrade'
const HMAC = 'hmac-de-teste'
const APP_SECRET = 'app-secret-de-teste'
const VERIFICACAO = 'token-de-verificacao'
const adm = sqlAdmin()
let instalador: Processos
let proc: Processos
let app: FastifyInstance
let admin: string
let horizonte: string
const antes = { ...process.env }

const assinado = (corpo: string, o: { segredo?: string } = {}) => ({
  method: 'POST' as const,
  url: '/v1/webhooks/whatsapp_web',
  headers: { 'content-type': 'application/json', 'x-webhook-hmac': createHmac('sha512', o.segredo ?? HMAC).update(corpo).digest('hex'), 'x-webhook-hmac-algorithm': 'sha512', 'x-webhook-timestamp': String(Date.now()) },
  payload: corpo,
})
const mensagem = (sessao: string, id: string) =>
  JSON.stringify({
    id: `evt_${id}`, timestamp: Date.now(), event: 'message.any', session: sessao, engine: 'GOWS', me: null, environment: { version: '2026.11.1', engine: 'GOWS', tier: 'CORE', browser: null },
    payload: { id: `false_554199990000@c.us_${id}`, timestamp: Math.floor(Date.now() / 1000), from: '554199990000@c.us', fromMe: false, source: 'app', to: '554133330000@c.us', body: 'Olá,  tudo bem?', hasMedia: false, media: null, ack: 1, ackName: 'SERVER', replyTo: null, _data: {} },
  })

beforeAll(async () => {
  Object.assign(process.env, { HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC: HMAC, HEILD_SEGREDO_WHATSAPP_CLOUD_APP_SECRET: APP_SECRET, HEILD_SEGREDO_WHATSAPP_CLOUD_VERIFY_TOKEN: VERIFICACAO })
  // Instala o esquema da fila (é do worker); aqui ele não roda job nenhum.
  instalador = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), procedimentos: [...procedimentosDosIntegrantes, gesEmailTriar], extensoes: [extensaoIntegrantes(), extensaoCrm()] })
  proc = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, relogios: false, processos: proc })
  await instalarIntegrantes(adm as never, ESC, {})
  admin = await entrar(app, { escritorio_id: ESC, papel: 'administrador' })
  horizonte = await entrar(app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
  await adm`insert into canal (escritorio_id, id, conector, nome, endereco, ref_externa, situacao, setores_atendidos, conectado_em) values (${ESC}, 'canal-api', 'whatsapp_web', 'Principal', '554133330000', 'sessao-api', 'conectado', '{gestao_atendimento,fiscal}', now())`
})
afterAll(async () => {
  await app?.close()
  await desligarProcessos(proc)
  await instalador?.parar()
  for (const k of Object.keys(process.env)) if (!(k in antes)) delete process.env[k]
})

describe('webhook', () => {
  it('assinado, grava uma vez e não processa nada no pedido', async () => {
    const corpo = mensagem('sessao-api', 'AAA1')
    expect((await app.inject(assinado(corpo))).statusCode).toBe(200)
    expect((await app.inject(assinado(corpo))).statusCode).toBe(200)
    const l = await adm`select situacao, repeticoes, escritorio_id from webhook_recebido where canal_id = 'canal-api'`
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ situacao: 'pendente', repeticoes: 1, escritorio_id: ESC })
  })
  it('assinatura errada ou ausente: 401 sem explicar e nada gravado', async () => {
    const corpo = mensagem('sessao-api', 'BBB1')
    const r = await app.inject(assinado(corpo, { segredo: 'outra' }))
    expect(r.statusCode).toBe(401)
    expect(r.body).toBe('')
    expect((await app.inject({ method: 'POST', url: '/v1/webhooks/whatsapp_web', payload: corpo, headers: { 'content-type': 'application/json' } })).statusCode).toBe(401)
    // Um byte a mais no corpo já não é o que foi assinado.
    expect((await app.inject({ ...assinado(corpo), payload: `${corpo} ` })).statusCode).toBe(401)
    expect(await adm`select 1 from webhook_recebido where id_externo like '%BBB1%'`).toHaveLength(0)
  })
  it('formato que não é o do provedor: 400; conector que não existe: 404; corpo grande demais: recusado', async () => {
    expect((await app.inject(assinado('{"a":1}'))).statusCode).toBe(400)
    expect((await app.inject(assinado('isto não é json'))).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/v1/webhooks/outro', payload: '{}' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: '/v1/webhooks/email_local', payload: '{}' })).statusCode).toBe(404)
    const grande = await app.inject(assinado('x'.repeat(4 * 1024 * 1024 + 1)))
    expect(grande.statusCode).toBe(400)
    expect(grande.body).toMatch(/too large/i)
  })
  it('lote da Meta de 3 MB (o máximo que ela manda) entra', async () => {
    const corpo = JSON.stringify({ object: 'whatsapp_business_account', entry: [], enchimento: 'x'.repeat(3 * 1024 * 1024) })
    const r = await app.inject({ method: 'POST', url: '/v1/webhooks/whatsapp_cloud', payload: corpo, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', APP_SECRET).update(corpo).digest('hex')}` } })
    expect(r.statusCode).toBe(200)
  })
  it('sessão que não é nossa: 200 e nada guardado', async () => {
    expect((await app.inject(assinado(mensagem('sessao-de-ninguem', 'CCC1')))).statusCode).toBe(200)
    expect(await adm`select 1 from webhook_recebido where id_externo like '%CCC1%'`).toHaveLength(0)
  })
  it('desafio da Meta: devolve o desafio só com o token certo', async () => {
    const url = (token: string) => `/v1/webhooks/whatsapp_cloud?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`
    const certo = await app.inject({ method: 'GET', url: url(VERIFICACAO) })
    expect([certo.statusCode, certo.body]).toEqual([200, '1158201444'])
    expect((await app.inject({ method: 'GET', url: url('errado') })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/v1/webhooks/whatsapp_web' })).statusCode).toBe(404)
  })
  it('sem a fila ligada: 503, para o provedor tentar de novo', async () => {
    const semFila = criarApp({ logs: false, relogios: false })
    expect((await semFila.inject(assinado(mensagem('sessao-api', 'DDD1')))).statusCode).toBe(503)
    await semFila.close()
  })
  it('o JSON das outras rotas continua lido como JSON', async () => {
    expect((await ferramenta(app, admin, 'canal.listar', {}, { chave: null })).status).toBe(200)
  })
})

describe('ferramentas do CRM na rota', () => {
  it('canal do escritório aparece para ele e não para o outro', async () => {
    const meu = await ferramenta(app, admin, 'canal.listar', {}, { chave: null })
    expect(JSON.stringify(meu.corpo)).toContain('canal-api')
    const outro = await ferramenta(app, horizonte, 'canal.listar', {}, { chave: null })
    expect(outro.status).toBe(200)
    expect(JSON.stringify(outro.corpo)).not.toContain('canal-api')
  })
  it('aceite do risco guarda o IP e o navegador do pedido; a mesma chave não registra duas vezes', async () => {
    const c = (await ferramenta(app, admin, 'whatsapp_web.clausula_risco', {}, { chave: null })).corpo.dados
    const k = chave('aceite')
    const pedir = () => app.inject({ method: 'POST', url: '/v1/ferramentas/whatsapp_web.aceitar_risco', headers: { authorization: `Bearer ${admin}`, 'idempotency-key': k, 'user-agent': 'Navegador de teste' }, payload: { versao: c.versao, hash: c.hash, li_e_aceito: true } })
    const r = await pedir()
    expect(r.statusCode, r.body).toBe(200)
    expect((await pedir()).statusCode).toBe(200)
    const l = await adm`select ip, agente_navegador from aceite_risco_whatsapp where escritorio_id = ${ESC}`
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ agente_navegador: 'Navegador de teste', ip: '127.0.0.1' })
  })
  it('escrita sem Idempotency-Key é recusada', async () => {
    const r = await ferramenta(app, admin, 'canal.criar', { nome: 'Sem chave', conector: 'whatsapp_web', endereco: '+554133339999' }, { chave: null })
    expect([r.status, r.corpo.codigo]).toEqual([400, 'FALTA_CHAVE_IDEMPOTENCIA'])
  })
})

describe('porta genérica', () => {
  it('conversa e mensagem de canal não mudam por /v1/operacoes, por nome nem por linha, nem por colaborador nem por Administrador', async () => {
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-cv-porta', 'canal-api', 'fiscal', 'em_atendimento', 'Guia', 'whatsapp', now()), (${ESC}, 'zz-cv-interna', null, 'fiscal', 'em_atendimento', 'Sem canal', 'whatsapp', now())`
    const [g] = await adm`
      with marca as materialized (select set_config('heild.mensagem_do_crm', gen_random_uuid()::text, true) as id)
      insert into mensagem (id, escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo) select marca.id, ${ESC}, 'zz-cv-porta', 'entrada', 'whatsapp', 'pessoa', 'original' from marca returning id`
    const [f] = await adm`select u.id from usuario u join vinculo_setor v on v.usuario_id = u.id and v.escritorio_id = u.escritorio_id where u.escritorio_id = ${ESC} and u.papel = 'colaborador' and u.situacao = 'ativo' and v.setor_id = 'fiscal' and v.vigente_ate is null limit 1`
    const forjada = { conversa_id: 'zz-cv-porta', direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo: 'forjada', origem_externa: false }
    for (const quem of [admin, await entrar(app, { escritorio_id: ESC, usuario_id: String(f!.id) })])
      for (const c of [
        { tipo: 'operacao', operacao: 'mensagens.criar', argumentos: [forjada] },
        { tipo: 'operacao', operacao: 'mensagens.atualizar', argumentos: [g!.id, { corpo: 'trocado' }] },
        { tipo: 'operacao', operacao: 'conversas.atualizar', argumentos: ['zz-cv-porta', { cliente_id: null }] },
        { tipo: 'operacao', operacao: 'conversas.atualizar', argumentos: ['zz-cv-interna', { canal_id: 'canal-api' }] },
        { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { id: 'm-forjada', ...forjada } }], remover: [] },
        { tipo: 'linhas', gravar: [{ tabela: 'conversa', linha: { id: 'zz-cv-porta', identidade_id: 'outra' } }], remover: [] },
      ]) {
        const r = await operacao(app, quem, c)
        expect([r.status, r.corpo.codigo], JSON.stringify(c)).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
      }
    expect(await adm`select corpo from mensagem where conversa_id = 'zz-cv-porta'`).toEqual([{ corpo: 'original' }])
    expect(await adm`select 1 from entrega_mensagem where conversa_id = 'zz-cv-porta'`).toHaveLength(0)
  })
})

describe('recusa do banco', () => {
  it('anexo de remetente não confirmado: a tela recebe o motivo, não um erro interno', async () => {
    const [m] = await adm`
      with marca as materialized (select set_config('heild.mensagem_do_crm', gen_random_uuid()::text, true) as id)
      insert into mensagem (id, escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo, extras) select marca.id, ${ESC}, 'zz-cv-porta', 'entrada', 'email', 'pessoa', 'segue', '{"remetente_nao_confirmado": true}' from marca returning id`
    const [d] = await adm`select id from documento where escritorio_id = ${ESC} and mensagem_id is null order by id limit 1`
    await adm`update documento set cliente_id = null where escritorio_id = ${ESC} and id = ${d!.id}`
    await adm`update documento set mensagem_id = ${m!.id} where escritorio_id = ${ESC} and id = ${d!.id}`
    const [c] = await adm`select id from cliente where escritorio_id = ${ESC} order by id limit 1`
    const r = await operacao(app, admin, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [d!.id, { cliente_id: c!.id }] })
    expect(r.corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('o remetente do e-mail não foi confirmado') })
    expect(r.status).toBeLessThan(500)
  })
})

describe('cartão do CRM', () => {
  it('integrante pede, a pessoa certa decide pela mesma rota e a mensagem entra na saída uma vez', async () => {
    // Um contato que já escreveu: a janela existe e responder não é iniciar conversa.
    const chat = '554199990001@c.us'
    await adm`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) select ${ESC}, 'ident-api', id, 'telefone', '554199990001' from pessoa where escritorio_id = ${ESC} order by id limit 1`
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, identidade_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-cv-api', 'canal-api', 'gestao_atendimento', 'em_atendimento', 'Guia', 'ident-api', 'whatsapp', now())`
    await adm`insert into contato_canal (escritorio_id, canal_id, identidade_id, chat_id, ultima_entrada_em) values (${ESC}, 'canal-api', 'ident-api', ${chat}, now())`
    const [i] = await adm`select id from integrante where escritorio_id = ${ESC} and setor = 'gestao_atendimento' and situacao = 'ativo' limit 1`
    const r = await ferramenta(app, admin, 'conversa.responder', { conversa_id: 'zz-cv-api', texto: 'Sua guia vence dia 20.' }, { integrante: i!.id })
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    expect(r.corpo.resultado).toBe('aguardando_aprovacao')
    const cartao_id = r.corpo.cartao_id as string
    // De outro escritório: o cartão nem é visto (a B1 trata como um id próprio que falta), e o nosso segue intacto.
    const deOutro = await ferramenta(app, horizonte, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
    expect(JSON.stringify(deOutro.corpo)).not.toContain('Sua guia vence')
    expect((await adm`select status, decidido_por from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_id}`)[0]).toEqual({ status: 'pendente', decidido_por: null })
    expect(await adm`select 1 from entrega_mensagem where escritorio_id = ${ESC} and canal_id = 'canal-api'`).toHaveLength(0)
    const [k] = await adm`select pode_aprovar from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_id}`
    const [fora] = await adm`select id from usuario where escritorio_id = ${ESC} and situacao = 'ativo' and papel = 'colaborador' and not (id = any (${k!.pode_aprovar})) limit 1`
    const deFora = await ferramenta(app, await entrar(app, { escritorio_id: ESC, usuario_id: fora!.id }), 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
    expect(deFora.status).toBe(403)
    const token = await entrar(app, { escritorio_id: ESC, usuario_id: k!.pode_aprovar[0] })
    const decidir = () => ferramenta(app, token, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
    const d = await decidir()
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    expect((await decidir()).status).toBe(200)
    expect(await adm`select 1 from entrega_mensagem where escritorio_id = ${ESC} and canal_id = 'canal-api'`).toHaveLength(1)
    const cadeia = await ferramenta(app, admin, 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(cadeia.status, JSON.stringify(cadeia.corpo)).toBe(200)
    expect(JSON.stringify(cadeia.corpo)).not.toContain('"integra":false')
  })
})

describe('de onde veio o dado, pelos eventos de verdade', () => {
  it('a tarefa que o integrante concluiu, ou cujo título alguém mudou, não vira aviso sozinha', async () => {
    const tarefas = (await adm`select id, cliente_id, titulo from tarefa where escritorio_id = ${ESC} and origem = 'obrigacao' and setor_id = 'fiscal' and status = 'em_andamento' and cliente_id is not null and arquivado_em is null order by id limit 1`) as unknown as { id: string; cliente_id: string; titulo: string }[]
    const { cliente_id } = tarefas[0]!
    const novas = ['avs-pessoa', 'avs-integrante', 'avs-titulo']
    for (const id of novas) await adm`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade, competencia) values (${ESC}, ${id}, ${cliente_id}, 'fiscal', 'FIS-009', 'Transmitir PGDAS-D', 'obrigacao', 'pessoa', 'em_andamento', now(), 'normal', '2026-11')`
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Contato do aviso', 'cliente') returning id`
    await adm`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) values (${ESC}, 'ident-avs', ${p!.id}, 'telefone', '554199990077')`
    await adm`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${ESC}, ${p!.id}, ${cliente_id})`
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, identidade_id, pessoa_id, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-cv-avs', 'canal-api', 'gestao_atendimento', 'em_atendimento', 'Aviso', 'ident-avs', ${p!.id}, ${cliente_id}, 'whatsapp', now())`
    await adm`insert into contato_canal (escritorio_id, canal_id, identidade_id, chat_id, ultima_entrada_em) values (${ESC}, 'canal-api', 'ident-avs', '554199990077@c.us', now())`
    // O aceite do risco pode já ter sido dado por outro teste deste arquivo.
    const clausula = await ferramenta(app, admin, 'whatsapp_web.clausula_risco', {}, { chave: null })
    await ferramenta(app, admin, 'whatsapp_web.aceitar_risco', { versao: clausula.corpo.dados.versao, hash: clausula.corpo.dados.hash, li_e_aceito: true })
    const [configuracao_antes] = await adm`select configuracao from escritorio where id = ${ESC}`
    try {
      const mod = await ferramenta(app, admin, 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Serviço concluído', textos: ['{servico}: {situacao}.'], categoria: 'tarefa_concluida' })
      expect(mod.status, JSON.stringify(mod.corpo)).toBe(200)
      expect((await ferramenta(app, admin, 'envio_cliente.definir_pilotos', { cliente_ids: [cliente_id] })).status).toBe(200)
      expect((await ferramenta(app, admin, 'envio_cliente.configurar', { categoria: 'tarefa_concluida', modo: 'automatico' })).status).toBe(200)
      const mudou = await ferramenta(app, admin, 'tarefa.atualizar', { tarefa_id: 'avs-titulo', campos: { titulo: 'Refazer PGDAS que erramos' } })
      expect(mudou.status, JSON.stringify(mudou.corpo)).toBe(200)
      for (const [id, o] of [['avs-pessoa', {}], ['avs-integrante', { integrante: 'i-fiscal' }], ['avs-titulo', {}]] as const) {
        const r = await ferramenta(app, admin, 'tarefa.concluir', { tarefa_id: id }, o)
        expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      }
      // Só o evento conta quem agiu: a coluna, aqui, diz que foi uma pessoa.
      await adm`update tarefa set concluida_por_tipo = 'usuario' where escritorio_id = ${ESC} and id = 'avs-integrante'`
      const enviar = async (registro_id: string) => (await ferramenta(app, admin, 'mensagem.enviar_modelo', { conversa_id: 'zz-cv-avs', modelo_id: mod.corpo.dados.modelo_id, registro_id }, { integrante: 'i-atendimento' })).corpo.resultado
      expect(await enviar('avs-pessoa')).toBe('ok')
      expect(await enviar('avs-integrante')).toBe('aguardando_aprovacao')
      expect(await enviar('avs-titulo')).toBe('aguardando_aprovacao')
    } finally {
      await adm`update escritorio set configuracao = ${configuracao_antes!.configuracao === null ? null : adm.json(configuracao_antes!.configuracao)} where id = ${ESC}`
    }
  })
})
