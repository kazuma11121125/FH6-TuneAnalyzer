import { defineConfig } from 'vite'

const target = process.env.FH6_BACKEND ?? 'http://127.0.0.1:8080'
export default defineConfig({
  server: {
    proxy: {
      '/api': { target, changeOrigin: false },
      '/ws': { target, ws: true, changeOrigin: false },
    },
  },
})
