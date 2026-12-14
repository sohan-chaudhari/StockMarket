import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import PlanVsHoldings from './PlanVsHoldings'
import RebalancingStudio from './RebalancingStudio'
import ReplacementsPanel from './ReplacementsPanel'

const PLAN_PAYLOAD = {
  as_of: '2026-10-14',
  plan: { session_id: 42, created_at: '2026-10-01T10:00:00', n_funds: 3, strategy_index: 1 },
  rows: [
    { scheme_id: 1, scheme_name: 'HDFC Flexi Cap', scheme_category: 'Flexi Cap Fund',
      sleeve: 'equity', plan_weight_pct: 30, actual_weight_pct: 55, delta_pp: 25,
      value: 55000, value_delta: 25000, action: 'OVER' },
    { scheme_id: 2, scheme_name: 'ICICI Short Term', scheme_category: 'Short Duration Fund',
      sleeve: 'debt', plan_weight_pct: 40, actual_weight_pct: 45, delta_pp: 5,
      value: 45000, value_delta: 5000, action: 'ALIGNED' },
    { scheme_id: 3, scheme_name: 'Nippon Small Cap', scheme_category: 'Small Cap Fund',
      sleeve: 'equity', plan_weight_pct: 30, actual_weight_pct: null, delta_pp: null,
      value: null, value_delta: null, action: 'NOT_HELD' },
  ],
  sleeves: [
    { sleeve: 'equity', plan_pct: 60, actual_pct: 55, drift_pp: -5 },
    { sleeve: 'debt', plan_pct: 40, actual_pct: 45, drift_pp: 5 },
  ],
  summary: {
    n_plan_funds: 3, n_held: 2, n_not_held: 1, n_not_in_plan: 0,
    n_aligned: 1, n_over: 1, n_under: 0, alignment_pct: 85, total_abs_drift_pp: 30,
  },
  disclosure: [
    'This compares weights only. It does NOT price the switch — exit load, STT and capital-gains tax live in the Rebalancing Studio, which has the holding periods and cost basis.',
  ],
}

