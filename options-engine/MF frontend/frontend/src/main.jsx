import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IconContext } from '@phosphor-icons/react'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary'
import { LoadingScopeProvider } from './components/ui'
import { QUERY_DEFAULTS } from './lib/queryPolicy'
import { initTelemetry } from './lib/telemetry'

// UX-041: start the (dependency-free) client RUM. Best-effort and opt-outable; it never blocks
// render and never throws. Without it there was no p75 INP / LCP / route timing to measure the UX
// program against — only assertions.
initTelemetry()

// The policy lives in `lib/queryPolicy.js` so the tiers are derived from how often the data
// actually changes, rather than being eighteen separate numbers that happen to look similar.
//
// The substantive change from the previous inline defaults is `retry`: it was a flat `1`, which
// retried 4xx responses too. A 400 or a 404 is a deterministic answer — retrying it does not change
// the outcome, it triples the latency of a guaranteed failure, and it multiplies the load a broken
// client puts on the API. See `shouldRetry`.
const queryClient = new QueryClient({ defaultOptions: { queries: QUERY_DEFAULTS } })

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <IconContext.Provider value={{ size: 18, weight: 'regular', color: 'currentColor' }}>
          <LoadingScopeProvider>
            <App />
          </LoadingScopeProvider>
        </IconContext.Provider>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
