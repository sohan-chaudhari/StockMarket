import client from './client'

export const listFunds = (params = {}) =>
  client.get('/funds', { params })

export const getCategories = () =>
  client.get('/funds/categories')

export const getFundDetail = (schemeCode) =>
  client.get(`/funds/${schemeCode}`)

export const getNavOn = (schemeCode, dateStr) =>
  client.get(`/funds/${schemeCode}/nav-on`, { params: { date: dateStr } })

/**
 * UX-022/UX-023: benchmark returns for the same periods and the ranking-currency stamp.
 * `plan_type` is omitted when not applicable so the server does not filter peers by a null plan.
 */
export const getPerformanceReference = ({ category, planType } = {}) =>
  client.get('/funds/performance-reference', {
    params: {
      ...(category ? { category } : {}),
      ...(planType ? { plan_type: planType } : {}),
    },
  })

export const compareFunds = (schemeCodes) =>
  client.get('/funds/compare', { params: { scheme_codes: schemeCodes.join(',') } })

export const getCompareSeries = (schemeCodes, kind = 'growth', years = 5) =>
  client.get('/funds/compare-series', {
    params: { scheme_codes: schemeCodes.join(','), kind, years },
  })

export const getCompareVerdict = (schemeCodes) =>
  client.post('/funds/compare-verdict', { scheme_codes: schemeCodes })

export const getPeerAnalysis = (schemeCode) =>
  client.get(`/funds/${schemeCode}/peer-analysis`)

export const getNavHistory = (schemeCode, years = 3, resample = 'monthly') =>
  client.get(`/funds/${schemeCode}/nav-history`, { params: { years, resample } })

export const getRollingReturns = (schemeCode) =>
  client.get(`/funds/${schemeCode}/rolling-returns`)

export const getCalendarYearPerformance = (schemeCode) =>
  client.get(`/funds/${schemeCode}/calendar-year-performance`)

export const getDrawdownAnalysis = (schemeCode) =>
  client.get(`/funds/${schemeCode}/drawdown-analysis`)

export const getLumpsumVsSIP = (schemeCode, params = {}) =>
  client.get(`/funds/${schemeCode}/lumpsum-vs-sip`, { params })

export const analyzeSWP = (schemeCode, body) =>
  client.post(`/funds/${schemeCode}/swp-analyze`, body)

export const analyzeValueAveraging = (schemeCode, body) =>
  client.post(`/funds/${schemeCode}/value-averaging`, body)

export const analyzeSequenceOfReturnsRisk = (schemeCode, body) =>
  client.post(`/funds/${schemeCode}/sequence-of-returns-risk`, body)

export const getPortfolioOverlap = (body) =>
  client.post('/funds/portfolio-overlap', body)
