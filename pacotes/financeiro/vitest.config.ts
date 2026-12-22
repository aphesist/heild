import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Os testes da E7-B rodam contra o Postgres local da B1, num banco à parte (heild_e7b_teste),
// recriado com todas as migrações a cada rodada. Os provedores são simuladores: nada sai da máquina.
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
    env: { DATABASE_URL: 'postgres://postgres@127.0.0.1:54329/heild_e7b_teste' },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
})
