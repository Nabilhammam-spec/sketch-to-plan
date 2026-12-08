// Browser-only preview of the renderer (no Electron): AI calls are disabled, files use downloads.
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  resolve: { alias: { '@core': resolve(__dirname, 'src/core') } },
  plugins: [react()],
  server: { port: 5199, strictPort: true },
});
