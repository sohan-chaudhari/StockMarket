import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import GrowthComparison from './GrowthComparison'
import { tooltipItemSorter } from '../../lib/chartOrder'

const GROWTH = {
  version: '1.0.0',
  start_value: 10000,
  window_months: 59,
  window_start: '2021-11-30',
  window_end: '2026-09-30',
  series: ['portfolio', 'nifty', 'sixty_forty', 'equity_sleeve', 'commodity_sleeve', 'fund:1'],
  labels: {
    portfolio: 'Your allocation', nifty: 'NIFTY 50 (TR)', sixty_forty: 'A 60/40 equity/commodity',
    equity_sleeve: 'Equity sleeve', commodity_sleeve: 'Gold/silver sleeve', 'fund:1': 'Alpha Flexi Cap',
  },
  stats: {
    portfolio: { label: 'Your allocation', end_value: 16473, cagr_pct: 11.14, volatility_pct: 7.56, max_drawdown_pct: -7.01, consistency_pct: 70.7, worst_month_pct: -6.36 },
    nifty: { label: 'NIFTY 50 (TR)', end_value: 13701, cagr_pct: 7.6, volatility_pct: 13.35, max_drawdown_pct: -14.77, consistency_pct: 56.9, worst_month_pct: -11.31 },
    sixty_forty: { label: 'A 60/40 equity/commodity', end_value: 14039, cagr_pct: 7.1, volatility_pct: 8.23, max_drawdown_pct: -8.5, consistency_pct: 61.4, worst_month_pct: -6.77 },
    equity_sleeve: { label: 'Equity sleeve', end_value: 18593, cagr_pct: 14.2, volatility_pct: 12.39, max_drawdown_pct: -13.07, consistency_pct: 69.0, worst_month_pct: -10.63 },
    commodity_sleeve: { label: 'Gold/silver sleeve', end_value: 13451, cagr_pct: 6.24, volatility_pct: 0.92, max_drawdown_pct: -0.16, consistency_pct: 98.3, worst_month_pct: -0.16 },
  },
  monthly: [
    { date: '2021-11', portfolio: 10000, nifty: 10000, sixty_forty: 10000, equity_sleeve: 10000, commodity_sleeve: 10000 },
    { date: '2026-09', portfolio: 16473, nifty: 13701, sixty_forty: 14039, equity_sleeve: 18593, commodity_sleeve: 13451 },
  ],
  capture: {
    portfolio: { upside_pct: 60.2, downside_pct: 25.1, n_up: 33, n_down: 25, up_mean_portfolio_pct: 2.01, up_mean_benchmark_pct: 3.33, down_mean_portfolio_pct: -0.71, down_mean_benchmark_pct: -2.81 },
    commodity_sleeve: { upside_pct: 18.4, downside_pct: -13.1, n_up: 33, n_down: 25, up_mean_portfolio_pct: 0.61, up_mean_benchmark_pct: 3.33, down_mean_portfolio_pct: 0.37, down_mean_benchmark_pct: -2.81 },
  },
  disclosure: 'Realised history, not a projection.',
}

describe('GrowthComparison', () => {
  it('sorts the hover card top-to-bottom by value (highest line first)', () => {
    // Recharts sorts via a lodash-style sortBy (ASCENDING), so the sorter must
    // return -value. This is what makes the card read like the chart.
    const payload = [
      { dataKey: 'commodity_sleeve', value: 13451 },
      { dataKey: 'portfolio', value: 16473 },
      { dataKey: 'sixty_forty', value: 14039 },
      { dataKey: 'nifty', value: 13701 },
      { dataKey: 'equity_sleeve', value: 18593 },
    ]
    const sorted = [...payload]
      .sort((a, b) => tooltipItemSorter(a) - tooltipItemSorter(b))
      .map((i) => i.dataKey)
    expect(sorted).toEqual(['equity_sleeve', 'portfolio', 'sixty_forty', 'nifty', 'commodity_sleeve'])
    // and it is NOT alphabetical (the earlier bug)
    expect(sorted[0]).not.toBe('commodity_sleeve')
  })

  it('puts an item with no value last', () => {
    expect(tooltipItemSorter({ dataKey: 'x' })).toBe(Number.POSITIVE_INFINITY)
  })
  it('states the growth and the hedge in plain language', () => {
    render(<GrowthComparison growth={GROWTH} />)
    expect(screen.getByText(/Growth of ₹10,000/)).toBeInTheDocument()
    expect(screen.getByText(/ahead of NIFTY/)).toBeInTheDocument()
    expect(screen.getByText(/gold.silver sleeve did the cushioning/)).toBeInTheDocument()
  })

  it('shows every series with its numbers', () => {
    render(<GrowthComparison growth={GROWTH} />)
    expect(screen.getAllByText('Your allocation').length).toBeGreaterThan(0)
    expect(screen.getAllByText('NIFTY 50 (TR)').length).toBeGreaterThan(0)
    expect(screen.getAllByText('A 60/40 equity/commodity').length).toBeGreaterThan(0)
    expect(screen.getAllByText('₹16,473').length).toBeGreaterThan(0)
    expect(screen.getAllByText('11.14%').length).toBeGreaterThan(0)
    expect(screen.getAllByText('-7.01%').length).toBeGreaterThan(0)
  })

  it('toggles the per-fund lines', () => {
    render(<GrowthComparison growth={GROWTH} />)
    const btn = screen.getByText(/Show the 1 funds/)
    fireEvent.click(btn)
    expect(screen.getByText(/Hide the 1 funds/)).toBeInTheDocument()
  })

  it('shows the up/down capture — the design claim, measured', () => {
    render(<GrowthComparison growth={GROWTH} />)
    expect(screen.getByText(/Capture vs NIFTY 50/)).toBeInTheDocument()
    expect(screen.getAllByText(/of the upside/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/of the downside/).length).toBeGreaterThan(0)
    expect(screen.getByText(/cushioned/)).toBeInTheDocument()
  })

  it('renders an explicit unavailable state', () => {
    render(<GrowthComparison growth={null} />)
    expect(screen.getByText(/Comparison unavailable/)).toBeInTheDocument()
  })

  it('handles a payload with no monthly rows', () => {
    render(<GrowthComparison growth={{ monthly: [] }} />)
    expect(screen.getByText(/Comparison unavailable/)).toBeInTheDocument()
  })
})
