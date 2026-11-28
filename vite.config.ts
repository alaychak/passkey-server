import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = resolve(import.meta.dirname, 'web');

// Plain multi-page build: each page is static HTML plus one small script, and
// the Fastify server serves the output from dist/public.
export default defineConfig({
  root,
  build: {
    outDir: resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        signIn: resolve(root, 'index.html'),
        register: resolve(root, 'register/index.html'),
        passkeys: resolve(root, 'passkeys/index.html'),
      },
    },
  },
});
