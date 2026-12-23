/** O pacote de produção, que os testes de ponta a ponta (alvo `teste`) não olham. */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error script de construção sem tipos
import { construir, hostsDeArmazenamento } from '../../scripts/construir.mjs'

describe('pacote de produção', () => {
  it('empacotar se recusa sem o host do bucket', () => {
    const script = new URL('../../scripts/empacotar.mjs', import.meta.url).pathname
    const r = spawnSync(process.execPath, [script], { env: { ...process.env, HEILD_HOSTS_ARMAZENAMENTO: '' }, encoding: 'utf8' })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('HEILD_HOSTS_ARMAZENAMENTO')
  })
  it('o armazenamento é host exato de bucket', () => {
    const ler = hostsDeArmazenamento as (t?: string) => string[]
    expect(ler('balde.s3.sa-east-1.amazonaws.com')).toEqual(['balde.s3.sa-east-1.amazonaws.com'])
    expect(ler(undefined)).toEqual([])
    for (const ruim of ['.com', '.s3.sa-east-1.amazonaws.com', 'com', 's3.sa-east-1.amazonaws.com', 'sa-east-1.amazonaws.com', 'storage.googleapis.com', '*.exemplo.com.br']) expect(() => ler(ruim), ruim).toThrow()
  })
  it('permissões mínimas, nada de teste, sem a fonte da marca e com as licenças', async () => {
    const pasta = mkdtempSync(join(tmpdir(), 'heild-prod-'))
    await (construir as (a: string, s: string) => Promise<string>)('producao', pasta)
    const m = JSON.parse(readFileSync(join(pasta, 'manifest.json'), 'utf8'))
    expect(m.permissions).toEqual(['storage', 'alarms', 'scripting'])
    expect(m.optional_permissions).toEqual(['downloads'])
    expect(m.minimum_chrome_version).toBe('140')
    expect(m.externally_connectable).toEqual({ matches: ['https://painel.heild.com.br/*'] })
    expect(JSON.stringify(m)).not.toMatch(/\.test\b|localhost|<all_urls>/)
    const arquivos = readdirSync(pasta, { recursive: true }).map(String)
    expect(arquivos.filter((f) => /\.(woff2?|ttf|otf|map)$/.test(f))).toEqual([])
    expect(readFileSync(join(pasta, 'marca/tokens.css'), 'utf8')).not.toContain('@font-face')
    const licencas = readFileSync(join(pasta, 'LICENCAS.txt'), 'utf8')
    for (const t of ['MIT', 'Mozilla Public License 2.0']) expect(licencas).toContain(t)
    const codigo = arquivos.filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(pasta, f), 'utf8')).join('\n')
    expect(codigo).not.toMatch(/api\.heild\.test|app\.heild\.test|localhost:|127\.0\.0\.1:/)
  })
})
