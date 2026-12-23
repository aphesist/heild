/** O pacote de produção, que os testes de ponta a ponta (alvo `teste`) não olham. */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error script de construção sem tipos
import { construir } from '../../scripts/construir.mjs'

describe('pacote de produção', () => {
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
    expect(readFileSync(join(pasta, 'LICENCAS.txt'), 'utf8')).toContain('MIT')
    const codigo = arquivos.filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(pasta, f), 'utf8')).join('\n')
    expect(codigo).not.toMatch(/api\.heild\.test|app\.heild\.test|localhost:|127\.0\.0\.1:/)
  })
})
