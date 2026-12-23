import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['testes/e2e/**/*.e2e.ts'], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false } })
