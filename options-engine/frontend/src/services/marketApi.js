import { getAuthHeaders } from './authApi'

export async function fetchStatus(opts) {
  const res = await fetch('/api/status', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Status fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchOptionChain(opts) {
  const res = await fetch('/api/option_chain', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Option chain fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchGlobalMarkets(opts) {
  const res = await fetch('/api/global_markets', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Global markets fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchInstruments(opts) {
  const res = await fetch('/api/instruments', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`Instruments fetch failed: ${res.status}`)
  return res.json()
}

export async function fetchOiMicrostructure(opts) {
  const res = await fetch('/api/oi_microstructure', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) throw new Error(`OI microstructure fetch failed: ${res.status}`)
  return res.json()
}

export async function checkStatus(opts) {
  const res = await fetch('/api/status', { headers: getAuthHeaders(), signal: opts?.signal })
  if (!res.ok) return null
  return res.json()
}

export async function setFocusToken(token) {
  const res = await fetch('/api/focus_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ token }),
  })
  if (!res.ok) throw new Error(`Focus token failed: ${res.status}`)
  return res.ok
}
