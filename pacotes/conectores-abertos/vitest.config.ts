import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Sem rede: as fontes respondem com as respostas gravadas de testes/respostas. O banco é o
// Postgres local (servidor/scripts/pg-local.sh), num banco à parte recriado a cada rodada.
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
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})
