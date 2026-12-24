import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Os testes rodam contra um Postgres real com RLS (o local de scripts/pg-local.sh), num
// banco só da rodada, com nome sorteado, que o globalSetup cria e apaga no fim. Duas rodadas ao mesmo
// tempo não se encontram, e nenhuma apaga banco que não criou. O nome vai pelo ambiente ao preparo.
process.env.HEILD_TESTE_BANCO ??= `heild_teste_${randomUUID().slice(0, 8)}`
export default defineConfig({
  resolve: {
    alias: {
      '@heild/dominio': path.resolve(import.meta.dirname, '../pacotes/dominio/src/index.ts'),
      '@heild/processos': path.resolve(import.meta.dirname, '../pacotes/processos/src/index.ts'),
      '@heild/integrantes': path.resolve(import.meta.dirname, '../pacotes/integrantes/src/index.ts'),
      '@heild/financeiro': path.resolve(import.meta.dirname, '../pacotes/financeiro/src/index.ts'),
      '@heild/crm': path.resolve(import.meta.dirname, '../pacotes/crm/src/index.ts'),
      '@heild/cofre': path.resolve(import.meta.dirname, '../pacotes/cofre/src/index.ts'),
      '@heild/conectores': path.resolve(import.meta.dirname, '../pacotes/conectores/src/index.ts'),
      '@heild/notas': path.resolve(import.meta.dirname, '../pacotes/notas/src/index.ts'),
      '@heild/mcp-aberto': path.resolve(import.meta.dirname, '../pacotes/mcp-aberto/src/index.ts'),
      '@heild/timesheet': path.resolve(import.meta.dirname, '../pacotes/timesheet/src/index.ts'),
      '@heild/agente-servidor': path.resolve(import.meta.dirname, '../pacotes/agente-servidor/src/index.ts'),
      '@heild/arquivos/contrato': path.resolve(import.meta.dirname, '../pacotes/arquivos/src/armazenamento/contrato.ts'),
      '@heild/conectores-abertos': path.resolve(import.meta.dirname, '../pacotes/conectores-abertos/src/index.ts'),
      '@': path.resolve(import.meta.dirname, '../app/src'),
    },
  },
  test: {
    env: { HEILD_PG_BANCO: process.env.HEILD_TESTE_BANCO, HEILD_TESTE_BANCO: process.env.HEILD_TESTE_BANCO, HEILD_DEMONSTRACAO: '1', HEILD_LOGS: 'silent', HEILD_CACHE_PERFIL_MS: '0', HEILD_WORKER_LOCAL: '1' },
    globalSetup: ['./test/preparar.ts'],
    // Um banco por arquivo, copiado do que o preparo deixou pronto: nada passa de um para o outro.
    setupFiles: ['./test/banco-por-arquivo.ts'],
    // E um arquivo por vez: o worker, o leitor e o OCR disputariam a mesma máquina.
    fileParallelism: false,
    // Contra o projeto de São Paulo (CI na nuvem), cada ida ao banco tem a latência do runner: teto maior.
    testTimeout: Number(process.env.HEILD_TESTE_TEMPO_MS ?? 30_000),
    hookTimeout: Number(process.env.HEILD_TESTE_TEMPO_PREPARO_MS ?? 120_000),
  },
})
