import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)); // → web/
const repoRoot = path.resolve(here, '..');
const API_TARGET = process.env.API_TARGET || 'http://localhost:3000';

export default defineConfig({
  root: here,
  plugins: [react()],
  resolve: {
    alias: { '@shared': path.resolve(repoRoot, 'shared') },
  },
  server: {
    // 0.0.0.0 so the sandbox/preview proxy can reach the dev server.
    host: '0.0.0.0',
    port: Number(process.env.WEB_PORT) || 5173,
    strictPort: true,
    allowedHosts: true,
    fs: { allow: [repoRoot] },
    proxy: {
      // REST + WS to the backend. Same-origin from the browser's perspective:
      // the browser only ever talks to the Vite origin; Vite forwards.
      '/api': { target: API_TARGET, changeOrigin: true },
      '/health': { target: API_TARGET, changeOrigin: true },
      '/ws': { target: API_TARGET.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    outDir: path.resolve(here, 'dist'),
    emptyOutDir: true,
  },
});
