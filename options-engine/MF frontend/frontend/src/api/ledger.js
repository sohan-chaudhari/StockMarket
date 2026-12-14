import client from './client'

/**
 * The holdings ledger (ADR-056). This is the user's REAL portfolio — what they own —
 * as opposed to `/portfolio/analytics`, which describes the *recommended* model book.
 */
export const getLedger = (params = {}) =>
  client.get('/portfolio/ledger', { params })

export const getLedgerPositions = (params = {}) =>
  client.get('/portfolio/ledger/positions', { params })

export const getPortfolioHealth = (params = {}) =>
  client.get('/portfolio/ledger/health', { params })

export const getPortfolioDiagnosis = (params = {}) =>
  client.get('/portfolio/ledger/diagnosis', { params })

export const getPortfolioRebalancing = (params = {}) =>
  client.get('/portfolio/ledger/rebalancing', { params })

export const getPortfolioScenario = (params = {}) =>
  client.get('/portfolio/ledger/scenario', { params })

export const getPortfolioContribution = (params = {}) =>
  client.get('/portfolio/ledger/contribution', { params })

export const getReplacements = (params = {}) =>
  client.get('/portfolio/ledger/replacements', { params })

export const getVsPlan = (params = {}) =>
  client.get('/portfolio/ledger/vs-plan', { params })

export const getSnapshots = (params = {}) =>
  client.get('/portfolio/ledger/snapshots', { params })

export const recordSnapshot = (params = {}) =>
  client.post('/portfolio/ledger/snapshot', null, { params })

export const acknowledgeRebalancing = (params = {}) =>
  client.post('/portfolio/ledger/rebalancing/acknowledge', null, { params })

export const listTransactions = (params = {}) =>
  client.get('/portfolio/ledger/transactions', { params })

export const addTransaction = (body) =>
  client.post('/portfolio/ledger/transactions', body)

export const updateTransaction = (id, body) =>
  client.patch(`/portfolio/ledger/transactions/${id}`, body)

export const voidTransaction = (id, body = {}) =>
  client.delete(`/portfolio/ledger/transactions/${id}`, { data: body })

export const clearLedger = (params = {}) =>
  client.delete('/portfolio/ledger', { params })
