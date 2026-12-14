import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import DiversificationSummary from './DiversificationSummary'

const ALLOCATION = {
  cap_mix_final: {
    realised: { defensive: 0.4, mid: 0.3, small: 0.3 },
    max_weight_of_equity: 0.32, pure_n: 4, cap_satisfied: true,
  },
  diversification: {
    redundancy: {
      status: 'ok', n_scored: 10, n_pairs: 10, mean_score: 41.2,
      worst_pair: { a_name: 'Fund A', b_name: 'Fund B', score: 61.4, category: 'High similarity' },
    },
    holdings_coverage: { checkable_for_overlap: 3, n_funds: 5 },
    measured: { effective_bets: 2.4 },
  },
}

describe('DiversificationSummary', () => {
  it('shows the cap mix, PRS category and coverage separately', () => {
    render(<DiversificationSummary allocation={ALLOCATION} funds={[{}, {}, {}, {}, {}]} />)
    expect(screen.getByText('High similarity')).toBeInTheDocument()
    expect(screen.getByText(/3 of 5/)).toBeInTheDocument()
    expect(screen.getByText('2.4')).toBeInTheDocument()
    expect(screen.getByText(/defensive 40.0%/i)).toBeInTheDocument()
  })

  it('says not measured instead of implying zero redundancy', () => {
    render(<DiversificationSummary allocation={{}} funds={[{}, {}]} />)
    expect(screen.getByText('Not measured')).toBeInTheDocument()
    expect(screen.getByText(/not evidence of zero overlap/i)).toBeInTheDocument()
  })
})
