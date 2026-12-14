import { fetchEventSource } from '@microsoft/fetch-event-source'
import { useAuthStore } from '../stores'

// In Vite dev mode (port 5173), the proxy buffers SSE chunked responses,
// delaying real-time ticks. Connect directly to the Flask backend instead.
const SSE_BASE = window.location.port === '5173'
  ? 'http://127.0.0.1:5001'
  : ''

export function createPriceStream(onPrice, onStatus, onCandle, symbol = 'NIFTY', onOrderClosed, onChain) {
  const token = useAuthStore.getState().token
  const headers = { 'X-Symbol': symbol }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  console.log('[TRACE:F4] createPriceStream CALLED — symbol:', symbol, 'hasToken:', !!token)

  const ctrl = new AbortController()

  // Bug #1 fix: pass symbol as a query param so the server can read it via
  // request.args.get('symbol').  Sending it only as a header (X-Symbol) was
  // ignored by providers.py which read request.args, causing the SSE stream
  // to always serve NIFTY data regardless of the selected symbol.
  fetchEventSource(`${SSE_BASE}/api/price_stream?symbol=${encodeURIComponent(symbol)}`, {
    method: 'GET',
    headers,
    signal: ctrl.signal,
    openWhenHidden: true,
    onmessage(evt) {
      try {
        if (!evt.data || evt.data.trim() === '') {
          return
        }
        const data = JSON.parse(evt.data)
        if (data.type === 'paper_order_closed') {
          onOrderClosed?.(data)
          return
        }
        if (data.trace_id) {
          console.log('[websocketService] SSC_RECV trace_id:', data.trace_id, 'price:', data.price)
        }
        if (data.server_ts) {
          const clientNow = Date.now() / 1000
          const latency = (clientNow - data.server_ts) * 1000
          if (latency > 200) {
            console.warn(`[SSE-LATENCY] server→client: ${latency.toFixed(0)}ms trace_id=${data.trace_id} price=${data.price}`)
          }
        }
        console.log('[TRACE:F4] fetchEventSource onmessage RAW — data:', JSON.stringify(data).slice(0, 200))
        if (data.price > 0) {
          onPrice(data.price, data.symbol, data.trace_id)
        } else {
          console.warn('[PRICE-SKIP] data.price <= 0:', data.price, 'candle?:', !!data.candle, 'trace_id:', data.trace_id)
        }
        // Fix 2b: pass seq, is_heartbeat, and conn_id to onCandle so client can
        // drop out-of-order events and detect new SSE sessions (conn_id change)
        if (data.candle && onCandle) onCandle(data.candle, data.symbol, data.trace_id, data.seq, data.is_heartbeat, data.conn_id)
        // Whole-chain premium deltas (2026-11-03): [[token, ltp, oi], ...].
        if (data.chain && data.chain.length && onChain) onChain(data.chain, data.symbol)
      } catch (e) { console.warn('[TRACE:F4] SSE parse error:', e, 'Raw data:', evt.data) }
    },
    onopen() {
      console.log('[TRACE:F5] fetchEventSource onopen — SSE CONNECTED')
      onStatus?.(true)
    },
    onerror() {
      console.warn('[TRACE:F6] fetchEventSource onerror — SSE LOST')
      onStatus?.(false)
      // Return 1000 ms: reconnect quickly without hammering the server during outages.
      // (return 0 = no delay tight loop; undefined = library exponential backoff up to 64s)
      return 1000
    },
  })

  return () => {
    console.log('[TRACE:F4] createPriceStream CLEANUP — aborting SSE')
    ctrl.abort()
  }
}
