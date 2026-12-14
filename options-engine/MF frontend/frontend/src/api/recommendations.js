import client from './client'

export const generateRecommendations = (payload = {}) =>
  client.post('/recommendations/generate', payload)

export const getLatestRecommendation = () =>
  client.get('/recommendations/latest')

export const getRecommendationSession = (sessionId) =>
  client.get(`/recommendations/${sessionId}`)

/** Growth of ₹10,000 — realised history vs NIFTY and a plain 60/40 book. */
export const getGrowthComparison = (sessionId) =>
  client.get(`/recommendations/${sessionId}/growth`)

/** Per-fund narrations, generated lazily so the plan renders immediately. */
export const generateExplanations = (sessionId) =>
  client.post(`/recommendations/${sessionId}/explanations`)

export const getBestFunds = (topN = 5) =>
  client.get('/recommendations/best-funds', { params: { top_n: topN } })

/** Explore recommendations by sleeve / canonical category, with investor fit. */
export const exploreRecommendations = (params = {}) =>
  client.get('/recommendations/explore', { params })

/** Fast custom query over the certified universe (UI upgrade, P1). */
export const queryRecommendations = (spec = {}) =>
  client.post('/recommendations/query', { spec })

/** Build and persist the full plan from an exploratory screen's universe. */
export const applyScreen = (spec = {}) =>
  client.post('/recommendations/query/apply', { spec })

/** Filter options + snapshot metadata for the query rail. */
export const getRecommendationUniverseMeta = () =>
  client.get('/recommendations/meta')

/** 25 precomputed top books: 5 risk levels × 5 DNA templates. */
export const getRecommendationBuckets = () =>
  client.get('/recommendations/buckets')