describe('PlanVsHoldings (D1)', () => {
  it('shows the plan, what you hold, the gap and the rupee difference', () => {
    render(<PlanVsHoldings payload={PLAN_PAYLOAD} />)
    expect(screen.getByText('HDFC Flexi Cap')).toBeInTheDocument()
    expect(screen.getByText('+25.0pp')).toBeInTheDocument()
    expect(screen.getAllByText('Over').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Not held').length).toBeGreaterThan(0)
  })

  it('reports an alignment figure and the sleeve view', () => {
    render(<PlanVsHoldings payload={PLAN_PAYLOAD} />)
    expect(screen.getByText('85% aligned')).toBeInTheDocument()
    expect(screen.getByText('By sleeve')).toBeInTheDocument()
    expect(screen.getByText('equity')).toBeInTheDocument()
  })

  it('is explicit that it does not price the switch', () => {
    render(<PlanVsHoldings payload={PLAN_PAYLOAD} />)
    expect(screen.getByText(/does NOT price the switch/)).toBeInTheDocument()
  })

  it('renders an honest empty state with no plan', () => {
    render(<PlanVsHoldings payload={{ plan: null, disclosure: ['No recommendation exists yet.'] }} />)
    expect(screen.getByText('Nothing to compare yet')).toBeInTheDocument()
    expect(screen.getByText('No recommendation exists yet.')).toBeInTheDocument()
  })

  it('does not render a gap for a fund that is not held', () => {
    render(<PlanVsHoldings payload={PLAN_PAYLOAD} />)
    // the not-held row must not claim a drift of zero
    const row = screen.getByText('Nippon Small Cap').closest('tr')
    expect(row.textContent).toContain('—')
  })
})

const REBAL_WITH_ACK = {
  decision: {
    severity: 'MONITOR',
    reasons: ['Equity is +6.0pp from its 60% target.'],
    drifts: [{ key: 'equity', label: 'equity', target_pct: 60, actual_pct: 66, drift_pp: 6,
               rel_drift_pct: 10, triggered: true, direction: 'over' }],
    triggered: ['equity'], destination: { equity: 65 }, trades: [],
    cash_flow_first: false, monthly_sip: 0, months_to_fix: null,
    estimated_cost_inr: 0, estimated_cost_pct: 0, deterioration_holds: [],
    disclosure: [], version: 'rebalance-policy-1.0.0',
  },
  acknowledged_at: null,
  disclosure: [],
}

describe('RebalancingStudio acknowledgement', () => {
  it('offers to mark the assessment as reviewed', () => {
    const onAck = vi.fn()
    render(<RebalancingStudio payload={REBAL_WITH_ACK} onAcknowledge={onAck} />)
    fireEvent.click(screen.getByText('Mark as reviewed'))
    expect(onAck).toHaveBeenCalledTimes(1)
  })

  it('shows a reviewed badge once it has been acknowledged', () => {
    render(<RebalancingStudio
      payload={{ ...REBAL_WITH_ACK, acknowledged_at: '2026-10-14T09:00:00' }} />)
    expect(screen.getByText('Reviewed')).toBeInTheDocument()
    expect(screen.queryByText('Mark as reviewed')).not.toBeInTheDocument()
  })
})

const REPLACEMENTS = {
  n_under_review: 1,
  assessments: [{
    incumbent_scheme_id: 28723,
    incumbent_name: 'Shriram Flexi Cap Fund',
    incumbent_category: 'Equity Scheme - Flexi Cap Fund',
    status: 'INVESTIGATE',
    verdict: 'RECOMMEND_REPLACEMENT',
    n_candidates_considered: 32,
    n_eligible: 32,
    best: {
      scheme_id: 28640, scheme_name: 'HDFC Flexi Cap Fund', tier: 'Top',
      score: 93.53, score_gap: 60.99, overlap_pct: 42,
      improves: ['tier score: 21.70 → 94.23', '3Y Sharpe: 0.27 → 1.11'],
      deteriorates: ['max drawdown: -0.27 → -0.42'],
    },
    ranked: [
      { scheme_id: 28640, scheme_name: 'HDFC Flexi Cap Fund', tier: 'Top', score: 93.53,
        score_gap: 60.99, overlap_pct: 42 },
      { scheme_id: 28709, scheme_name: 'Parag Parikh Flexi Cap Fund', tier: 'Top', score: 92.52,
        score_gap: 59.98, overlap_pct: 18 },
      { scheme_id: 28598, scheme_name: 'Aditya Birla Sun Life Flexi Cap Fund', tier: 'Top',
        score: 81.82, score_gap: 49.29, overlap_pct: null },
    ],
    reasons: [
      'HDFC Flexi Cap Fund improves the composite by 61.0 points on the same category.',
      'It is not a free upgrade — these dimensions are worse: max drawdown: -0.27 → -0.42.',
    ],
  }],
  disclosure: ['Replacing a fund costs exit load, STT and capital-gains tax.'],
}

describe('ReplacementsPanel', () => {
  it('names the incumbent, the best alternative and the size of the improvement', () => {
    render(<ReplacementsPanel payload={REPLACEMENTS} />)
    expect(screen.getByText('Shriram Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('HDFC Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText(/\+61\.0 points vs your fund/)).toBeInTheDocument()
    expect(screen.getByText('An alternative is worth reviewing')).toBeInTheDocument()
  })

  it('shows both what improves and what gets worse', () => {
    render(<ReplacementsPanel payload={REPLACEMENTS} />)
    expect(screen.getByText('What improves')).toBeInTheDocument()
    expect(screen.getByText('What gets worse')).toBeInTheDocument()
    // it appears both in the dimension list and in the plain-language reason
    expect(screen.getAllByText(/max drawdown: -0.27 → -0.42/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/3Y Sharpe: 0.27 → 1.11/).length).toBeGreaterThan(0)
  })

  it('reports the candidate count so the comparison is auditable', () => {
    render(<ReplacementsPanel payload={REPLACEMENTS} />)
    expect(screen.getByText(/32 same-category candidates compared/)).toBeInTheDocument()
  })

  it('says nothing is under review when there is nothing to replace', () => {
    render(<ReplacementsPanel payload={{ assessments: [], disclosure: ['Nothing is under review.'] }} />)
    expect(screen.getByText('Nothing is under review')).toBeInTheDocument()
  })
})
