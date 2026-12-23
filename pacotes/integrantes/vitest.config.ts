import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Os testes da B3 rodam contra o Postgres local da B1, num banco à parte,
// criado com todas as migrações e apagado no fim (testes/preparar.ts). O simulado é o padrão:
// nenhum modelo de verdade é chamado aqui (o real é o roteiro scripts/avaliar.ts, por variável).
// O nome é sorteado: duas rodadas ao mesmo tempo não se encontram, e nenhuma apaga banco que não criou.
process.env.HEILD_TESTE_BANCO ??= `heild_b3_teste_${randomUUID().slice(0, 8)}`
export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': path.resolve(import.meta.dirname, '../dominio/src/index.ts'),
      '@heild/processos': path.resolve(import.meta.dirname, '../processos/src/index.ts'),
      '@': path.resolve(import.meta.dirname, '../../app/src'),
    },
  },
  test: {
    include: ['testes/**/*.test.ts'],
    env: { DATABASE_URL: `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/${process.env.HEILD_TESTE_BANCO}`, HEILD_WORKER_LOCAL: '1' },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
})
