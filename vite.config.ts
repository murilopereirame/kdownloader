import path from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: 'src/web',
  plugins: [tailwindcss(), svelte({ configFile: path.resolve(import.meta.dirname, 'svelte.config.js') })],
  resolve: { alias: { $lib: path.resolve(import.meta.dirname, 'src/web/lib') } },
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
  test: { root: '.', include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 30_000 },
});
