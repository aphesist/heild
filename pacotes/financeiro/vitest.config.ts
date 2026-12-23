import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Os testes da E7-B rodam contra o Postgres local da B1, num banco só da rodada, com
// nome sorteado, que o preparo cria com todas as migrações e apaga no fim. Os provedores são simuladores: nada sai da máquina.
process.env.HEILD_E7B_BANCO ??= `heild_e7b_teste_${randomUUID().slice(0, 8)}`
export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': path.resolve(import.meta.dirname, '../dominio/src/index.ts'),
      '@heild/cofre/contrato': path.resolve(import.meta.dirname, '../cofre/src/contrato.ts'),
      '@heild/cofre': path.resolve(import.meta.dirname, '../cofre/src/index.ts'),
      '@heild/conectores': path.resolve(import.meta.dirname, '../conectores/src/index.ts'),
      '@heild/processos': path.resolve(import.meta.dirname, '../processos/src/index.ts'),
      '@': path.resolve(import.meta.dirname, '../../app/src'),
    },
  },
  test: {
    include: ['testes/**/*.test.ts'],
    env: { DATABASE_URL: `postgres://postgres@127.0.0.1:${process.env.HEILD_PG_PORTA ?? '54329'}/${process.env.HEILD_E7B_BANCO}`, HEILD_WORKER_LOCAL: '1' },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
})
