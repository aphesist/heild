import { spawn } from 'node:child_process'
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { gesEmailTriar } from '@heild/crm'
import { extensaoIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { criarProcessos, FornecedorDemonstracao } from '@heild/processos'
import { config } from '../src/config.ts'

/** A partida da API fora do ambiente local, com o processo de verdade: o que ela exige e o que ela não liga. */
const raiz = path.resolve(import.meta.dirname, '..')
const sorteado = () => randomBytes(32).toString('hex')
/** A chave privada do selo da decisão, só da API. */
const CHAVE = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const HMAC = sorteado()
const APP_SECRET = sorteado()
const portaLivre = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => r(port))
    })
  })

/** Sobe `src/servidor.ts` só com as variáveis dadas (nenhuma HEILD_* do teste passa) e espera ele atender ou sair. */
async function subir(extra: Record<string, string>) {
  const porta = await portaLivre()
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HEILD_|NODE_ENV$|VITEST)/.test(k)))
  const p = spawn(process.execPath, ['--import', 'tsx', 'src/servidor.ts'], {
    cwd: raiz,
    env: { ...base, NODE_ENV: 'production', HEILD_PG_URL_API: config.pgApi, HEILD_PG_URL_ADMIN: config.pgAdmin, HEILD_API_PORTA: String(porta), HEILD_LOGS: 'warn', HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC: HMAC, HEILD_SEGREDO_WHATSAPP_CLOUD_APP_SECRET: APP_SECRET, ...extra },
  })
  let saida = ''
  for (const s of [p.stdout, p.stderr]) s.on('data', (b: Buffer) => void (saida += b))
  const fim = new Promise<number | null>((r) => p.once('exit', r))
  const url = `http://127.0.0.1:${porta}`
  const parar = async () => {
    if (p.exitCode === null) p.kill('SIGTERM')
    return fim
  }
  try {
    await expect.poll(() => p.exitCode !== null || saida.includes(`API da Heild em ${url}`), { timeout: 60_000 }).toBe(true)
  } catch (e) {
    await parar()
    throw new Error(`a API não respondeu: ${saida}`, { cause: e })
  }
  return { url, parar, codigo: p.exitCode, saida }
}
const avisar = (url: string, conector: string, cabecalho: Record<string, string>, corpo: string) => fetch(`${url}/v1/webhooks/${conector}`, { method: 'POST', headers: { 'content-type': 'application/json', ...cabecalho }, body: corpo })

describe('a partida fora do ambiente local', () => {
  beforeAll(async () => {
    // As filas são do worker: sem elas, a API sobe sem o CRM, e o webhook responderia 503 a tudo.
    const w = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), procedimentos: [...procedimentosDosIntegrantes, gesEmailTriar], extensoes: [extensaoIntegrantes()] })
    await w.parar()
  })

  it.each([
    ['HEILD_DEMONSTRACAO', { HEILD_SEGREDO_TOKEN: sorteado(), HEILD_SEGREDO_CARTAO: sorteado() }],
    ['HEILD_SEGREDO_TOKEN', { HEILD_DEMONSTRACAO: '0', HEILD_SEGREDO_CARTAO: sorteado() }],
    ['HEILD_SEGREDO_CARTAO', { HEILD_DEMONSTRACAO: '0', HEILD_SEGREDO_TOKEN: sorteado() }],
    ['HEILD_SEGREDO_CARTAO_SISTEMA', { HEILD_DEMONSTRACAO: '0', HEILD_SEGREDO_TOKEN: sorteado(), HEILD_SEGREDO_CARTAO: sorteado() }],
    ['HEILD_CARTAO_CHAVE_PRIVADA', { HEILD_DEMONSTRACAO: '0', HEILD_SEGREDO_TOKEN: sorteado(), HEILD_SEGREDO_CARTAO: sorteado(), HEILD_SEGREDO_CARTAO_SISTEMA: sorteado() }],
  ])('sem %s, não sobe e diz o que falta', async (falta, env) => {
    const r = await subir(env as Record<string, string>)
    await r.parar()
    expect(r.codigo).toBe(1)
    expect(r.saida).toContain(`Defina ${falta}`)
  })

  it.each(['0', '1'])('com tudo definido e HEILD_DEMONSTRACAO=%s, sobe com o CRM e sem o WhatsApp não oficial', async (demonstracao) => {
    const r = await subir({ HEILD_DEMONSTRACAO: demonstracao, HEILD_SEGREDO_TOKEN: sorteado(), HEILD_SEGREDO_CARTAO: sorteado(), HEILD_SEGREDO_CARTAO_SISTEMA: sorteado(), HEILD_CARTAO_CHAVE_PRIVADA: CHAVE })
    try {
      expect(r.codigo, r.saida).toBeNull()
      const corpo = '{}'
      // Assinado com a chave certa, o do WAHA não existe; o da Meta existe e confere a assinatura.
      const waha = await avisar(r.url, 'whatsapp_web', { 'x-webhook-hmac': createHmac('sha512', HMAC).update(corpo).digest('hex'), 'x-webhook-hmac-algorithm': 'sha512', 'x-webhook-timestamp': String(Date.now()) }, corpo)
      expect(waha.status).toBe(404)
      expect((await avisar(r.url, 'whatsapp_cloud', { 'x-hub-signature-256': 'sha256=errada' }, corpo)).status).toBe(401)
      expect((await fetch(`${r.url}/v1/ferramentas/canal.listar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: corpo })).status).toBe(401)
    } finally {
      expect(await r.parar()).toBe(0)
    }
  })
})
