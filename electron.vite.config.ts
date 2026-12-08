import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    resolve: { alias: { '@core': resolve(__dirname, 'src/core') } },
  },
  preload: {
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: { '@core': resolve(__dirname, 'src/core') } },
    plugins: [react()],
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    server: { port: 5199 },
  },
});
