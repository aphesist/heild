import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { criarProcessos, FornecedorDemonstracao, workerLocal } from '@heild/processos'
import { URL_BANCO } from './ambiente.ts'

/**
 * Nenhum worker sobe sem a chave pública do selo fora do desenvolvimento DECLARADO: sem ela, um cartão
 * fabricado no banco valeria como a decisão de uma pessoa. O endereço do banco não conta como declaração,
 * porque um proxy do banco também atende em 127.0.0.1.
 */
const pacotes = path.resolve(import.meta.dirname, '../..')
const chave = (o: 'publica' | 'privada') => {
  const p = generateKeyPairSync('ed25519')
  return (o === 'publica' ? p.publicKey.export({ format: 'der', type: 'spki' }) : p.privateKey.export({ format: 'der', type: 'pkcs8' })).toString('base64')
}
/** Roda o programa de verdade, com o banco local de teste e só as variáveis dadas. */
function subir(pacote: string, env: Record<string, string>) {
  const { HEILD_WORKER_LOCAL: _, ...resto } = process.env
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], { cwd: path.join(pacotes, pacote), env: { ...resto, DATABASE_URL: URL_BANCO, HEILD_PG_URL_WORKER: URL_BANCO, ...env }, encoding: 'utf8', timeout: 60_000 })
  return { codigo: r.status, erro: r.stderr }
}

describe('a subida dos workers', () => {
  it.each(['processos', 'integrantes', 'notas'])('o de %s para sem a pública, e com a privada', (pacote) => {
    const sem = subir(pacote, {})
    expect([sem.codigo, sem.erro]).toEqual([1, expect.stringContaining('Defina HEILD_CARTAO_CHAVE_PUBLICA')])
    // Dizer que é local não basta quando o ambiente desmente.
    expect(subir(pacote, { HEILD_WORKER_LOCAL: '1', HEILD_AMBIENTE: 'producao' }).erro).toContain('Defina HEILD_CARTAO_CHAVE_PUBLICA')
    expect(subir(pacote, { HEILD_CARTAO_CHAVE_PUBLICA: chave('publica'), HEILD_CARTAO_CHAVE_PRIVADA: chave('privada') }).erro).toContain('Tire HEILD_CARTAO_CHAVE_PRIVADA')
  }, 120_000)

  it('o desenvolvimento é declarado, e só com o banco daqui', () => {
    const local = 'postgres://a:b@127.0.0.1:54329/heild'
    expect(workerLocal(local, {})).toBe(false)
    expect(workerLocal(local, { HEILD_WORKER_LOCAL: '1' })).toBe(true)
    for (const env of [{ HEILD_WORKER_LOCAL: '0' }, { HEILD_WORKER_LOCAL: '1', NODE_ENV: 'production' }, { HEILD_WORKER_LOCAL: '1', NODE_ENV: 'prod' }, { HEILD_WORKER_LOCAL: '1', HEILD_AMBIENTE: 'homologacao' }]) expect(workerLocal(local, env), JSON.stringify(env)).toBe(false)
    for (const url of ['postgres://a:b@banco.exemplo.com/heild', 'postgres://a:b@127.0.0.1,10.0.0.5/heild', 'postgres:///heild']) expect(workerLocal(url, { HEILD_WORKER_LOCAL: '1' }), url).toBe(false)
  })

  it('quem não tem com que conferir não roda passo nenhum', async () => {
    const p = await criarProcessos({ url: URL_BANCO, modo: 'worker', selo: {}, fornecedor: new FornecedorDemonstracao() })
    try {
      await expect(p.iniciarWorkers()).rejects.toThrow(/não tem com que conferir/)
    } finally {
      await p.parar()
    }
  })
})
