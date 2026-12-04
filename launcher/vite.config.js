import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The window's screens. Loaded from a file (file://), so every path is relative.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
})
