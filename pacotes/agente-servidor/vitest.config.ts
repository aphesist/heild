import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Integração do agente (o programa em Go) com a API de verdade, num banco à parte
// (heild_e4b_teste) do Postgres local, recriado a cada rodada.
const aqui = (p: string) => path.resolve(import.meta.dirname, p)

export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': aqui('../dominio/src/index.ts'),
      '@heild/processos': aqui('../processos/src/index.ts'),
      '@heild/integrantes': aqui('../integrantes/src/index.ts'),
      '@heild/agente-servidor': aqui('src/index.ts'),
      '@heild/arquivos/contrato': aqui('../arquivos/src/armazenamento/contrato.ts'),
      '@': aqui('../../app/src'),
    },
  },
  test: {
    include: ['testes/**/*.test.ts'],
    env: { HEILD_PG_BANCO: 'heild_e4b_teste', HEILD_DEMONSTRACAO: '1', HEILD_LOGS: 'silent', HEILD_CACHE_PERFIL_MS: '0' },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
})
