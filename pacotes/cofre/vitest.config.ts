import path from 'node:path'
import { defineConfig } from 'vitest/config'
import { AMBIENTE_DE_TESTE } from '../processos/scripts/banco-de-teste.ts'

// Os testes rodam contra o Postgres local, num banco só da rodada, com nome sorteado. Nenhum chama a
// rede de fora: o KMS, o depósito e os fornecedores são servidores locais com certificado de teste.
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
    env: AMBIENTE_DE_TESTE,
    globalSetup: ['../processos/scripts/banco-de-teste.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})
