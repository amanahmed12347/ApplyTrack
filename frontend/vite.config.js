import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const root = fileURLToPath(new URL('./', import.meta.url))

export default defineConfig(({ command }) => {
  const config = { root, plugins: [react(), tailwindcss()] }
  if (command === 'build') return {
    ...config,
    build: { rollupOptions: { output: {
      manualChunks(id) {
        if (id.includes('/node_modules/')) return 'vendor'
      },
    } } },
  }
  const envFile = readFileSync(new URL('../.env', import.meta.url), 'utf8')
  const settings = parseEnv(envFile)
  const port = process.env.PORT ?? settings.PORT ?? '4100'
  const origin = process.env.WEB_ORIGIN ?? settings.WEB_ORIGIN ?? 'http://localhost:5173'
  return {
    ...config,
    server: {
      host: 'localhost', port: Number(new URL(origin).port) || 5173, strictPort: true,
      proxy: { '/api': 'http://127.0.0.1:' + port },
    },
  }
})
