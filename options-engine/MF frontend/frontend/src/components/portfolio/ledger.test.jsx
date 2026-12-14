import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import LedgerOverview from './LedgerOverview'
import HoldingsTable from './HoldingsTable'
import PortfolioHealthPanel from './PortfolioHealthPanel'

const SUMMARY = {
  as_of: '2026-10-14',
  n_transactions: 2,
  totals: {
    value: 115000,
    invested: 100000,
    unrealised_gain: 15000,
    realised_gain: 1800,
    n_holdings: 2,
    n_missing_nav: 0,
    n_stale_nav: 1,
    is_partial: false,
  },
  performance: { xirr_pct: 14.2, twr_pct: 12.8, absolute_pct: 15.0, annualised_pct: 13.1, window_days: 730 },
  holdings: [],
  disclosure: ['1 holding(s) use a NAV older than 5 days.'],
}

const HOLDINGS = [
  {
    scheme_id: 1, scheme_name: 'HDFC Flexi Cap Fund - Direct Plan - Growth',
    scheme_category: 'Flexi Cap Fund', units: 100, nav: 115, nav_date: '2026-01-30',
    value: 11500, invested_cost: 10050, unrealised_gain: 1450, weight_pct: 62.5,
    xirr_pct: 12.4, is_stale: true, nav_missing: false, units_is_estimated: false,
  },
  {
    scheme_id: 2, scheme_name: 'ICICI Pru Short Term Fund',
    scheme_category: 'Short Duration Fund', units: 80, nav: null, nav_date: null,
    value: null, invested_cost: 1000, unrealised_gain: null, weight_pct: null,
    xirr_pct: null, is_stale: false, nav_missing: true, units_is_estimated: true,
  },
]

describe('LedgerOverview', () => {
  it('shows the value, invested capital and the investor XIRR', () => {
    render(<LedgerOverview summary={SUMMARY} />)
    expect(screen.getByText('Current value')).toBeInTheDocument()
    expect(screen.getByText('Your XIRR')).toBeInTheDocument()
    expect(screen.getByText('Unrealised gain')).toBeInTheDocument()
    expect(screen.getByText('Realised gain')).toBeInTheDocument()
  })

  it('explains the difference between XIRR and time-weighted return', () => {
    render(<LedgerOverview summary={SUMMARY} />)
    expect(screen.getByText(/money-weighted/)).toBeInTheDocument()
    expect(screen.getByText(/strips out cash-flow timing/)).toBeInTheDocument()
  })

  it('surfaces every caveat the server raised, never hides it', () => {
    render(<LedgerOverview summary={SUMMARY} />)
    expect(screen.getByText(/older than 5 days/)).toBeInTheDocument()
  })

  it('renders an honest empty state instead of a zero portfolio', () => {
    render(<LedgerOverview summary={{ ...SUMMARY, totals: { ...SUMMARY.totals, n_holdings: 0 } }} />)
    expect(screen.getByText('No holdings recorded yet')).toBeInTheDocument()
  })

  it('shows value over time from the recorded snapshots', () => {
    render(<LedgerOverview summary={SUMMARY} snapshots={[
      { valuation_date: '2026-10-11', value: 380000 },
      { valuation_date: '2026-10-12', value: 383000 },
      { valuation_date: '2026-10-13', value: 3886247 },
    ]} />)
    expect(screen.getByText('Value over time')).toBeInTheDocument()
    expect(screen.getByText(/2026-10-11 → 2026-10-13/)).toBeInTheDocument()
    // it says plainly that the history is short because the ledger was only just connected
    expect(screen.getByText(/history starts when you connected your holdings/i)).toBeInTheDocument()
  })

  it('does not invent a trend from a single snapshot', () => {
    render(<LedgerOverview summary={SUMMARY} snapshots={[{ valuation_date: '2026-10-13', value: 3886247 }]} />)
    expect(screen.queryByText('Value over time')).not.toBeInTheDocument()
  })
})

