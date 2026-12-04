import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// `base: './'` keeps the built page relocatable: the FastAPI server serves it
// from `/`, and GitHub Pages serves it from `/<repo>/` (or a custom path)
// without a rebuild. It also makes the one health probe in `services/mode.ts`
// resolve under the deployment path instead of the domain root.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})