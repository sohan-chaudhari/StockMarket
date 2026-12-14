import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import RiskDisclosurePanel from './RiskDisclosurePanel'

const ALLOCATION = {
  cap_mix_final: {
    stage: 'final', version: '0.1.0', pure_n: 4, pure_equity_share: 0.85,
    max_weight_of_equity: 0.32, max_weight_of_portfolio: 0.272,
    cap: 0.4, cap_satisfied: true, realised: { defensive: 0.39, mid: 0.29, small: 0.32 },
  },
  diversification: {
    redundancy: {
      status: 'ok', mean_score: 41.2, n_scored: 10, n_pairs: 10,
      worst_pair: { a_name: 'HDFC Flexi Cap', b_name: 'SBI Large & Midcap', score: 61.4 },
    },
    holdings_coverage: { checkable_for_overlap: 3, n_funds: 5 },
    guardrail_notes: ['A mid-cap substitute was preferred on the risk-shaped objective.'],
  },
  validation: { ok: true, violations: [] },
  health: { overall: 86, grade: 'Excellent' },
  consistency: { ok: true, violations: [] },
}

describe('RiskDisclosurePanel', () => {
  it('shows the final cap and keeps 40% of equity distinct from the portfolio', () => {
    render(<RiskDisclosurePanel allocation={ALLOCATION} />)
    expect(screen.getByText(/40% of the pure-equity sleeve/i)).toBeInTheDocument()
    expect(screen.getByText('32.0%')).toBeInTheDocument()
    expect(screen.getByText('27.2%')).toBeInTheDocument()
    expect(screen.getByText(/3 of 5/i)).toBeInTheDocument()
  })

  it('says unavailable rather than showing a zero for a missing audit block', () => {
    render(<RiskDisclosurePanel allocation={{}} />)
    expect(screen.getAllByText(/unavailable for this session/i).length).toBeGreaterThan(0)
  })
})
