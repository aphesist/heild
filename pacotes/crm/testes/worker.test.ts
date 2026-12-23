import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import path from 'node:path'
import { PgBoss } from 'pg-boss'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { semear } from '../../integrantes/testes/ambiente.ts'
import { sqlDoLogin } from '../../../servidor/src/banco/logins.ts'
import { prepararBanco, urlDeTeste } from './banco-teste.ts'

/**
 * A publicação e o worker de verdade (`npm run publicar` e `npm run worker`, em @heild/crm), num banco só
 * deles, o worker com o login `app_worker`, que não é dono de nada. Ele roda no lugar do de Notas: o que não
 * for registrado aqui deixa de rodar, sem erro nenhum. As listas são escritas à mão de propósito.
 */
const BANCO = 'heild_e6_worker'
const EXTENSOES = ['integrantes', 'crm', 'conectores-abertos', 'conectores', 'notas']
const LOGIN = urlDeTeste(BANCO).replace('postgres@', 'app_worker:app_worker_local@')
const FILAS = {
  motor: ['cartao.expirar', 'evento.despachar', 'execucao.admitir', 'operario.executar', 'procedimento.falha', 'procedimento.iniciar', 'procedimento.passo'],
  integrantes: ['assistente.rotear', 'atendimento.triagem_retomar'],
  crm: ['crm.email_triar', 'crm.lembrete', 'crm.midia', 'crm.triar'],
  conectores: ['conector.agendar', 'conector.capturar', 'conector.lacuna', 'conector.pedido', 'conector.processar', 'conector.ronda'],
}
const raiz = path.resolve(import.meta.dirname, '..')
let apagar: () => void
let processo: ChildProcess
let saida = ''
let sem_publicar = ''
let sql: postgres.Sql

beforeAll(async () => {
  apagar = prepararBanco(BANCO)
  sql = postgres(urlDeTeste(BANCO), { max: 1, onnotice: () => {} })
  // Só o simulado: nenhuma variável de fornecedor passa ao processo.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HEILD_IA|ANTHROPIC)/.test(k)))
  // O mesmo login que a migração da API cria (servidor/src/banco/migrar.ts).
  await sql.unsafe(sqlDoLogin('worker', 'app_worker_local', { trocar_senha: false }))
  const cedo = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], { cwd: raiz, env: { ...env, HEILD_PG_URL_WORKER: LOGIN, HEILD_WORKER_LOCAL: '1' }, encoding: 'utf8', timeout: 60_000 })
  sem_publicar = cedo.stderr
  const pub = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/publicar.ts'], { cwd: raiz, env: { ...env, DATABASE_URL: urlDeTeste(BANCO), HEILD_WORKER_LOCAL: '' }, encoding: 'utf8', timeout: 60_000 })
  expect(pub.status, pub.stderr).toBe(0)
  processo = spawn(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], { cwd: raiz, env: { ...env, HEILD_PG_URL_WORKER: LOGIN, HEILD_WORKER_LOCAL: '1' } })
  for (const s of [processo.stdout!, processo.stderr!]) s.on('data', (b: Buffer) => void (saida += b))
  await vi.waitFor(() => expect(saida).toContain('Worker no ar'), { timeout: 60_000, interval: 100 })
})
afterAll(async () => {
  if (processo?.exitCode === null) {
    const fim = new Promise((r) => processo.once('exit', r))
    processo.kill('SIGTERM')
    await fim
  }
  await sql?.end()
  apagar?.()
})

