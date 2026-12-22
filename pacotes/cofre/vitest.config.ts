import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Os testes rodam contra o Postgres local, num banco à parte recriado a cada rodada. Nenhum chama a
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
    env: { DATABASE_URL: 'postgres://postgres@127.0.0.1:54329/heild_e4a_cofre_teste' },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})
