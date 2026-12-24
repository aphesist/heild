import path from 'node:path'
import { defineConfig } from 'vitest/config'
import { urlDeTeste } from './testes/banco-teste.ts'
import { pastaDaRodada } from './testes/preparar.ts'

// Os testes da E6 rodam contra o Postgres local da B1, num banco à parte (heild_e6_teste_<nome sorteado>),
// criado com todas as migrações a cada rodada e apagado no fim (testes/preparar.ts). O simulado é o padrão:
// nenhum modelo, WhatsApp ou e-mail de verdade é chamado (testes/simuladores.ts fala o formato real).
export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': path.resolve(import.meta.dirname, '../dominio/src/index.ts'),
      '@heild/processos': path.resolve(import.meta.dirname, '../processos/src/index.ts'),
      '@heild/integrantes': path.resolve(import.meta.dirname, '../integrantes/src/index.ts'),
      '@': path.resolve(import.meta.dirname, '../../app/src'),
    },
  },
  test: {
    include: ['testes/**/*.test.ts'],
    env: { DATABASE_URL: urlDeTeste('heild_e6_teste'), HEILD_WORKER_LOCAL: '1', HEILD_CRM_PASTA: pastaDaRodada() },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
})
