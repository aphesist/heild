import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
// @ts-expect-error módulo de script, sem tipos
import { esperasDaSessao } from './scripts/regra-continuacao.mjs'

export default defineConfig({
  plugins: [esperasDaSessao() as Plugin, react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
})
