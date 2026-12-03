import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(import.meta.dirname, 'client'),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'client', 'dist'),
    emptyOutDir: true,
    // Everything the family needs must be servable from the LAN box itself.
    // No CDN, no remote font, no external asset — the app has to work with the
    // internet unplugged.
    assetsInlineLimit: 4096,
  },
});
