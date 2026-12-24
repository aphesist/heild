import { createHmac, generateKeyPairSync } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { criarProcessos, FornecedorDemonstracao, type Processos, colunasDaDecisao, seloConfere, type DecisaoDoCartao } from '@heild/processos'
import { extensaoIntegrantes, instalarIntegrantes, nomeAConfirmar, procedimentosDosIntegrantes } from '@heild/integrantes'
import { extensaoCrm, gesEmailTriar } from '@heild/crm'
import { assinarCartao, assinaturaConfere } from '../src/executor/assinatura.ts'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { noEscritorio, sqlAdmin, sqlApi } from '../src/banco/pg.ts'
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
  instalador = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), procedimentos: [...procedimentosDosIntegrantes, gesEmailTriar], extensoes: [extensaoIntegrantes(), extensaoCrm({ assinatura: { assinar: assinarCartao, confere: assinaturaConfere, selar: async () => {} } })] })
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

/** O aceite do risco pode já ter sido dado por outro teste deste arquivo. */
async function aceitarRisco() {
  const { versao, hash } = (await ferramenta(app, admin, 'whatsapp_web.clausula_risco', {}, { chave: null })).corpo.dados
  await ferramenta(app, admin, 'whatsapp_web.aceitar_risco', { versao, hash, li_e_aceito: true })
}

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
  it('o token do desafio não vai para o log, nem no nível mais falante', async () => {
    const linhas: string[] = []
    const comLog = criarApp({ logs: { write: (l) => void linhas.push(l) }, relogios: false, processos: proc })
    // A rota recusa o endereço torto, e o log o grava do mesmo jeito.
    for (const caminho of ['/v1/webhooks/whatsapp_cloud', '/v1/webhooks//whatsapp_cloud', '//v1/webhooks/whatsapp_cloud', '/V1/Webhooks/whatsapp_cloud', '/v1/webhooks', '/v1/%77ebhooks/whatsapp_cloud', '/v1/webhook/whatsapp_cloud', '/outro', '/v1/webhooks/whatsapp_cloud/', '/v1/webhooks/%']) for (const token of [VERIFICACAO, 'token-errado-do-log']) await comLog.inject({ method: 'GET', url: `${caminho}?hub.mode=subscribe&hub.challenge=1&hub.verify_token=${token}` })
    // Sem o `close`, que desligaria a fila dos outros testes: aqui só o log interessa.
    const tudo = linhas.join('\n')
    expect(tudo).toContain('/v1/webhooks/whatsapp_cloud?[consulta]')
    // A chave do conector, no caminho, também não: nem com barra dobrada, outra caixa ou escapada.
    for (const u of ['/v1/webhooks/whatsapp_web/chave-secreta', '/v1//webhooks/whatsapp_web//chave-secreta', '/V1/WEBHOOKS/whatsapp_web/chave-secreta?x=1', '/v1/%77ebhooks/whatsapp_web%2Fchave-secreta']) await comLog.inject({ method: 'POST', url: u, payload: {} })
    expect(linhas.join('\n')).toContain('/v1/webhooks/whatsapp_web/[chave]')
    expect(linhas.join('\n')).not.toContain('chave-secreta')
    for (const x of [VERIFICACAO, 'token-errado-do-log', 'verify_token']) expect(tudo).not.toContain(x)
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
    // A decisão do cartão do CRM leva o selo da API, como a de qualquer outro.
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const antes = config.chaveDoCartao
    config.chaveDoCartao = privateKey
    const d = await decidir().finally(() => void (config.chaveDoCartao = antes))
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    expect((await decidir()).status).toBe(200)
    const [c] = (await adm`select ${colunasDaDecisao(adm as never)} from cartao_aprovacao c where c.escritorio_id = ${ESC} and c.id = ${cartao_id}`) as unknown as [DecisaoDoCartao & { selo: string }]
    expect([c.status, seloConfere(c, c.selo, publicKey)]).toEqual(['aprovado', true])
    expect(await adm`select 1 from entrega_mensagem where escritorio_id = ${ESC} and canal_id = 'canal-api'`).toHaveLength(1)
    const cadeia = await ferramenta(app, admin, 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(cadeia.status, JSON.stringify(cadeia.corpo)).toBe(200)
    expect(JSON.stringify(cadeia.corpo)).not.toContain('"integra":false')
  })
})

