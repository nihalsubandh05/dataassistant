import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

// Vite serves the chat UI. `@dataassistant/shared` is aliased directly to its TypeScript
// source (esbuild transpiles it), and `/api` is proxied to the Express backend
// so the browser talks to a single origin in dev.
export default defineConfig({
  plugins: [react()],
  // Read VITE_* variables from the single repo-root .env.
  envDir: fileURLToPath(new URL('../../', import.meta.url)),
  resolve: {
    alias: {
      '@dataassistant/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: true },
    },
  },
});
