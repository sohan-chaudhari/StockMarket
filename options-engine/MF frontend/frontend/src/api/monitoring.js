import client from './client'

export const getRebalanceSuggestions = (sessionId) =>
  client.get('/monitoring/rebalance-suggestions', sessionId ? { params: { session_id: sessionId } } : {})

export const getAlerts = () =>
  client.get('/monitoring/alerts')

export const getSnapshots = () =>
  client.get('/monitoring/snapshots')