describe('HoldingsTable', () => {
  it('renders a holding with its weight and per-fund XIRR', () => {
    render(<HoldingsTable holdings={HOLDINGS} />)
    expect(screen.getByText(/HDFC Flexi Cap/)).toBeInTheDocument()
    expect(screen.getByText('62.5%')).toBeInTheDocument()
  })

  it('labels an estimated holding and does NOT repeat a per-row stale badge', () => {
    render(<HoldingsTable holdings={HOLDINGS} />)
    expect(screen.getByText('estimated')).toBeInTheDocument()
    // Freshness is stated once, at the top of the page — not on every row.
    expect(screen.queryByText('stale NAV')).not.toBeInTheDocument()
  })

  it('shows an explicit missing-NAV state rather than a zero value', () => {
    render(<HoldingsTable holdings={HOLDINGS} />)
    expect(screen.getByText('no NAV')).toBeInTheDocument()
    // the unvalued row must not claim a weight or a gain
    expect(screen.queryByText('0.0%')).not.toBeInTheDocument()
  })

  it('renders an empty state when nothing is held', () => {
    render(<HoldingsTable holdings={[]} />)
    expect(screen.getByText('Nothing held')).toBeInTheDocument()
  })
})

const HEALTH_PAYLOAD = {
  as_of: '2026-10-14',
  health: {
    overall_score: 68.5,
    grade: 'Good',
    coverage: 0.82,
    version: 'portfolio-health-2.0.0',
    strengths: ['Equity 70% is within 10pp of your stated comfort (70%)'],
    concerns: ['Only 2 fund(s) — under-diversified'],
    actions: [{ dimension: 'diversification', label: 'Diversification', score: 48.0, action: 'Reduce the largest position.' }],
    dimensions: [
      { key: 'suitability', label: 'Investor Suitability', score: 100, coverage: 0.4, status: 'Excellent', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
      { key: 'performance', label: 'Performance Quality', score: 75, coverage: 0.75, status: 'Good', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
      { key: 'risk', label: 'Risk', score: 70, coverage: 1, status: 'Good', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
      { key: 'diversification', label: 'Diversification', score: 48, coverage: 1, status: 'Poor', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
      { key: 'quality', label: 'Fund Quality', score: null, coverage: 0, status: 'n/a', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
      { key: 'cost', label: 'Cost & Exit Friction', score: 75, coverage: 0.5, status: 'Good', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
      { key: 'data_confidence', label: 'Data Confidence', score: 72, coverage: 1, status: 'Good', evidence: [], drivers: [], positives: [], issues: [], what_would_change: '' },
    ],
    disclosure: ['No data for: Fund Quality — excluded from the score (weights renormalised), never defaulted.'],
  },
  disclosure: ['No data for: Fund Quality — excluded from the score (weights renormalised), never defaulted.'],
}

describe('PortfolioHealthPanel', () => {
  it('renders all seven dimensions', () => {
    render(<PortfolioHealthPanel payload={HEALTH_PAYLOAD} />)
    for (const label of ['Investor Suitability', 'Performance Quality', 'Risk',
      'Diversification', 'Fund Quality', 'Cost & Exit Friction', 'Data Confidence']) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })

  it('shows n/a for a dimension with no data rather than a neutral score', () => {
    render(<PortfolioHealthPanel payload={HEALTH_PAYLOAD} />)
    expect(screen.getByText('n/a')).toBeInTheDocument()
    expect(screen.getByText(/never scored as neutral/)).toBeInTheDocument()
    expect(screen.getByText(/Not scored here: Fund Quality/)).toBeInTheDocument()
  })

  it('shows the data coverage and the caveats', () => {
    render(<PortfolioHealthPanel payload={HEALTH_PAYLOAD} />)
    expect(screen.getByText('82%')).toBeInTheDocument()
    expect(screen.getByText(/never defaulted/)).toBeInTheDocument()
  })

  it('renders the strengths and concerns, and defers the advice to the Action Center', () => {
    render(<PortfolioHealthPanel payload={HEALTH_PAYLOAD} />)
    expect(screen.getByText(/within 10pp of your stated comfort/)).toBeInTheDocument()
    expect(screen.getByText(/under-diversified/)).toBeInTheDocument()
    // There is exactly ONE action surface on the page; the health panel does not duplicate it.
    expect(screen.queryByText('What to do')).not.toBeInTheDocument()
    expect(screen.queryByText(/Reduce the largest position/)).not.toBeInTheDocument()
    expect(screen.getByText('Action Center')).toBeInTheDocument()
  })

  it('renders an honest empty state when there is nothing to score', () => {
    render(<PortfolioHealthPanel payload={{ health: null, disclosure: ['No holdings recorded yet.'] }} />)
    expect(screen.getByText('Not enough to score yet')).toBeInTheDocument()
    expect(screen.getByText('No holdings recorded yet.')).toBeInTheDocument()
  })
})
