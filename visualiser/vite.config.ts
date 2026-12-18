import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Builds the visualiser into one script and one stylesheet; build-html.mjs puts them in ../VisualiserApp.html.
export default defineConfig({
  plugins: [tailwindcss(), react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    lib: { entry: 'src/main.tsx', formats: ['iife'], name: 'CnxVisualiser', fileName: () => 'app.js', cssFileName: 'app' },
  },
})
