import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development, proxy the API and websocket to the Compose entry point.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Libraries change less often than the app, so they get their own cacheable files.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@mantine') || id.includes('@tabler')) return 'ui';
          if (id.includes('socket.io') || id.includes('engine.io')) return 'realtime';
          return 'vendor';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8080',
      '/public': 'http://localhost:8080',
      '/socket.io': { target: 'ws://localhost:8080', ws: true },
    },
  },
});
