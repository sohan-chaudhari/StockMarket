import { getAuthHeaders } from './authApi'

export async function fetchSignals(opts) {
  // 2026-11-03 (P3): echo the SMC etag so the server can omit the (unchanged)
  // SMC blocks — they change once per 5m bar, not every poll.
  const q = opts?.smcEtag ? `?smc_etag=${encodeURIComponent(opts.smcEtag)}` : ''
  const res = await fetch(`/api/signals${q}`, { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Signals fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchArchive(opts) {
  const res = await fetch('/api/signal_archive', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Archive fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchAlphaMetrics(opts) {
  const res = await fetch('/api/alpha_metrics', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Alpha metrics fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchFullHistory(symbol, opts) {
  const headers = getAuthHeaders()
  const sym = symbol || 'NIFTY'
  headers['X-Symbol'] = sym
  const url = `/api/full_index_history?symbol=${encodeURIComponent(sym)}`
  const res = await fetch(url, { headers, signal: opts?.signal })
  if (!res.ok) throw new Error(`Full history fetch failed: ${res.status}`)
  return res.json()
}
