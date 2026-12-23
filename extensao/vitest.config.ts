import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // O teste da lista de bloqueio lê o domínio do servidor, que importa `tldts`: vale o daqui.
  resolve: { alias: { tldts: fileURLToPath(new URL('./node_modules/tldts', import.meta.url)) } },
  // O que o `scripts/construir.mjs` grava no pacote.
  define: {
    __ORIGEM_API__: JSON.stringify('https://api.heild.test'),
    __ORIGENS_APP__: JSON.stringify(['https://app.heild.test']),
    __HOSTS_ARMAZENAMENTO__: JSON.stringify(['balde.s3.sa-east-1.amazonaws.com']),
  },
  test: { include: ['testes/unidade/**/*.test.ts'] },
})
