import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Os testes rodam contra o Postgres local da B1 (servidor/scripts/pg-local.sh), num banco à
// parte, criado com as migrações e apagado no fim (testes/preparar.ts).
// O nome é sorteado: duas rodadas ao mesmo tempo não se encontram, e nenhuma apaga banco que não criou.
process.env.HEILD_TESTE_BANCO ??= `heild_b2_teste_${randomUUID().slice(0, 8)}`
export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': path.resolve(import.meta.dirname, '../dominio/src/index.ts'),
      '@': path.resolve(import.meta.dirname, '../../app/src'),
    },
  },
  test: {
    include: ['testes/**/*.test.ts'],
    env: { DATABASE_URL: `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/${process.env.HEILD_TESTE_BANCO}`, HEILD_WORKER_LOCAL: '1' },
    globalSetup: ['./testes/preparar.ts'],
    // Um arquivo por vez: dividem o mesmo banco e o mesmo esquema do pg-boss.
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
})
