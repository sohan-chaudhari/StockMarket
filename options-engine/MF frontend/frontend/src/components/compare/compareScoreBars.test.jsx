import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import OverallRankingBars from './OverallRankingBars'
import GroupScoreBars from './GroupScoreBars'

const FUNDS = [
  { scheme_code: 'A', scheme_name: 'Alpha Flexi Cap Fund', amc_short_name: 'Alpha MF', color: '#33b1ff' },
  { scheme_code: 'B', scheme_name: 'Beta Flexi Cap Fund', amc_short_name: 'Beta MF', color: '#be95ff' },
]

const METRICS = [
  { metric_name: 'cagr_3y', higher_is_better: true, values: { A: 0.19, B: 0.15 } },
  { metric_name: 'sharpe_3y', higher_is_better: true, values: { A: 1.01, B: 0.99 } },
  { metric_name: 'max_drawdown', higher_is_better: false, values: { A: 0.31, B: 0.29 } },
  { metric_name: 'volatility_3y', higher_is_better: false, values: { A: 0.14, B: 0.16 } },
]

const REFERENCE = {
  n_peers: 38,
  benchmark_code: 'NIFTY500',
  category_average: { cagr_3y: { median: 0.142 }, sharpe_3y: { median: 0.63 }, max_drawdown: { median: 0.277 }, volatility_3y: { median: 0.145 } },
  benchmark: { cagr_3y: 0.084 },
}

describe('OverallRankingBars', () => {
  it('renders a coloured bar per fund, sorted by score, with the winner starred', () => {
    render(<OverallRankingBars funds={FUNDS} scores={{ A: 77, B: 23 }} winner="A" />)
    expect(screen.getByText('Alpha Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('Beta Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('77')).toBeInTheDocument()
    expect(screen.getByText('23')).toBeInTheDocument()
    expect(screen.getByText(/Normalized score \/ 100/)).toBeInTheDocument()
  })
})

describe('GroupScoreBars', () => {
  it('renders the four metric groups, funds, category average and benchmark', () => {
    render(<GroupScoreBars funds={FUNDS} metrics={METRICS} reference={REFERENCE} />)
    for (const g of ['Returns', 'Risk-adjusted', 'Risk', 'Other']) {
      expect(screen.getByText(g)).toBeInTheDocument()
    }
    expect(screen.getByText('Alpha MF')).toBeInTheDocument()
    expect(screen.getByText(/Category avg/)).toBeInTheDocument()
    expect(screen.getByText('NIFTY500')).toBeInTheDocument()
  })

  it('normalises by default and toggles the segment labels to raw values', () => {
    render(<GroupScoreBars funds={FUNDS} metrics={METRICS} reference={REFERENCE} />)
    const toggle = screen.getByRole('button', { name: /Normalize/ })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })
})
