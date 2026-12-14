import { getAuthHeaders } from './authApi'
import { API } from '../constants/api'

// ── Helpers ───────────────────────────────────────────────────────────────────

async function _req(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    ...options,
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `${options.method || 'GET'} ${url} failed: ${res.status}`)
  return json
}

// ── Core (backward-compat) ───────────────────────────────────────────────────

export async function fetchPaperAccount() {
  return _req(API.PAPER_ACCOUNT)
}

export async function fetchPaperPositions() {
  return _req(API.PAPER_POSITIONS)
}

export async function openPaperPosition(data) {
  return _req(API.PAPER_OPEN, { method: 'POST', body: JSON.stringify(data) })
}

export async function closePaperPosition(positionId) {
  return _req(API.PAPER_CLOSE(positionId), { method: 'POST' })
}

export async function fetchPaperHistory() {
  return _req(API.PAPER_HISTORY)
}

// ── Auto-execution config ─────────────────────────────────────────────────────

export async function fetchPaperConfig() {
  return _req(API.PAPER_CONFIG)
}

export async function updatePaperConfig(updates) {
  return _req(API.PAPER_CONFIG, { method: 'PUT', body: JSON.stringify(updates) })
}

export async function fetchExecStatus() {
  return _req(API.PAPER_EXEC_STATUS)
}

export async function fetchSignalDiagnostic() {
  return _req(API.PAPER_SIGNAL_DIAGNOSTIC)
}

export async function resetPeakBalance() {
  return _req(API.PAPER_RESET_PEAK, { method: 'POST' })
}

// ── Orders (full order book) ──────────────────────────────────────────────────

export async function fetchPaperOrders(status = null) {
  const url = status ? `${API.PAPER_ORDERS}?status=${encodeURIComponent(status)}` : API.PAPER_ORDERS
  return _req(url)
}

export async function placeManualOrder(data) {
  return _req(API.PAPER_ORDERS_MANUAL, { method: 'POST', body: JSON.stringify(data) })
}

export async function modifyOrder(orderId, updates) {
  return _req(API.PAPER_ORDER(orderId), { method: 'PUT', body: JSON.stringify(updates) })
}

export async function cancelOrder(orderId) {
  return _req(API.PAPER_ORDER(orderId), { method: 'DELETE' })
}

// ── Options chain ─────────────────────────────────────────────────────────────

export async function fetchOptionsChain(symbol) {
  return _req(API.PAPER_CHAIN(symbol))
}

// ── Performance stats ────────────────────────────────────────────────────────

export async function fetchPaperStats() {
  return _req(API.PAPER_STATS)
}

export async function fetchPaperTrends(period = 'daily') {
  return _req(API.PAPER_TRENDS(period))
}

// ── CSV export ────────────────────────────────────────────────────────────────

export async function exportPaperTrades(date = null) {
  const url = API.PAPER_EXPORT(date)
  const res = await fetch(url, {
    headers: { ...getAuthHeaders() },
  })
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json.error || `Export failed: ${res.status}`)
  }
  // Trigger browser download
  const blob = await res.blob()
  const link = document.createElement('a')
  link.href  = URL.createObjectURL(blob)
  link.download = date ? `paper_trades_${date}.csv` : 'paper_trades_all.csv'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(link.href)
}


// 2026-11-04 (P7): full lifecycle of one order - the fill source, every TP/SL
// change and the exit reason - so a "wrong exit" is explainable from the UI.
export async function fetchOrderTrace(orderId) {
  const res = await fetch(`/api/paper/orders/${orderId}/trace`, { headers: getAuthHeaders() })
  if (!res.ok) throw new Error(`Trace fetch failed: ${res.status}`)
  return res.json()
}
