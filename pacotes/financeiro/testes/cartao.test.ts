import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Cartão de aprovação só nasce e só muda pelo executor. Quem escreve na tabela por fora escolhe quem
 * pediu e quem decide, e o comando roda com o poder de outra pessoa. Aqui, só leitura.
 */
const SRC = path.resolve(import.meta.dirname, '../src')
const arquivos = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((a) => a.endsWith('.ts'))
const LEITURA = /\bobter\('cartao_aprovacao'/

describe('cartão de aprovação', () => {
  it('nenhum arquivo do pacote escreve em cartao_aprovacao', () => {
    expect(arquivos.length).toBeGreaterThan(15)
    const fora = arquivos.flatMap((a) =>
      readFileSync(path.join(SRC, a), 'utf8')
        .split('\n')
        .map((l, i) => ({ onde: `${a}:${i + 1}`, l }))
        .filter(({ l }) => l.includes('cartao_aprovacao') && !LEITURA.test(l) && !/^\s*(\*|\/\/|\/\*\*)/.test(l))
        .map((x) => x.onde),
    )
    expect(fora).toEqual([])
  })
})
