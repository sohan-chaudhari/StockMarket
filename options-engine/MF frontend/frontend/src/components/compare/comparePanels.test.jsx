import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import CostImpactPanel from './CostImpactPanel'
import OverlapMatrix from './OverlapMatrix'

const FUNDS = [
  { scheme_code: 'A', scheme_name: 'Alpha Flexi Cap Fund', amc_short_name: 'Alpha MF', color: '#33b1ff', ter_percent: 0.62 },
  { scheme_code: 'B', scheme_name: 'Beta Flexi Cap Fund', amc_short_name: 'Beta MF', color: '#be95ff', ter_percent: 0.95 },
]

describe('CostImpactPanel', () => {
  it('shows TER, the gap to the category median, and the 5-year rupee cost', () => {
    render(<CostImpactPanel funds={FUNDS} reference={{ n_peers: 38, category_average: { ter_percent: { median: 0.75 } } }} />)
    expect(screen.getByText('0.62%')).toBeInTheDocument()
    expect(screen.getByText('0.95%')).toBeInTheDocument()
    expect(screen.getByText('-13 bps vs median')).toBeInTheDocument()
    expect(screen.getByText('+20 bps vs median')).toBeInTheDocument()
    expect(screen.getByText(/Grey tick = category median TER 0.75%/)).toBeInTheDocument()
    expect(screen.getByText(/38 peers/)).toBeInTheDocument()
  })

  it('degrades honestly without a category median', () => {
    render(<CostImpactPanel funds={FUNDS} reference={{}} />)
    expect(screen.getByText(/Category median TER unavailable/)).toBeInTheDocument()
  })
})

describe('OverlapMatrix', () => {
  const result = {
    portfolio_redundancy_score: 42.5,
    redundancy_label: 'moderate',
    pairwise_overlaps: [
      { fund_a: 'Alpha Flexi Cap Fund', fund_b: 'Beta Flexi Cap Fund', overlap_score_pct: 37.5 },
    ],
    top_recurring_stocks: [{ ticker: 'X', stock_name: 'HDFC Bank', n_funds: 2, avg_weight_pct: 6 }],
  }

  it('renders the redundancy headline and the pairwise matrix', () => {
    render(<OverlapMatrix result={result} funds={FUNDS} />)
    expect(screen.getByText(/Portfolio redundancy/)).toBeInTheDocument()
    expect(screen.getByText('moderate')).toBeInTheDocument()
    expect(screen.getAllByText('37.5%').length).toBeGreaterThan(0)
    expect(screen.getByText(/HDFC Bank/)).toBeInTheDocument()
  })

  it('states honestly when holdings are unavailable', () => {
    render(<OverlapMatrix result={null} funds={FUNDS} error="Need at least 2 funds with holdings data." />)
    expect(screen.getByText(/Need at least 2 funds with holdings data/)).toBeInTheDocument()
  })
})
