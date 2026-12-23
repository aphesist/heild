import path from 'node:path'
import { defineConfig } from 'vitest/config'

// A API inteira roda aqui, contra o Postgres local com RLS, num banco à parte (heild_mcp_teste),
// recriado a cada rodada. Nada sai da máquina: o documento do aplicativo e o Supabase são falsos.
export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': path.resolve(import.meta.dirname, '../dominio/src/index.ts'),
      '@heild/processos': path.resolve(import.meta.dirname, '../processos/src/index.ts'),
      '@heild/integrantes': path.resolve(import.meta.dirname, '../integrantes/src/index.ts'),
      '@heild/mcp-aberto': path.resolve(import.meta.dirname, 'src/index.ts'),
      '@': path.resolve(import.meta.dirname, '../../app/src'),
    },
  },
  test: {
    include: ['testes/**/*.test.ts'],
    env: { HEILD_PG_BANCO: 'heild_mcp_teste', HEILD_DEMONSTRACAO: '1', HEILD_LOGS: process.env.VERLOG ? 'error' : 'silent', HEILD_CACHE_PERFIL_MS: '0' },
    globalSetup: ['./testes/preparar.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})