const PAR = generateKeyPairSync('ed25519')
const PUBLICA = PAR.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const PRIVADA = PAR.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const SEGREDO = randomBytes(32).toString('hex')
/** O programa de verdade, só com as variáveis dadas: o que ele diz ao não subir. */
function recusa(extra: Record<string, string>) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HEILD_|NODE_ENV$|VITEST|ANTHROPIC)/.test(k)))
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], { cwd: raiz, env: { ...env, HEILD_PG_URL_WORKER: LOGIN, HEILD_DEMONSTRACAO: '0', HEILD_SEGREDO_TOKEN: SEGREDO, ...extra }, encoding: 'utf8', timeout: 60_000 })
  expect(r.stdout).not.toContain('Worker no ar')
  expect(r.status).toBe(1)
  return r.stderr
}
it.each([
  ['sem declarar o desenvolvimento', {}],
  ['com NODE_ENV=production, mesmo declarado', { NODE_ENV: 'production', HEILD_WORKER_LOCAL: '1' }],
  ['com o banco em outra máquina, mesmo declarado', { HEILD_WORKER_LOCAL: '1', HEILD_PG_URL_WORKER: 'postgres://heild@banco.exemplo.invalid/heild' }],
])('%s, não sobe sem o segredo dos cartões nem sem a chave pública da decisão', (_, extra) => {
  expect(recusa(extra)).toContain('Defina HEILD_SEGREDO_CARTAO_SISTEMA')
  expect(recusa({ ...extra, HEILD_SEGREDO_CARTAO_SISTEMA: SEGREDO })).toContain('Defina HEILD_CARTAO_CHAVE_PUBLICA')
}, 60_000)
it('não sobe com a chave privada: quem confere a decisão não pode assiná-la', () => {
  expect(recusa({ HEILD_SEGREDO_CARTAO_SISTEMA: SEGREDO, HEILD_CARTAO_CHAVE_PUBLICA: PUBLICA, HEILD_CARTAO_CHAVE_PRIVADA: PRIVADA })).toContain('Tire HEILD_CARTAO_CHAVE_PRIVADA')
})
it('não sobe com o segredo dos cartões da API: com ele, o worker pediria em nome de qualquer um', () => {
  expect(recusa({ HEILD_SEGREDO_CARTAO_SISTEMA: SEGREDO, HEILD_SEGREDO_CARTAO: SEGREDO, HEILD_CARTAO_CHAVE_PUBLICA: PUBLICA })).toContain('Tire HEILD_SEGREDO_CARTAO do worker')
})
it('sem a publicação, o worker não sobe e diz o que fazer', () => {
  expect(sem_publicar).toContain('npm run publicar -w @heild/crm')
})
it('carrega as cinco extensões', () => {
  expect(/Worker no ar \(([^;]+);/.exec(saida)?.[1]?.split(', ')).toEqual(EXTENSOES)
})
it('a publicação cria as filas do motor, da B3, do CRM e dos conectores, e nenhuma fora desta lista', async () => {
  const filas = (await sql`select name from pgboss.queue where name not like '\_\_pgboss\_\_%' order by name`).map((f) => f.name)
  expect(filas).toEqual(Object.values(FILAS).flat().sort())
})
it.each(Object.entries(FILAS).flatMap(([de, filas]) => filas.map((fila) => [de, fila])))('consome a fila de %s: %s', async (_, fila) => {
  const boss = new PgBoss({ connectionString: urlDeTeste(BANCO), supervise: false, schedule: false, migrate: false })
  await boss.start()
  try {
    // Nada disto existe: o trabalho termina sem fazer nada, ou com o erro de quem procurou e não achou. O que se
    // confere é que alguém o pegou: sem consumidor, ele fica em `created` para sempre.
    const nada = { escritorio_id: 'esc-nenhum', conversa_id: 'nenhuma', mensagem_id: 'nenhuma', execucao_id: 'nenhuma', cartao_id: 'nenhum', evento_id: 'nenhum', pedido_id: 'nenhum', ordem: 0, tentativa: 1, indice: 0, ref: 'x', texto: 'x', pediu: null }
    const id = await boss.send(fila, nada, { retryLimit: 0 })
    await expect.poll(async () => (await sql`select state from pgboss.job where id = ${id}`)[0]?.state, { timeout: 30_000 }).toMatch(/^(completed|failed)$/)
  } finally {
    await boss.stop({ graceful: false })
  }
})
it('os laços leem a entrada, a saída e os relógios', async () => {
  const { esc } = await semear(sql)
  const [k] = await sql`insert into canal (escritorio_id, nome, conector, endereco, setores_atendidos, situacao, ref_externa, conectado_em) values (${esc}, 'Caixa', 'email_local', ${`${esc}@escritorio.test`}, ${['gestao_atendimento']}, 'conectado', ${esc}, now()) returning id`
  const [cv] = await sql`insert into conversa ${sql({ escritorio_id: esc, setor_id: 'gestao_atendimento', status: 'aguardando_cliente', canal_id: k!.id, canal_resposta_atual: 'email', ultima_mensagem_em: new Date(), aguardando_ate: new Date(Date.now() - 60_000) } as never)} returning id`
  await sql`insert into webhook_recebido (escritorio_id, canal_id, conector, id_externo, tipo, chave_ordem, ocorrido_em, conteudo) values (${esc}, ${k!.id}, 'email_local', 'w1', 'mensagem', 'x', now(), '{}')`
  await sql.begin(async (t) => {
    // A mensagem não precisa existir: o que se confere é que o laço de saída pegou o canal.
    await t`set local session_replication_role = replica`
    await t`insert into entrega_mensagem (escritorio_id, mensagem_id, canal_id, conversa_id) values (${esc}, 'nenhuma', ${k!.id}, ${cv!.id})`
  })
  const visto = { entrada: false, saida: false, relogios: false }
  await expect.poll(async () => {
    const [w] = await sql`select situacao <> 'pendente' or tentativas > 0 as sim from webhook_recebido where escritorio_id = ${esc}`
    const [r] = await sql`select 1 as sim from ritmo_canal where escritorio_id = ${esc}`
    const [c] = await sql`select aguardando_ate is null as sim from conversa where id = ${cv!.id}`
    return Object.assign(visto, { entrada: Boolean(w?.sim), saida: Boolean(r?.sim), relogios: Boolean(c?.sim) })
  }, { timeout: 40_000 }).toEqual({ entrada: true, saida: true, relogios: true })
}, 60_000)