describe('de onde veio o dado, pelos eventos de verdade', () => {
  it('a tarefa que o integrante concluiu, não vira aviso sozinha; o título, de quem quer que seja, também não', async () => {
    const tarefas = (await adm`select id, cliente_id, titulo from tarefa where escritorio_id = ${ESC} and origem = 'obrigacao' and setor_id = 'fiscal' and status = 'em_andamento' and cliente_id is not null and arquivado_em is null order by id limit 1`) as unknown as { id: string; cliente_id: string; titulo: string }[]
    const { cliente_id } = tarefas[0]!
    const novas = ['avs-pessoa', 'avs-integrante', 'avs-titulo']
    for (const id of novas) await adm`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade, competencia) values (${ESC}, ${id}, ${cliente_id}, 'fiscal', 'FIS-009', 'Transmitir PGDAS-D', 'obrigacao', 'pessoa', 'em_andamento', now(), 'normal', '2026-11')`
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Contato do aviso', 'cliente') returning id`
    await adm`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) values (${ESC}, 'ident-avs', ${p!.id}, 'telefone', '554199990077')`
    await adm`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${ESC}, ${p!.id}, ${cliente_id})`
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, identidade_id, pessoa_id, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-cv-avs', 'canal-api', 'gestao_atendimento', 'em_atendimento', 'Aviso', 'ident-avs', ${p!.id}, ${cliente_id}, 'whatsapp', now())`
    await adm`insert into contato_canal (escritorio_id, canal_id, identidade_id, chat_id, ultima_entrada_em) values (${ESC}, 'canal-api', 'ident-avs', '554199990077@c.us', now())`
    await aceitarRisco()
    const [configuracao_antes] = await adm`select configuracao from escritorio where id = ${ESC}`
    try {
      const salvar = async (texto: string) => {
        const r = await ferramenta(app, admin, 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Serviço concluído', textos: [texto], categoria: 'tarefa_concluida' })
        expect(r.status, JSON.stringify(r.corpo)).toBe(200)
        return String(r.corpo.dados.modelo_id)
      }
      const [sem_titulo, com_titulo] = [await salvar('O serviço que você pediu: {situacao}.'), await salvar('{servico}: {situacao}.')]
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
      const enviar = async (registro_id: string, modelo_id = sem_titulo) => (await ferramenta(app, admin, 'mensagem.enviar_modelo', { conversa_id: 'zz-cv-avs', modelo_id, registro_id }, { integrante: 'i-atendimento' })).corpo.resultado
      expect(await enviar('avs-pessoa')).toBe('ok')
      expect(await enviar('avs-integrante')).toBe('aguardando_aprovacao')
      for (const id of ['avs-pessoa', 'avs-titulo']) expect(await enviar(id, com_titulo), id).toBe('aguardando_aprovacao')
      // O telefone que o integrante cadastra no contato, pela ferramenta de verdade: sozinho, nada vai para lá.
      const ia = { integrante: 'i-atendimento' }
      const criou = await ferramenta(app, admin, 'identidade.criar', { pessoa_id: p!.id, tipo: 'telefone', valor: '+5541988887777' }, ia)
      expect(criou.corpo.resultado, JSON.stringify(criou.corpo)).toBe('ok')
      const [novo] = await adm`select id from identidade where escritorio_id = ${ESC} and valor = '+5541988887777'`
      const mandar = () => ferramenta(app, admin, 'mensagem.enviar_modelo', { identidade_id: novo!.id, modelo_id: sem_titulo, registro_id: 'avs-pessoa' }, ia)
      const r = await mandar()
      expect(r.corpo.resultado, JSON.stringify(r.corpo)).toBe('aguardando_aprovacao')
      expect((await adm`select resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)[0]!.resumo_humano).toMatch(/\+5541988887777; ENDEREÇO NOVO, cadastrado por /)
      expect((await ferramenta(app, admin, 'identidade.confirmar', { setor: 'gestao_atendimento', identidade_id: novo!.id, valor: '+55 41 98888-7777' }, ia)).corpo.resultado).not.toBe('ok')
      expect((await ferramenta(app, admin, 'identidade.confirmar', { setor: 'gestao_atendimento', identidade_id: novo!.id, valor: '+55 41 98888-7777' })).corpo.resultado).toBe('ok')
      expect((await mandar()).corpo.resultado).toBe('ok')
      // O nome: `pessoa.atualizar` do integrante, apagando a marca, fica no registro; a leitura usa o registro.
      const aConfirmar = async () => (await noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, (tx) => tx`select ${nomeAConfirmar(tx as never, tx`p.id` as never)} as x from pessoa p where p.id = ${p!.id}`))[0]!.x
      expect(await aConfirmar()).toBeNull()
      expect((await ferramenta(app, admin, 'pessoa.atualizar', { pessoa_id: p!.id, campos: { nome: 'Caloteira Souza', extras: {} } }, ia)).corpo.resultado).toBe('ok')
      expect(await aConfirmar()).toBeTruthy()
      expect((await ferramenta(app, admin, 'pessoa.atualizar', { pessoa_id: p!.id, campos: { observacoes: 'Liga de manhã' } })).corpo.resultado).toBe('ok')
      expect(await aConfirmar()).toBeTruthy()
      expect((await ferramenta(app, admin, 'pessoa.atualizar', { pessoa_id: p!.id, campos: { nome: 'Marina Souza' } })).corpo.resultado).toBe('ok')
      expect(await aConfirmar()).toBeNull()
    } finally {
      await adm`update escritorio set configuracao = ${configuracao_antes!.configuracao === null ? null : adm.json(configuracao_antes!.configuracao)} where id = ${ESC}`
    }
  })
})

describe('com a leva 3 da fundação', () => {
  const cenario = async (n: string, cliente_id: string) => {
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, ${`Contato ${n}`}, 'cliente') returning id`
    await adm`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) values (${ESC}, ${`ident-${n}`}, ${p!.id}, 'telefone', ${`5541999000${n}`})`
    await adm`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${ESC}, ${p!.id}, ${cliente_id})`
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, identidade_id, pessoa_id, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, ${`zz-cv-${n}`}, 'canal-api', 'gestao_atendimento', 'em_atendimento', 'Teste', ${`ident-${n}`}, ${p!.id}, ${cliente_id}, 'whatsapp', now())`
    await adm`insert into contato_canal (escritorio_id, canal_id, identidade_id, chat_id, ultima_entrada_em) values (${ESC}, 'canal-api', ${`ident-${n}`}, ${`5541999000${n}@c.us`}, now())`
    await aceitarRisco()
    return `zz-cv-${n}`
  }
  const responder = (conversa_id: string, texto: string) => ferramenta(app, admin, 'conversa.responder', { conversa_id, texto })
  const fila = (conversa_id: string) => adm`select estado, erro_codigo from entrega_mensagem where escritorio_id = ${ESC} and conversa_id = ${conversa_id}`

  it.each([['cliente.arquivar', '101'], ['cliente.fundir', '102']])('%s pedido por integrante espera o cartão; aprovado, cancela o que estava na fila', async (nome, n) => {
    const [cl, destino] = await adm`select id, nome from cliente where escritorio_id = ${ESC} and arquivado_em is null and fundido_em is null order by id desc offset ${n === '101' ? 0 : 1} limit 2`
    const cv = await cenario(n, String(cl!.id))
    expect((await responder(cv, 'Bom dia.')).status).toBe(200)
    const r = await ferramenta(app, admin, nome, nome === 'cliente.fundir' ? { cliente_id: cl!.id, destino_id: destino!.id } : { cliente_id: cl!.id, motivo: 'Encerrou.' }, { integrante: 'i-atendimento' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    expect(r.corpo.resumo_humano).toContain(nome === 'cliente.fundir' ? `fundir o cliente ${cl!.nome}` : `arquivar o cliente ${cl!.nome}`)
    // Só pedido: nada muda no atendimento.
    expect(await fila(cv)).toMatchObject([{ estado: 'na_fila' }])
    const d = await ferramenta(app, admin, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })
    expect(d.status, JSON.stringify(d.corpo)).toBe(200)
    expect(await fila(cv)).toMatchObject([{ estado: 'falhou', erro_codigo: nome === 'cliente.fundir' ? 'CLIENTE_FUNDIDO' : 'CLIENTE_ARQUIVADO' }])
    const [{ cliente_id }] = (await adm`select cliente_id from conversa where escritorio_id = ${ESC} and id = ${cv}`) as unknown as [{ cliente_id: string }]
    expect(cliente_id).toBe(nome === 'cliente.fundir' ? destino!.id : cl!.id)
  })

  it('a mensagem do cliente pelo app encerra a espera e reabre a conversa; o app não muda o status', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    let n = 0
    const nova = async (status: string, responsavel_id: string | null = 'u3') => {
      const id = `zz-app-${++n}`
      await adm`insert into conversa (escritorio_id, id, setor_id, status, responsavel_id, cliente_id, canal_resposta_atual, resolvida_em, aguardando_ate, ultima_mensagem_em) values (${ESC}, ${id}, 'contabil', ${status}, ${responsavel_id}, 'c1', 'chat_app', ${status === 'resolvida' ? new Date() : null}, ${status === 'aguardando_cliente' ? new Date(Date.now() + 86_400_000) : null}, now() - interval '1 day')`
      return id
    }
    const mensagem = (conversa_id: string, x: object = {}) => ({ tabela: 'mensagem', linha: { id: `${conversa_id}-m${++n}`, conversa_id, ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Mandei agora.', origem_externa: true, ...x } })
    const gravar = (token: string, ...gravar: object[]) => operacao(app, token, { tipo: 'linhas', gravar, remover: [] })
    const linha = async (id: string) => (await adm`select status, responsavel_id, resolvida_em, aguardando_ate from conversa where escritorio_id = ${ESC} and id = ${id}`)[0]
    const volta = { resolvida_em: null, aguardando_ate: null }
    const casos = [
      ['aguardando_cliente', 'u3', { status: 'em_atendimento', responsavel_id: 'u3', ...volta }],
      ['aguardando_cliente', null, { status: 'nova', responsavel_id: null, ...volta }],
      ['resolvida', 'u3', { ...volta }],
      ['nova', null, { status: 'nova' }],
      ['aguardando_interno', 'u3', { status: 'aguardando_interno' }],
    ] as const
    for (const [status, dono, fica] of casos) {
      const id = await nova(status, dono)
      const r = await gravar(cliente, mensagem(id))
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      expect(await linha(id), status).toMatchObject(fica)
      if (status === 'resolvida') {
        expect((await linha(id))!.status).not.toBe('resolvida')
        expect((await adm`select ator_tipo from evento where escritorio_id = ${ESC} and nome = 'conversa.reabrir' and resultado_ref = ${id}`).length).toBe(1)
      }
      // Quem escreveu já recebe a conversa como ficou.
      if (status === 'aguardando_cliente') expect(r.corpo.linhas.conversa).toMatchObject([{ id, status: fica.status }])
    }
    // A ferramenta do status continua fechada a ele, e a resposta do escritório não é volta do cliente.
    const id = await nova('aguardando_cliente')
    expect((await operacao(app, cliente, { tipo: 'operacao', operacao: 'conversas.atualizar', argumentos: [id, { status: 'em_atendimento' }] })).status).toBe(403)
    expect((await gravar(admin, mensagem(id, { direcao: 'nota_interna', canal: 'sistema', autor_tipo: 'usuario' }))).status).toBe(200)
    expect(await linha(id)).toMatchObject({ status: 'aguardando_cliente' })
    // Pelo acesso do escritório (a demonstração), com a conversa no mesmo pedido, o status que a tela já mostra vale uma vez só.
    const [c] = await adm`select versao_linha from conversa where escritorio_id = ${ESC} and id = ${id}`
    const r = await gravar(admin, mensagem(id), { tabela: 'conversa', linha: { id, status: 'em_atendimento', versao_linha: Number(c!.versao_linha) } })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.linhas.conversa).toHaveLength(1)
    expect(await linha(id)).toMatchObject({ status: 'em_atendimento', ...volta })
  })

  it('a mensagem pelo app passa pela entrada única: prévia, hora e aviso são do servidor, e o cliente recebe quem fala', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    const [{ quem }] = (await adm`select v.usuario_id as quem from vinculo_setor v join usuario u on u.escritorio_id = v.escritorio_id and u.id = v.usuario_id where v.escritorio_id = ${ESC} and v.setor_id = 'contabil' and v.arquivado_em is null and u.situacao = 'ativo' order by 1 limit 1`) as unknown as [{ quem: string }]
    await adm`insert into conversa (escritorio_id, id, setor_id, status, responsavel_id, cliente_id, canal_resposta_atual, resolvida_em, ultima_mensagem_em) values (${ESC}, 'zz-unica', 'contabil', 'resolvida', ${quem}, 'c1', 'chat_app', now(), '2020-01-01')`
    const linha = { id: 'zz-unica-m1', conversa_id: 'zz-unica', ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', autor_nome: 'Quem eu quiser', corpo: 'Mandei agora.', origem_externa: false, extras: { cliente_id: 'c2', autor_nome: 'Marina' } }
    const r = await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha }], remover: [] })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [c] = await adm`select status, ultima_mensagem_em, extras->'tela'->>'previa' as previa from conversa where escritorio_id = ${ESC} and id = 'zz-unica'`
    expect(c).toMatchObject({ status: 'em_atendimento', previa: 'Mandei agora.' })
    expect(Date.now() - new Date(c!.ultima_mensagem_em as string).getTime()).toBeLessThan(60_000)
    expect(await adm`select destinatario_ids from notificacao where escritorio_id = ${ESC} and titulo = 'O cliente voltou a escrever numa conversa encerrada' and acao->>'conversa_id' = 'zz-unica'`).toMatchObject([{ destinatario_ids: [quem] }])
    const [m] = await adm`select autor_nome, extras->>'cliente_id' as cliente_id from mensagem where escritorio_id = ${ESC} and id = 'zz-unica-m1'`
    expect(m!.cliente_id).toBe('c1')
    // Sem saber que pessoa entrou, ninguém diz o nome por ela, nem o da linha nem o dos `extras`.
    expect(m!.autor_nome).toBeNull()
  })

  it('quem fala pelo app é a pessoa do login, com o nome do cadastro; ninguém escreve por outro, nem como o escritório', async () => {
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Lívia do Cadastro', 'cliente') returning id`
    const [outra] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Outra Pessoa', 'cliente') returning id`
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: String(p!.id), nome: 'Nome do login' })
    await adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-quem', 'contabil', 'em_atendimento', 'c1', 'chat_app', now())`
    const linha = { conversa_id: 'zz-quem', ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi', origem_externa: false, extras: { autor_nome: 'Receita Federal', item: { tipo: 'mensagem', de: 'cliente', autor: 'Receita Federal' } } }
    const gravar = (l: object) => operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { ...linha, ...l } }], remover: [] })
    const r = await gravar({ id: 'zz-quem-1', autor_id: outra!.id })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await adm`select autor_id, autor_nome from mensagem where escritorio_id = ${ESC} and id = 'zz-quem-1'`)[0]).toEqual({ autor_id: p!.id, autor_nome: 'Lívia do Cadastro' })
    expect((await adm`select extras->'tela'->>'previa' as previa from conversa where escritorio_id = ${ESC} and id = 'zz-quem'`)[0]!.previa).toBe('Lívia: Oi')
    for (const l of [{ direcao: 'saida' }, { direcao: 'nota_interna', canal: 'sistema' }, { direcao: 'saida', autor_tipo: 'usuario', autor_id: 'u1' }, { autor_tipo: 'usuario', autor_id: 'u1' }, { autor_tipo: 'integrante', autor_id: 'i-fiscal' }]) {
      const n = await gravar({ id: 'zz-quem-2', ...l })
      expect([n.status, n.corpo.codigo], JSON.stringify(l)).toEqual([403, 'NEGADO'])
    }
    expect(await adm`select 1 from mensagem where escritorio_id = ${ESC} and id = 'zz-quem-2'`).toHaveLength(0)
  })

  it('o separador do dia só entra com a conversa que nasce, um só, sem mais nada e com a data do servidor; não é a última mensagem', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    let n = 0
    const nascer = async (...linhas: object[]) => {
      const id = `zz-dia-${++n}`
      const conversa = { id, setor_id: 'contabil', status: 'nova', cliente_id: 'c1', canal_resposta_atual: 'chat_app', etiquetas: [], ultima_mensagem_em: new Date().toISOString() }
      const r = await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'conversa', linha: conversa }, ...linhas.map((l, i) => ({ tabela: 'mensagem', linha: { id: `${id}-dia-${i + 1}`, conversa_id: id, ...l } }))], remover: [] })
      return { id, r }
    }
    const item = { tipo: 'dia', texto: 'Hoje' }
    const dia = { ordem: 1, direcao: 'saida', canal: 'sistema', autor_tipo: 'sistema', corpo: 'Hoje', origem_externa: false, extras: { item }, criado_em: '2020-01-01T00:00:00.000Z' }
    const { id, r } = await nascer({ ...dia, ordem: 99 })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [m] = await adm`select criado_em, ordem, autor_id, autor_nome from mensagem where escritorio_id = ${ESC} and conversa_id = ${id}`
    expect(m).toMatchObject({ ordem: 1, autor_id: null, autor_nome: null })
    expect(Math.abs(Date.now() - new Date(m!.criado_em as string).getTime())).toBeLessThan(60_000)
    const naLista = async () => (await ferramenta(app, admin, 'conversa.listar', { visao: 'tela', cliente_id: 'c1', setor: 'contabil', limite: 100 }, { chave: null })).corpo.dados.linhas.find((x: { id: string }) => x.id === id)
    expect(await naLista()).toMatchObject({ ultima_direcao: null, ultima_previa: null })
    // Na conversa que já existe, não entra outro; nem dois na que nasce, nem com outro texto ou campo.
    const outro = await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { ...dia, id: `${id}-dia-2`, conversa_id: id } }], remover: [] })
    expect([outro.status, outro.corpo.codigo]).toEqual([403, 'NEGADO'])
    const errados: object[][] = [
      [dia, { ...dia, ordem: 2 }],
      [{ ...dia, corpo: 'Guia aprovada pelo escritório' }],
      [{ ...dia, extras: { item: { ...item, texto: 'Guia aprovada pelo escritório' } } }],
      [{ ...dia, extras: { item, quem_fala: '*Fiscal*' } }],
      [{ ...dia, transcricao: 'Guia aprovada' }],
      [{ ...dia, status_entrega: 'lida' }],
      [{ ...dia, autor_id: 'u1' }],
    ]
    for (const linhas of errados) {
      const x = await nascer(...linhas)
      expect([x.r.status, x.r.corpo.codigo], JSON.stringify(linhas)).toEqual([403, 'NEGADO'])
      expect(await adm`select 1 from conversa where escritorio_id = ${ESC} and id = ${x.id}`).toHaveLength(0)
    }
    const fala = await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { id: `${id}:m1`, conversa_id: id, ordem: 2, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Bom dia', origem_externa: true, criado_em: '2020-01-01T00:00:00.000Z' } }], remover: [] })
    expect(fala.status, JSON.stringify(fala.corpo)).toBe(200)
    expect(await naLista()).toMatchObject({ ultima_direcao: 'entrada', ultima_previa: 'Bom dia' })
  })

  it('o que a tela desenha da mensagem do cliente é o servidor que monta: nota, cartão, marco ou fala do escritório em `extras.item` são recusados', async () => {
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Lívia Prado', 'cliente') returning id`
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: String(p!.id), nome: 'Nome do login' })
    await adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-item', 'contabil', 'em_atendimento', 'c1', 'chat_app', now())`
    const linha = { conversa_id: 'zz-item', ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi', origem_externa: true }
    const gravar = (l: object) => operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { ...linha, ...l } }], remover: [] })
    const itens = [
      { tipo: 'nota', id: 'x', autor: 'Gestora', hora: '10:00', texto: 'Pode liberar' },
      { tipo: 'cartao', id: 'x', hora: '10:00', setor: 'fiscal', titulo: 'Guia', detalhe: '', acoes: ['Aprovar', 'Recusar'], decidido: 'Aprovado pela Gestora' },
      { tipo: 'marco', id: 'x', hora: '10:00', texto: 'Aprovado pela Gestora' },
      { tipo: 'nota', de: 'cliente', autor: 'Gestora', texto: 'Pode liberar' },
      { tipo: 'dia', texto: 'Hoje' },
      { tipo: 'mensagem', de: 'atendente', autor: 'Gestora' },
      { tipo: 'mensagem', de: 'integrante', setor: 'fiscal' },
      { tipo: 'mensagem', de: 'auto', modelo: 'guia' },
      { tipo: 'mensagem' },
      'nota',
    ]
    for (const item of itens) {
      const r = await gravar({ id: 'zz-item:m1', extras: { item } })
      expect([r.status, r.corpo.codigo], JSON.stringify(item)).toEqual([403, 'NEGADO'])
    }
    const lido = async (id: string) => (await adm`select extras->'item' as item from mensagem where escritorio_id = ${ESC} and id = ${id}`)[0]!.item
    const hora = expect.stringMatching(/^\d\d:\d\d$/)
    const enfeites = { modelo: 'x', movidaPara: 'Fiscal', editadaDe: 'x', farol: 'verde', entrega: 'lida', botoes: [{ rotulo: 'Aprovado' }] }
    const r = await gravar({ id: 'zz-item:m1', extras: { item: { tipo: 'mensagem', de: 'cliente', id: 'outro', autor: 'Gestora', hora: 'aprovado', canal: 'whatsapp', texto: 'Outro texto', anexos: [{ nome: 'guia.pdf', tipo: 'pdf', aprovado: true }], audio: { duracao: '0:05', transcricao: 'Oi' }, ...enfeites } } })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await lido('zz-item:m1')).toEqual({ tipo: 'mensagem', de: 'cliente', id: 'm1', autor: 'Lívia', hora, canal: 'app', texto: 'Oi', anexos: [{ nome: 'guia.pdf', tipo: 'pdf' }], audio: { duracao: '0:05', transcricao: 'Oi' } })
    // Sem item, a tela desenharia uma nota: ele nasce aqui.
    expect((await gravar({ id: 'zz-item-2' })).status).toBe(200)
    expect(await lido('zz-item-2')).toEqual({ tipo: 'mensagem', de: 'cliente', id: 'zz-item-2', autor: 'Lívia', hora, canal: 'app', texto: 'Oi' })
    // Nem depois de gravada, a dele ou a do escritório.
    await adm`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo) values (${ESC}, 'zz-item-3', 'zz-item', 'saida', 'chat_app', 'usuario', 'Do escritório')`
    for (const id of ['zz-item:m1', 'zz-item-3']) {
      const [{ versao_linha }] = (await adm`select versao_linha from mensagem where escritorio_id = ${ESC} and id = ${id}`) as unknown as [{ versao_linha: string }]
      const m = await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { id, versao_linha: Number(versao_linha), extras: { item: itens[1] } } }], remover: [] })
      expect([m.status, m.corpo.codigo], id).toEqual([403, 'FORA_DO_APP_CLIENTE'])
    }
  })

  it('pela conversa transferida, a mensagem do app vai para a que continua dela, e a resposta diz isso', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    await adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-antiga', 'contabil', 'em_atendimento', 'c1', 'chat_app', now())`
    const t = await ferramenta(app, admin, 'conversa.transferir', { conversa_ids: ['zz-antiga'], setor: 'fiscal' })
    expect(t.status, JSON.stringify(t.corpo)).toBe(200)
    const nova = t.corpo.dados.transferidas[0].conversa_id as string
    const msg = (id: string) => ({ tabela: 'mensagem', linha: { id, conversa_id: 'zz-antiga', ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Continuo por aqui.', origem_externa: false } })
    const r = await operacao(app, cliente, { tipo: 'linhas', gravar: [msg('zz-antiga-m1'), msg('zz-antiga-m2')], remover: [] })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await adm`select conversa_id from mensagem where escritorio_id = ${ESC} and id in ('zz-antiga-m1', 'zz-antiga-m2')`).toMatchObject([{ conversa_id: nova }, { conversa_id: nova }])
    expect(await adm`select id, status, (extras->'tela'->>'naoLidas')::int as nao_lidas from conversa where escritorio_id = ${ESC} and id in ('zz-antiga', ${nova}) order by setor_id`).toMatchObject([{ id: 'zz-antiga', status: 'resolvida' }, { id: nova, status: 'nova', nao_lidas: 2 }])
    expect(r.corpo.linhas.conversa.map((x: { id: string }) => x.id).sort()).toEqual(['zz-antiga', nova].sort())
  })

  it('a tela regrava a mensagem que chegou sem saber de quem ela é: grava, e o que o banco guardou fica; trocar o cliente dela é recusado', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    await adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-regrava', 'contabil', 'nova', 'c1', 'chat_app', now())`
    const linha = { id: 'zz-regrava-m1', conversa_id: 'zz-regrava', ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi', origem_externa: false, extras: { item: { tipo: 'mensagem', de: 'cliente', texto: 'Oi' } } }
    expect((await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha }], remover: [] })).status).toBe(200)
    const daLinha = async () => (await adm`select * from mensagem where escritorio_id = ${ESC} and id = 'zz-regrava-m1'`)[0]!
    const guardada = await daLinha()
    const regravar = (extras: object) => operacao(app, admin, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { ...JSON.parse(JSON.stringify(guardada)), extras } }], remover: [] })
    const r = await regravar({ item: { texto: 'Oi', lida: true } })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await daLinha()).toMatchObject({ autor_nome: guardada.autor_nome, extras: { item: { lida: true }, cliente_id: 'c1', cliente_certo: true } })
    expect((await regravar({ item: {}, cliente_id: 'c2', cliente_certo: true })).status).toBeGreaterThanOrEqual(400)
    expect((await daLinha()).extras.cliente_id).toBe('c1')
  })

  it('o interesse em serviço extra, com o token do cliente: pede, lê de volta, repete e recebe o mesmo; o do escritório não pede', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    const pedir = (token: string) => ferramenta(app, token, 'servico_extra.registrar_interesse', { servico_id: 'licitacao' })
    const [um, dois] = [await pedir(cliente), await pedir(cliente)]
    expect(um.status, JSON.stringify(um.corpo)).toBe(200)
    expect(um.corpo.dados).toMatchObject({ ja_aberto: false, interesse: { servico_id: 'licitacao' } })
    expect(dois.corpo.dados).toMatchObject({ ja_aberto: true, interesse: { id: um.corpo.dados.interesse.id } })
    const lidos = await ferramenta(app, cliente, 'servico_extra.meus_interesses', {}, { chave: null })
    expect(lidos.corpo.dados.interesses).toMatchObject([{ servico_id: 'licitacao' }])
    const outro = await entrar(app, { escritorio_id: ESC, cliente_id: 'c2' })
    expect((await ferramenta(app, outro, 'servico_extra.meus_interesses', {}, { chave: null })).corpo.dados.interesses).toEqual([])
    expect((await pedir(admin)).status).toBe(403)
    expect((await ferramenta(app, cliente, 'servico_extra.interesses', {}, { chave: null })).status).toBe(403)
    expect((await ferramenta(app, admin, 'servico_extra.interesses', {}, { chave: null })).corpo.dados.interesses).toMatchObject([{ cliente_id: 'c1', servico_id: 'licitacao' }])
  })

  it('o cartão do CRM não se decide pelo caminho do executor: 4xx, e nada executa', async () => {
    const [cl] = await adm`select id from cliente where escritorio_id = ${ESC} and arquivado_em is null and fundido_em is null order by id limit 1`
    const cv = await cenario('104', String(cl!.id))
    const pedido = await ferramenta(app, admin, 'conversa.responder', { conversa_id: cv, texto: 'Do integrante.' }, { integrante: 'i-atendimento' })
    // Por fora dos gatilhos, como quem tomou o banco.
    const porFora = (campos: object) => adm.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`update cartao_aprovacao set ${t(campos as never)} where escritorio_id = ${ESC} and id = ${pedido.corpo.cartao_id}`
    })
    const [{ argumentos }] = (await adm`select argumentos from cartao_aprovacao where escritorio_id = ${ESC} and id = ${pedido.corpo.cartao_id}`) as unknown as [{ argumentos: object }]
    await porFora({ pedido_por_tipo: 'sistema', pedido_por_id: null, usuario_dono_id: null })
    const decidir = [
      () => operacao(app, admin, { tipo: 'operacao', operacao: 'cartoes.decidir', argumentos: [pedido.corpo.cartao_id, 'aprovado'] }),
      () => ferramenta(app, admin, 'aprovacao.decidir', { cartao_id: pedido.corpo.cartao_id, decisao: 'aprovado' }),
    ]
    // Como cartão do CRM e, com um comando dentro, como quem quer passar pelo executor.
    for (const extra of [{}, { rotulo: 'clientes.arquivar', comando: { tipo: 'operacao', operacao: 'clientes.arquivar', argumentos: [cl!.id] } }]) {
      await porFora({ argumentos: adm.json({ ...argumentos, ...extra } as never) })
      for (const d of decidir) {
        const r = await d()
        expect(r.status, JSON.stringify(r.corpo)).toBeGreaterThanOrEqual(400)
        expect(r.status).toBeLessThan(500)
      }
    }
    expect((await adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${pedido.corpo.cartao_id}`)[0]!.status).toBe('pendente')
    expect((await adm`select arquivado_em from cliente where escritorio_id = ${ESC} and id = ${cl!.id}`)[0]!.arquivado_em).toBeNull()
    expect(await fila(cv)).toEqual([])
  })

  it('a escrita e a decisão que passam do prazo do pedido respondem 503 e não gravam depois; a mesma chave repete', async () => {
    const [cl] = await adm`select id from cliente where escritorio_id = ${ESC} and arquivado_em is null and fundido_em is null order by id limit 1`
    const cv = await cenario('103', String(cl!.id))
    const pedido = await ferramenta(app, admin, 'conversa.responder', { conversa_id: cv, texto: 'Do integrante.' }, { integrante: 'i-atendimento' })
    expect(pedido.status, JSON.stringify(pedido.corpo)).toBe(202)
    const saidas = async () => (await adm`select 1 from mensagem where escritorio_id = ${ESC} and conversa_id = ${cv} and direcao = 'saida'`).length
    const k = chave('prazo')
    const rotas = [
      () => ferramenta(app, admin, 'conversa.responder', { conversa_id: cv, texto: 'Da pessoa.' }, { chave: k }),
      () => ferramenta(app, admin, 'aprovacao.decidir', { cartao_id: pedido.corpo.cartao_id, decisao: 'aprovado' }),
    ]
    const era = { tempoPedidoMs: config.tempoPedidoMs, pgTempoConsultaMs: config.pgTempoConsultaMs }
    await adm.unsafe(`create function teste_dormir_crm() returns trigger language plpgsql as $$ begin perform pg_sleep(1.3); return new; end $$; create trigger teste_lento_crm before insert on mensagem for each row execute function teste_dormir_crm()`)
    Object.assign(config, { tempoPedidoMs: 2_000, pgTempoConsultaMs: 500 })
    try {
      for (const rota of rotas) {
        const r = await rota()
        expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([503, 'SERVICO_INDISPONIVEL'])
        expect(r.corpo.mensagem).toMatch(/nada foi gravado/)
      }
      await new Promise((r) => setTimeout(r, 1_500))
      expect(await saidas()).toBe(0)
    } finally {
      Object.assign(config, era)
      await adm.unsafe('drop function teste_dormir_crm() cascade')
    }
    for (const rota of rotas) expect((await rota()).status).toBe(200)
    expect(await saidas()).toBe(2)
  }, 30_000)
})

describe('sigilo: o que cada conta recebe do CRM', () => {
  const TABELAS = ['contato_cliente', 'canal', 'aceite_risco_whatsapp', 'ritmo_canal', 'contato_canal', 'fluxo_atendimento', 'fluxo_versao', 'execucao_fluxo', 'modelo_mensagem', 'mensagem_versao', 'webhook_recebido', 'entrega_mensagem']
  const sincronizar = async (token: string) => {
    const r = await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${token}` } })
    expect(r.statusCode, r.body).toBe(200)
    return r.json() as { tabelas: Record<string, Record<string, unknown>[]> }
  }
  let dp: string, fiscal: string, cliente: string, cartao_id: string
  const SEGREDO = 'A rescisão da Paula ficou em aberto'
  beforeAll(async () => {
    await aceitarRisco()
    fiscal = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
    dp = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
    cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c2' })
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Contato do DP', 'cliente') returning id`
    await adm`insert into identidade (escritorio_id, id, pessoa_id, tipo, valor) values (${ESC}, 'ident-sig', ${p!.id}, 'telefone', '554199990088')`
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, identidade_id, pessoa_id, cliente_id, canal_resposta_atual, ultima_mensagem_em, resumo, extras) values (${ESC}, 'zz-cv-sig', 'canal-api', 'dp', 'em_atendimento', 'Rescisão', 'ident-sig', ${p!.id}, 'c1', 'whatsapp', now(), ${SEGREDO}, ${adm.json({ rascunho: { texto: SEGREDO } })})`
    await adm`insert into contato_canal (escritorio_id, canal_id, identidade_id, chat_id, ultima_entrada_em) values (${ESC}, 'canal-api', 'ident-sig', '554199990088@c.us', now())`
    const r = await ferramenta(app, admin, 'conversa.responder', { conversa_id: 'zz-cv-sig', texto: SEGREDO })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const k = await ferramenta(app, admin, 'conversa.responder', { conversa_id: 'zz-cv-sig', texto: SEGREDO }, { integrante: 'i-dp' })
    expect(k.status, JSON.stringify(k.corpo)).toBe(202)
    cartao_id = String(k.corpo.cartao_id)
  })

  it('a conversa do DP, a mensagem, o cartão e a trilha dela vão ao DP, e nada disso ao Fiscal nem a outro cliente', async () => {
    const doDp = await sincronizar(dp)
    expect(doDp.tabelas.conversa!.map((x) => x.id)).toContain('zz-cv-sig')
    expect(doDp.tabelas.mensagem!.filter((x) => x.conversa_id === 'zz-cv-sig')).toHaveLength(1)
    expect(doDp.tabelas.cartao_aprovacao!.map((x) => x.id)).toContain(cartao_id)
    for (const [quem, token] of [['fiscal', fiscal], ['cliente', cliente]] as const) {
      const f = JSON.stringify(await sincronizar(token))
      for (const x of [SEGREDO, 'zz-cv-sig', cartao_id]) expect(f, `${quem}: ${x}`).not.toContain(x)
    }
    // A trilha se lê pela ferramenta, e nem ao DP ela mostra o texto da mensagem.
    const trilha = async (token: string) => JSON.stringify((await ferramenta(app, token, 'evento.listar', { resultado_ref: cartao_id }, { chave: null })).corpo.dados.linhas)
    expect(await trilha(dp)).toContain('Pediu aprovação: enviar uma mensagem ao cliente')
    expect(await trilha(dp)).not.toContain(SEGREDO)
    expect(await trilha(fiscal)).toBe('[]')
    // À pessoa da própria empresa, a conversa vai sem o resumo e sem o rascunho; a mensagem, só pela ferramenta do app dela.
    const dela = await sincronizar(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' }))
    expect(JSON.stringify(dela)).not.toContain(SEGREDO)
  })
  it('quem não tem o setor da conversa não escreve nela pela gravação da tela, nem pelo integrante; quem tem, escreve', async () => {
    const bpo = await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' })
    const gravar = (token: string, id: string, mais = {}) =>
      operacao(app, token, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: { id, conversa_id: 'cv2', direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo: 'Escrita da tela', origem_externa: false } }], remover: [] }, mais)
    expect((await adm`select setor_id, canal_id from conversa where escritorio_id = ${ESC} and id = 'cv2'`)[0]).toEqual({ setor_id: 'dp', canal_id: null })
    for (const mais of [{}, { integrante: 'i-bpo' }]) {
      const r = await gravar(bpo, 'zz-m-sem-setor', mais)
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'SEM_SETOR'])
    }
    const r = await gravar(dp, 'zz-m-do-dp')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await adm`select id from mensagem where escritorio_id = ${ESC} and id in ('zz-m-sem-setor', 'zz-m-do-dp')`).map((x) => x.id)).toEqual(['zz-m-do-dp'])
  })
  it('religada a outro cliente, a conta dele não recebe o resumo, o assunto nem os avisos da conversa de origem', async () => {
    const DO_C1 = ['Distrato do sócio Bruno', 'Bruno saiu devendo ao caixa', 'Combinar por fora com o Bruno']
    const [p] = await adm`select id from pessoa where escritorio_id = ${ESC} and nome = 'Contato do DP'`
    await adm`insert into conversa (escritorio_id, id, canal_id, setor_id, status, assunto, identidade_id, pessoa_id, cliente_id, canal_resposta_atual, ultima_mensagem_em, resumo, extras) values (${ESC}, 'zz-cv-origem', 'canal-api', 'gestao_atendimento', 'em_atendimento', ${DO_C1[0]!}, 'ident-sig', ${p!.id}, 'c1', 'whatsapp', now(), ${DO_C1[1]!}, ${adm.json({ rascunho: { texto: DO_C1[2] } })})`
    try {
      const t = await ferramenta(app, admin, 'conversa.transferir', { conversa_ids: ['zz-cv-origem'], setor: 'fiscal', usuario_id: 'u7', motivo: DO_C1[2] })
      expect(t.status, JSON.stringify(t.corpo)).toBe(200)
      const nova = String((await adm`select id from conversa where escritorio_id = ${ESC} and conversa_anterior_id = 'zz-cv-origem'`)[0]!.id)
      const avisos = await adm`select id from notificacao where escritorio_id = ${ESC} and acao::text like ${`%${nova}%`}`
      expect(avisos.length).toBeGreaterThan(0)
      const r = await ferramenta(app, admin, 'conversa.ligar_cliente', { conversa_id: nova, cliente_id: 'c2' })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      expect((await adm`select cliente_id from conversa where escritorio_id = ${ESC} and id = any(${['zz-cv-origem', nova]})`).map((x) => x.cliente_id)).toEqual(['c2', 'c2'])
      const f = await sincronizar(cliente)
      // As conversas chegam a ela; o que a equipe escreveu nelas, não.
      expect(f.tabelas.conversa!.map((x) => x.id)).toEqual(expect.arrayContaining(['zz-cv-origem', nova]))
      for (const x of [...DO_C1, ...avisos.map((a) => String(a.id))]) expect(JSON.stringify(f), x).not.toContain(x)
    } finally {
      // Os arquivos dividem o banco, e a conversa nova tem id sorteado: outro teste que pega "a primeira" cairia nela.
      await adm.begin(async (tx) => {
        await tx`set local session_replication_role = replica`
        const daqui = (await tx`select id from conversa where escritorio_id = ${ESC} and 'zz-cv-origem' in (id, conversa_anterior_id)`).map((x) => String(x.id))
        for (const { t } of await tx`select c.table_name as t from information_schema.columns c join information_schema.tables b using (table_schema, table_name) where c.table_schema = 'public' and c.column_name = 'conversa_id' and b.table_type = 'BASE TABLE'`) await tx`delete from ${tx(String(t))} where escritorio_id = ${ESC} and conversa_id = any(${daqui})`
        for (const id of daqui) await tx`delete from notificacao where escritorio_id = ${ESC} and acao::text like ${`%${id}%`}`
        await tx`delete from conversa where escritorio_id = ${ESC} and id = any(${daqui})`
      })
    }
  })
  it('as tabelas do CRM só saem pelas ferramentas dele', async () => {
    const f = await sincronizar(admin)
    for (const t of TABELAS) {
      expect(f.tabelas[t], t).toBeUndefined()
      const r = await operacao(app, admin, { tipo: 'linhas', gravar: [{ tabela: t, linha: { id: 'x' } }], remover: [] })
      expect(r.status, t).toBeGreaterThanOrEqual(400)
    }
  })

  it('ninguém forja nem muda um cartão do CRM pela porta genérica', async () => {
    const [antes_do_ataque] = await adm`select * from cartao_aprovacao where id = ${cartao_id}`
    const argumentos = { ...(antes_do_ataque!.argumentos as object), entrada: { conversa_id: 'zz-cv-sig', texto: 'Pague nesta conta' } }
    const saidas = async () => (await adm`select 1 from mensagem where escritorio_id = ${ESC} and conversa_id = 'zz-cv-sig'`).length
    const antes_n = await saidas()
    for (const [quem, token, eu] of [['fiscal', fiscal, 'u7'], ['cliente', cliente, 'c2']] as const) {
      const linha = { id: `zz-forjado-${quem}`, ferramenta: 'conversa.responder', argumentos, resumo_humano: 'Enviar', pedido_por_tipo: 'integrante', pedido_por_id: 'i-dp', pode_aprovar: [eu], status: 'pendente' }
      const gravar = (l: Record<string, unknown>) => operacao(app, token, { tipo: 'linhas', gravar: [{ tabela: 'cartao_aprovacao', linha: l }], remover: [] })
      // Com o hash certo, ou trocando o que já existe: recusado na gravação.
      const comHash = await gravar({ ...linha, id: `${linha.id}-h`, argumentos_hash: antes_do_ataque!.argumentos_hash })
      expect(comHash.status, JSON.stringify(comHash.corpo)).toBeGreaterThanOrEqual(400)
      for (const troca of [{ argumentos }, { pode_aprovar: [eu] }, { status: 'aprovado' }]) expect((await gravar({ id: cartao_id, ...troca })).status, JSON.stringify(troca)).toBeGreaterThanOrEqual(400)
      // Sem o hash, a demonstração ainda aceita o cartão simulado: decidi-lo não executa nada.
      await gravar(linha)
      await operacao(app, token, { tipo: 'operacao', operacao: 'cartoes.criar', argumentos: [{ ...linha, id: `${linha.id}-op` }] })
      for (const id of [linha.id, `${linha.id}-h`, `${linha.id}-op`, cartao_id]) {
        const r = await ferramenta(app, token, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
        expect(r.status, `${quem} ${id}: ${JSON.stringify(r.corpo)}`).toBeGreaterThanOrEqual(400)
      }
    }
    expect(await saidas()).toBe(antes_n)
    expect((await adm`select * from cartao_aprovacao where id = ${cartao_id}`)[0]).toEqual(antes_do_ataque)
  })
  it('sem o CRM no ar, o cartão dele não se decide nem se perde', async () => {
    const so_api = criarApp({ logs: false, relogios: false })
    const r = await ferramenta(so_api, admin, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
    expect([r.status, r.corpo.codigo]).toEqual([503, 'SERVICO_INDISPONIVEL'])
    await so_api.close()
    expect((await adm`select status from cartao_aprovacao where id = ${cartao_id}`)[0]!.status).toBe('pendente')
    expect((await ferramenta(app, admin, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado', argumentos_editados: { texto: 'Está resolvido.' } })).corpo).toMatchObject({ dados: { status: 'editado_e_aprovado' } })
  })
  it('a mensagem gravada pelo executor tem o setor e o cliente da conversa, no cartão e na trilha, sem o corpo', async () => {
    const corpo = 'Texto que só a conversa mostra'
    const criar = (o: { integrante?: string }) => operacao(app, admin, { tipo: 'operacao', operacao: 'mensagens.criar', argumentos: [{ conversa_id: 'zz-cv-app', direcao: 'saida', canal: 'chat_app', autor_tipo: 'usuario', corpo }] }, o)
    await adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-cv-app', 'dp', 'em_atendimento', 'c1', 'chat_app', now())`
    const k = await criar({ integrante: 'i-dp' })
    expect(k.status, JSON.stringify(k.corpo)).toBe(202)
    expect((await adm`select argumentos->'alvo' as alvo from cartao_aprovacao where id = ${k.corpo.cartao_id}`)[0]!.alvo).toMatchObject({ setor_id: 'dp', cliente_id: 'c1' })
    const r = await criar({})
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [e] = await adm`select setor_id, cliente_id, texto from evento where escritorio_id = ${ESC} and id = ${r.corpo.evento_id}`
    expect(e).toMatchObject({ setor_id: 'dp', cliente_id: 'c1' })
    expect(e!.texto).not.toContain('Texto que')
  })
})
