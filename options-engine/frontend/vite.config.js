import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
    plugins: [react()],
    publicDir: 'public',
    server: {
        port: process.env.PORT ? Number(process.env.PORT) : 5173,
        strictPort: false,
        proxy: {
            '/api': {
                target: 'http://127.0.0.1:5001',
                changeOrigin: true,
                // SSE-specific: suppress proxy buffering for /api/price_stream
                // so real-time ticks arrive without delay.
                configure: (proxy) => {
                    proxy.on('proxyReq', (proxyReq) => {
                        proxyReq.setHeader('X-Accel-Buffering', 'no')
                        proxyReq.setHeader('Cache-Control', 'no-cache')
                    })
                },
            }
        }
    }
})
