import { getAuthHeaders } from './authApi'
import { API } from '../constants/api'
import { reportProvenance } from '../utils/provenanceBus'

async function _req(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    ...options,
  })
  const json = await res.json().catch(() => ({}))
  // IS-04: hand the response's provenance to the shell so every analytics view can
  // state when its data is from. Wrapped because a reporting failure must never turn a
  // good response into an error.
  try { if (json && json.provenance) reportProvenance(url, json.provenance) } catch { /* ignore */ }
  if (!res.ok) throw new Error(json.error || `${options.method || 'GET'} ${url} failed: ${res.status}`)
  return json
}

export async function fetchGex(symbol) {
  return _req(API.ANALYTICS_GEX(symbol))
}

// 2026-11-03 (Phase 6): spot-only poll for the shared spot hook.
export async function fetchSpot(symbol) {
  return _req(API.ANALYTICS_SPOT(symbol))
}

export async function fetchGexHistory(symbol, limit = 50) {
  return _req(API.ANALYTICS_GEX_HISTORY(symbol, limit))
}

export async function fetchDex(symbol) {
  return _req(API.ANALYTICS_DEX(symbol))
}

export async function fetchVex(symbol) {
  return _req(API.ANALYTICS_VEX(symbol))
}

export async function fetchCharm(symbol) {
  return _req(API.ANALYTICS_CHARM(symbol))
}

export async function fetchThetaVega(symbol) {
  return _req(API.ANALYTICS_THETA_VEGA(symbol))
}

export async function fetchVexDexHistory(symbol, limit = 50) {
  return _req(API.ANALYTICS_VEX_DEX_HISTORY(symbol, limit))
}

export async function fetchFlow(symbol) {
  return _req(API.ANALYTICS_FLOW(symbol))
}

export async function fetchFlowHistory(symbol, limit = 50) {
  return _req(API.ANALYTICS_FLOW_HISTORY(symbol, limit))
}

export async function fetchDealerPositioning(symbol) {
  return _req(API.ANALYTICS_DEALER_POSITIONING(symbol))
}

export async function fetchExpectedMove(symbol) {
  return _req(API.ANALYTICS_EXPECTED_MOVE(symbol))
}

export async function fetchLiquidity(symbol) {
  return _req(API.ANALYTICS_LIQUIDITY(symbol))
}

export async function fetchIvRank(symbol) {
  return _req(API.ANALYTICS_IV_RANK(symbol))
}

export async function fetchFiiDii() {
  return _req(API.ANALYTICS_FII_DII)
}

export async function fetchVolSurface(symbol) {
  return _req(API.ANALYTICS_VOL_SURFACE(symbol))
}

export async function fetchStrategyTemplates() {
  return _req(API.ANALYTICS_STRATEGY_TEMPLATES)
}

export async function previewStrategy(body) {
  return _req(API.ANALYTICS_STRATEGY_PREVIEW, { method: 'POST', body: JSON.stringify(body) })
}

export async function saveStrategy(body) {
  return _req(API.ANALYTICS_STRATEGIES, { method: 'POST', body: JSON.stringify(body) })
}

export async function fetchSavedStrategies(symbol) {
  const url = symbol ? `${API.ANALYTICS_STRATEGIES}?symbol=${symbol}` : API.ANALYTICS_STRATEGIES
  return _req(url)
}

export async function deleteStrategy(id) {
  return _req(API.ANALYTICS_STRATEGY(id), { method: 'DELETE' })
}

export async function fetchOiHeatmap(symbol) {
  return _req(API.ANALYTICS_OI_HEATMAP(symbol))
}

export async function fetchChainAnalytics(symbol) {
  return _req(API.ANALYTICS_CHAIN(symbol))
}

export async function fetchScreener(symbol, filters = {}) {
  const params = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v !== '' && v != null)
  ).toString()
  return _req(API.ANALYTICS_SCREENER(symbol, params))
}

export async function fetchMultiStrikeOi(symbol, strikes, optionType, hours = 8) {
  return _req(API.ANALYTICS_MULTI_STRIKE_OI(symbol, strikes, optionType, hours))
}

export async function fetchExpiryCalendar() {
  return _req(API.ANALYTICS_EXPIRY_CALENDAR)
}

export async function fetchStrategyWizard(symbol, marketView) {
  return _req(API.ANALYTICS_STRATEGY_WIZARD(symbol, marketView))
}

export async function fetchMultiStraddle(symbol, combos, hours = 8) {
  return _req(API.ANALYTICS_MULTI_STRADDLE(symbol, combos, hours))
}

export async function fetchFuturesOi(symbol, hours = 8) {
  return _req(API.ANALYTICS_FUTURES_OI(symbol, hours))
}

export async function fetchTechnicalSignals(symbol) {
  return _req(API.ANALYTICS_TECHNICAL_SIGNALS(symbol))
}

export async function fetchWatchlists() {
  return _req(API.ANALYTICS_WATCHLISTS)
}

export async function createWatchlist(name) {
  return _req(API.ANALYTICS_WATCHLISTS, { method: 'POST', body: JSON.stringify({ name }) })
}

export async function deleteWatchlist(id) {
  return _req(API.ANALYTICS_WATCHLIST(id), { method: 'DELETE' })
}

export async function addWatchlistItem(watchlistId, body) {
  return _req(API.ANALYTICS_WATCHLIST_ITEMS(watchlistId), { method: 'POST', body: JSON.stringify(body) })
}

export async function deleteWatchlistItem(itemId) {
  return _req(API.ANALYTICS_WATCHLIST_ITEM(itemId), { method: 'DELETE' })
}

export async function fetchPortfolioGreeks() {
  return _req(API.ANALYTICS_PORTFOLIO_GREEKS)
}
