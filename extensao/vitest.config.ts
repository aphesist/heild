import { defineConfig } from 'vitest/config'

export default defineConfig({
  // O que o `scripts/construir.mjs` grava no pacote.
  define: {
    __ORIGEM_API__: JSON.stringify('https://api.heild.test'),
    __ORIGENS_APP__: JSON.stringify(['https://app.heild.test']),
    __HOSTS_ARMAZENAMENTO__: JSON.stringify(['balde.s3.sa-east-1.amazonaws.com']),
  },
  test: { include: ['testes/unidade/**/*.test.ts'] },
})
