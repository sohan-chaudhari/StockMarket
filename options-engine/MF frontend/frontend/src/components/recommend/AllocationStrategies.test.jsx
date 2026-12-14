import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AllocationStrategies, { SleeveDonut } from './AllocationStrategies'

const renderA = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>)

const STRATEGIES = [
  {
    label: 'Protect', equity_pct: 50, score: 97.9,
    sleeves: { equity: 0.5, debt: 0.4, arbitrage: 0.1 },
    funds: [
      { scheme_id: 1, fund_name: 'Alpha Flexi Cap', sleeve: 'equity', weight: 0.5 },
      { scheme_id: 2, fund_name: 'Beta Liquid', sleeve: 'debt', weight: 0.4 },
      { scheme_id: 3, fund_name: 'Gamma Arbitrage', sleeve: 'arbitrage', weight: 0.1 },
    ],
    metrics: { growth_pct: 10.2, consistency_pct: 99.6, prob_success_pct: 100, cvar_95_pct: 2.4, max_drawdown_pct: 4.5, median_terminal: 1320000 },
  },
  {
    label: 'Balance', equity_pct: 57, score: 99.0,
    sleeves: { equity: 0.57, debt: 0.34, arbitrage: 0.09 },
    funds: [
      { scheme_id: 1, fund_name: 'Alpha Flexi Cap', sleeve: 'equity', weight: 0.57 },
      { scheme_id: 2, fund_name: 'Beta Liquid', sleeve: 'debt', weight: 0.34 },
      { scheme_id: 3, fund_name: 'Gamma Arbitrage', sleeve: 'arbitrage', weight: 0.09 },
    ],
    metrics: { growth_pct: 10.4, consistency_pct: 100, prob_success_pct: 100, cvar_95_pct: 2.5, max_drawdown_pct: 4.6, median_terminal: 1350000 },
  },
  {
    label: 'Grow', equity_pct: 64, score: 95.0,
    sleeves: { equity: 0.64, debt: 0.28, arbitrage: 0.08 },
    funds: [{ scheme_id: 1, fund_name: 'Alpha Flexi Cap', sleeve: 'equity', weight: 0.64 }],
    metrics: { growth_pct: 10.5, consistency_pct: 99.9, prob_success_pct: 100, cvar_95_pct: 2.6, max_drawdown_pct: 4.8, median_terminal: 1360000 },
  },
]

const ALLOCATION = {
  strategies: STRATEGIES,
  strategy_meta: { version: '1.0.0', n_funds: 5, n_combinations_scored: 81, band: 'moderate', disclosure: 'Simulated.' },
  sleeve_options: {
    equity: [{ scheme_id: 1, fund_name: 'Alpha Flexi Cap', final_score: 91.2 }],
    debt: [{ scheme_id: 2, fund_name: 'Beta Liquid', final_score: 70.1 }],
  },
  diversification: {
    score: {
      status: 'ok', score: 58.6, label: 'Average', meaning: 'Some overlap',
      worst_prs: 93.0, n_scored: 10, capped_by_worst_pair: true,
      overlapping_pairs: [{
        a: 'x', b: 'y', a_name: 'Overlap Fund A', b_name: 'Overlap Fund B', score: 93.0,
      }],
    },
    measured: { effective_bets: 3.0 },
    holdings_coverage: { checkable_for_overlap: 2, n_funds: 2 },
  },
}

const FUNDS = [
  {
    scheme_id: 1, scheme_code: '1', scheme_name: 'Alpha Flexi Cap',
    sleeve: 'equity', sub_sleeve: 'flexi', tier: 'Top', tier_display: 'Top',
    tier_score: 91, suggested_allocation_percent: 57, cagr_3y: 14,
    sharpe_3y: 1.1, ter_percent: 0.7, selection_reason: 'Selected as the flexi exposure.',
  },
  {
    scheme_id: 2, scheme_code: '2', scheme_name: 'Beta Liquid',
    sleeve: 'debt', sub_sleeve: 'liquid', tier: 'Good', tier_display: 'Good',
    tier_score: 70, suggested_allocation_percent: 43, cagr_3y: 6,
    sharpe_3y: 1.2, ter_percent: 0.3, selection_reason: 'Selected as the liquid exposure.',
  },
]

describe('SleeveDonut', () => {
  it('renders one arc per non-zero sleeve and a centre label', () => {
    const { container } = render(
      <SleeveDonut sleeves={{ equity: 0.6, debt: 0.4 }} centreTop="60%" centreBottom="equity" />,
    )
    expect(container.querySelectorAll('path')).toHaveLength(2)
    expect(screen.getByText('60%')).toBeInTheDocument()
    expect(screen.getByText('equity')).toBeInTheDocument()
  })
})

describe('AllocationStrategies', () => {
  it('shows the backend-recommended strategy by default, not the first in the list', () => {
    renderA(<AllocationStrategies allocation={ALLOCATION} funds={FUNDS} strategyIndex={2} />)
    expect(screen.getByText('recommended for your target')).toBeInTheDocument()
    expect(screen.getAllByText(/Grow/).length).toBeGreaterThan(0)
  })

  it('leaves the holdings table to its own full-width card', () => {
    renderA(<AllocationStrategies allocation={ALLOCATION} funds={FUNDS} strategyIndex={2} />)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText('Alpha Flexi Cap')).not.toBeInTheDocument()
  })

  it('lets the user switch to an alternative strategy via the dropdown', () => {
    renderA(<AllocationStrategies allocation={ALLOCATION} funds={FUNDS} strategyIndex={2} />)
    fireEvent.change(screen.getByRole('combobox', { name: /strategy/i }), { target: { value: '0' } })
    expect(screen.getByText('alternative risk level')).toBeInTheDocument()
  })

  it('fires the diversification control', () => {
    const onNFundsChange = vi.fn()
    renderA(<AllocationStrategies allocation={ALLOCATION} funds={FUNDS} nFunds={5} onNFundsChange={onNFundsChange} />)
    const selects = screen.getAllByRole('combobox')
    fireEvent.change(selects[1], { target: { value: '3' } })
    expect(onNFundsChange).toHaveBeenCalledWith(3)
  })

  it('shows the measured diversification score and the overlapping pair in the hero', () => {
    renderA(<AllocationStrategies allocation={ALLOCATION} funds={FUNDS} strategyIndex={2} />)
    expect(screen.getByText('58.6')).toBeInTheDocument()
    expect(screen.getByText('Average')).toBeInTheDocument()
    expect(screen.getByText(/Overlapping funds/i)).toBeInTheDocument()
    expect(screen.getByText(/Overlap Fund A/)).toBeInTheDocument()
    expect(screen.getByText(/Overlap Fund B/)).toBeInTheDocument()
    expect(screen.getByText('3.0')).toBeInTheDocument()
  })

  it('does not render the removed alternatives panel or six-metric block', () => {
    renderA(<AllocationStrategies allocation={ALLOCATION} funds={FUNDS} strategyIndex={2} />)
    expect(screen.queryByText(/Alternatives considered in each sleeve/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Median annual growth/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Target vs realised/i)).not.toBeInTheDocument()
  })

  it('offers to run the optimiser when no strategies exist', () => {
    const onRegenerate = vi.fn()
    renderA(<AllocationStrategies allocation={{}} onRegenerate={onRegenerate} />)
    fireEvent.click(screen.getByText('Run the optimiser'))
    expect(onRegenerate).toHaveBeenCalled()
  })
})
