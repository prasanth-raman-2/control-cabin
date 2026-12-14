import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:8877', ws: true },
    },
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // The chat pane must not wait on the markdown/highlight stack or on xterm.
        // Splitting the three heavyweights out means a cold load on a phone fetches
        // the shell first and the rest in parallel — and a redeploy only invalidates
        // the chunks that actually changed.
        // Matched by module id, not package name: the highlighter is pulled in as
        // deep imports (`highlight.js/lib/languages/*`), which the object form of
        // manualChunks does not catch — they would land in the app chunk and
        // re-invalidate it on every deploy.
        manualChunks(id: string) {
          if (id.includes('/node_modules/@xterm/')) return 'xterm';
          if (id.includes('/node_modules/highlight.js/') || id.includes('/node_modules/lowlight/')) return 'markdown';
          if (id.includes('/node_modules/react-markdown/') || id.includes('/node_modules/remark-gfm/')) return 'markdown';
          if (id.includes('/node_modules/react-dom/') || id.includes('/node_modules/react/')) return 'react';
          return undefined;
        },
      },
    },
  },
});
