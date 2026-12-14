import client from './client'

export const getPortfolioAnalytics = (sessionId) =>
  client.get('/portfolio/analytics', sessionId ? { params: { session_id: sessionId } } : {})

export const getPortfolioHistory = (sessionId) =>
  client.get('/portfolio/history', sessionId ? { params: { session_id: sessionId } } : {})

export const getPortfolioAttribution = (sessionId, params = {}) =>
  client.get('/portfolio/attribution', {
    params: { ...(sessionId ? { session_id: sessionId } : {}), ...params },
  })

export const optimizePortfolio = (body) =>
  client.post('/portfolio/optimize', body)

export const getPortfolioFrontier = (body) =>
  client.post('/portfolio/frontier', body)

export const getCategoryCorrelation = (params = {}) =>
  client.get('/portfolio/category-correlation', { params })
