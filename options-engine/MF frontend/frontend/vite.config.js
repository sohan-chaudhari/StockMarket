import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.js',
    css: false,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          // NOTE: there is deliberately NO rule forcing recharts/d3 into a `charts` chunk.
          // There used to be, and it was counter-productive: it made the ENTRY chunk statically
          // import the 129.6 KB gzipped `charts` chunk, so every user downloaded all of Recharts
          // before seeing anything, on routes that draw no chart at all. Removing the rule lets
          // Rollup split naturally - recharts now only loads on the routes that import it.
          // Measured before/after with scripts/measure_frontend_payload.py.
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react-router')) {
            return 'react-vendor'
          }
          if (id.includes('node_modules/react/')) {
            return 'react-vendor'
          }
        },
      },
    },
  },
})
