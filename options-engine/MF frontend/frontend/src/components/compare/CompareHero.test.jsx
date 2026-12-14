import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import CompareHero from './CompareHero'

const FUNDS = [
  {
    scheme_code: 'A', scheme_name: 'Alpha Flexi Cap Fund', amc_short_name: 'Alpha MF',
    plan_type: 'Direct', color: '#33b1ff', tier: 'Top', tier_display: 'Top', tier_score: 88.4,
    cagr_3y: 0.181, sharpe_3y: 1.12, volatility_3y: 0.16, ter_percent: 0.62, aum_crores: 12450,
  },
  {
    scheme_code: 'B', scheme_name: 'Beta Flexi Cap Fund', amc_short_name: 'Beta MF',
    plan_type: 'Direct', color: '#be95ff', tier: 'Good', tier_display: 'Good', tier_score: 71.2,
    cagr_3y: 0.15, sharpe_3y: 0.9, volatility_3y: 0.18, ter_percent: 0.95, aum_crores: 3200,
  },
]

const METRICS = [
  { metric_name: 'cagr_3y', display_name: '3Y CAGR', winner: 'A' },
  { metric_name: 'sharpe_3y', display_name: '3Y Sharpe Ratio', winner: 'A' },
  { metric_name: 'ter_percent', display_name: 'Expense Ratio (TER)', winner: 'B' },
]

describe('CompareHero', () => {
  it('renders one identity card per fund with its colour and tier', () => {
    render(<CompareHero funds={FUNDS} metrics={METRICS} reference={{}} />)
    expect(screen.getByText('Alpha Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('Beta Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getAllByText('Top').length).toBeGreaterThan(0)
    expect(screen.queryByText('Unrated')).not.toBeInTheDocument()
  })

  it('states the winner per dimension (win tally + verdict)', () => {
    render(<CompareHero funds={FUNDS} metrics={METRICS} reference={{}} />)
    expect(screen.getByText(/leads 2 of 3 compared dimensions/)).toBeInTheDocument()
    expect(screen.getByText(/strongest on 3Y CAGR, 3Y Sharpe Ratio/)).toBeInTheDocument()
  })

  it('reports a split decision when funds tie', () => {
    const tied = [
      { metric_name: 'cagr_3y', display_name: '3Y CAGR', winner: 'A' },
      { metric_name: 'ter_percent', display_name: 'TER', winner: 'B' },
    ]
    render(<CompareHero funds={FUNDS} metrics={tied} reference={{}} />)
    expect(screen.getByText(/Split decision/)).toBeInTheDocument()
  })

  it('shows honest peer context when provided', () => {
    render(<CompareHero
      funds={FUNDS}
      metrics={METRICS}
      reference={{ category_label: 'Equity - Flexi Cap', plan_type: 'Direct', n_peers: 38, as_of: '2026-06-30', benchmark_code: 'NIFTY500' }}
    />)
    expect(screen.getByText(/Equity - Flexi Cap/)).toBeInTheDocument()
    expect(screen.getByText(/38 peers/)).toBeInTheDocument()
    expect(screen.getByText(/benchmark NIFTY500/)).toBeInTheDocument()
  })

  it('opens a fund when its card is clicked', () => {
    const onOpen = vi.fn()
    render(<CompareHero funds={FUNDS} metrics={METRICS} reference={{}} onOpen={onOpen} />)
    fireEvent.click(screen.getByText('Beta Flexi Cap Fund'))
    expect(onOpen).toHaveBeenCalledWith('B')
  })

  it('reads per-fund metrics from the funds payload (never a blank Sharpe/Volatility)', () => {
    const withMetrics = [
      { ...FUNDS[0], metrics: { cagr_3y: 0.124, sharpe_3y: 1.01, volatility_3y: 0.1261, ter_percent: 0.69 } },
      { ...FUNDS[1], metrics: { cagr_3y: 0.1533, sharpe_3y: 0.99, volatility_3y: 0.1197, ter_percent: 0.77 } },
    ]
    render(<CompareHero funds={withMetrics} metrics={METRICS} reference={{}} />)
    expect(screen.getByText('1.01')).toBeInTheDocument()
    expect(screen.getByText('0.99')).toBeInTheDocument()
    expect(screen.getByText('12.6%')).toBeInTheDocument()
    expect(screen.queryAllByText('—')).toHaveLength(0)
  })
})
