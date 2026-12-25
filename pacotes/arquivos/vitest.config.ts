import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Regras, objetos, filas e leitor: nada daqui usa banco. O que grava é testado no servidor
// (servidor/test/e2-*.test.ts), contra um Postgres real.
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
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
})
