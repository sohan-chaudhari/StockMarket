import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ActionCenter from './ActionCenter'
import RebalancingStudio from './RebalancingStudio'
import ScenarioPanel from './ScenarioPanel'
import ContributionPanel from './ContributionPanel'

const DIAGNOSIS = {
  as_of: '2026-10-14',
  summary: { n_holdings: 3, n_actionable: 1, n_on_watch: 1, n_data_insufficient: 1 },
  diagnosis: [
    { scheme_id: 1, scheme_name: 'Weak Fund', status: 'CONSIDER_REPLACING', weight_pct: 20,
      evidence: ['2 of 4 replacement conditions met: 5-year bottom-quartile, manager or process change'],
      what_would_change: '', is_actionable: true },
    { scheme_id: 2, scheme_name: 'Watch Fund', status: 'MONITOR', weight_pct: 15,
      evidence: ['3-year bottom-quartile'], what_would_change: '', is_actionable: false },
    { scheme_id: 3, scheme_name: 'Clean Fund', status: 'KEEP', weight_pct: 30,
      evidence: ['no warning and no replacement condition is met'], what_would_change: '',
      is_actionable: false },
    { scheme_id: 4, scheme_name: 'Thin Fund', status: 'DATA_INSUFFICIENT', weight_pct: 5,
      evidence: ['only 12 months of history (needs 36)'], what_would_change: '',
      is_actionable: false },
  ],
}

const REBALANCING = {
  as_of: '2026-10-14',
  targets: { equity: 70, debt: 30 },
  decision: {
    severity: 'REVIEW RECOMMENDED',
    reasons: ['Equity is +12.0pp from its 70% target (band: 5pp or 25% relative).'],
    drifts: [
      { key: 'equity', label: 'equity', target_pct: 70, actual_pct: 82, drift_pp: 12,
        rel_drift_pct: 17.1, triggered: true, direction: 'over' },
      { key: 'debt', label: 'debt', target_pct: 30, actual_pct: 18, drift_pp: -12,
        rel_drift_pct: 40, triggered: true, direction: 'under' },
    ],
    triggered: ['equity', 'debt'],
    destination: { equity: 75, debt: 35 },
    trades: [
      { action: 'REDUCE', key: 'equity', label: 'equity', from_pct: 82, to_pct: 75,
        delta_pp: -7, amount_inr: 70000, friction_pct: 1, estimated_cost_inr: 700 },
      { action: 'INCREASE', key: 'debt', label: 'debt', from_pct: 18, to_pct: 35,
        delta_pp: 17, amount_inr: 170000, friction_pct: 0, estimated_cost_inr: 0 },
    ],
    cash_flow_first: false,
    monthly_sip: 10000,
    months_to_fix: 24,
    estimated_cost_inr: 700,
    estimated_cost_pct: 0.07,
    deterioration_holds: [],
    disclosure: ['Estimated switching friction on the proposed sales: ₹700 (0.07% of the portfolio).'],
    version: 'rebalance-policy-1.0.0',
  },
  disclosure: ['Estimated switching friction on the proposed sales: ₹700 (0.07% of the portfolio).'],
}

const CASH_FLOW_FIRST = {
  ...REBALANCING,
  decision: {
    ...REBALANCING.decision,
    severity: 'MONITOR',
    cash_flow_first: true,
    months_to_fix: 10,
    trades: [
      { action: 'DIRECT_CONTRIBUTION', key: 'debt', label: 'debt', amount_inr: 100000,
        note: 'Route new SIP contributions here.' },
    ],
  },
}

const SCENARIO = {
  as_of: '2026-10-14',
  scenario: {
    verdict: 'PROPOSE_CHANGE', accepted: true, method: 'min_variance_ledoit_wolf',
    current: { n_funds: 3, volatility_pct: 14.2, effective_n: 2.4, max_weight_pct: 60,
               diversification_ratio: 1.05 },
    proposed: { n_funds: 3, volatility_pct: 11.8, effective_n: 2.9, max_weight_pct: 40,
                diversification_ratio: 1.18 },
    delta: { volatility_pp: -2.4, effective_n_change: 0.5, max_weight_pp: -20 },
    comparators: {
      min_variance: { volatility_pct: 11.8, effective_n: 2.9, max_weight_pct: 40 },
      hrp: { volatility_pct: 12.4, effective_n: 2.7, max_weight_pct: 45 },
      equal_weight: { volatility_pct: 13.9, effective_n: 3.0, max_weight_pct: 34 },
    },
    weights: {}, constraints: {}, violations: [],
    disclosure: ['Proposed allocation is long-only minimum-variance on a Ledoit–Wolf shrunk covariance.'],
    version: 'scenario-optimiser-1.0.0',
  },
  disclosure: ['Proposed allocation is long-only minimum-variance on a Ledoit–Wolf shrunk covariance.'],
}

describe('ActionCenter', () => {
  it('separates needs-attention, on-watch, on-track and cannot-be-judged', () => {
    render(<ActionCenter diagnosis={DIAGNOSIS} rebalancing={REBALANCING} health={null} />)
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    expect(screen.getByText('Can wait — on watch')).toBeInTheDocument()
    expect(screen.getByText('On track')).toBeInTheDocument()
    expect(screen.getByText('Cannot be judged')).toBeInTheDocument()
    expect(screen.getByText('Weak Fund')).toBeInTheDocument()
    expect(screen.getByText('Thin Fund')).toBeInTheDocument()
  })

  it('surfaces the rebalancing severity as the verdict', () => {
    render(<ActionCenter diagnosis={DIAGNOSIS} rebalancing={REBALANCING} health={null} />)
    expect(screen.getByText('REVIEW RECOMMENDED')).toBeInTheDocument()
  })

  it('makes an explicit no-action outcome visible', () => {
    const noAction = { ...REBALANCING, decision: { ...REBALANCING.decision, severity: 'NO ACTION', reasons: [] } }
    const clean = { ...DIAGNOSIS, diagnosis: [DIAGNOSIS.diagnosis[2]] }
    render(<ActionCenter diagnosis={clean} rebalancing={noAction} health={null} />)
    expect(screen.getByText(/No action is needed/)).toBeInTheDocument()
  })

  it('highlights the cash-flow-first alternative', () => {
    render(<ActionCenter diagnosis={DIAGNOSIS} rebalancing={CASH_FLOW_FIRST} health={null} />)
    expect(screen.getByText(/directing new contributions/i)).toBeInTheDocument()
  })

  it('renders an honest empty state', () => {
    render(<ActionCenter diagnosis={{ diagnosis: [] }} rebalancing={null} health={null} />)
    expect(screen.getByText('Nothing to act on yet')).toBeInTheDocument()
  })
})

describe('RebalancingStudio', () => {
  it('shows target, actual and drift for each sleeve', () => {
    render(<RebalancingStudio payload={REBALANCING} />)
    expect(screen.getAllByText('equity').length).toBeGreaterThan(0)
    expect(screen.getByText('+12.0pp')).toBeInTheDocument()
    expect(screen.getAllByText('outside band').length).toBe(2)
  })

  it('shows the proposed moves and the friction', () => {
    render(<RebalancingStudio payload={REBALANCING} />)
    expect(screen.getByText('REDUCE')).toBeInTheDocument()
    expect(screen.getByText(/Total estimated friction/)).toBeInTheDocument()
  })

  it('prefers contributions to selling when that is the recommendation', () => {
    render(<RebalancingStudio payload={CASH_FLOW_FIRST} />)
    expect(screen.getByText('Fix it with contributions, not sales')).toBeInTheDocument()
    expect(screen.queryByText('Proposed moves')).not.toBeInTheDocument()
  })

  it('states that targets are never invented when there is no decision', () => {
    render(<RebalancingStudio payload={{ decision: null, disclosure: ['No target allocation available.'] }} />)
    expect(screen.getByText('No rebalancing verdict yet')).toBeInTheDocument()
    expect(screen.getByText('No target allocation available.')).toBeInTheDocument()
  })
})

describe('ScenarioPanel', () => {
  it('compares current and proposed on the same data', () => {
    render(<ScenarioPanel payload={SCENARIO} />)
    expect(screen.getByText('A change is worth considering')).toBeInTheDocument()
    expect(screen.getByText('Your current book')).toBeInTheDocument()
    expect(screen.getByText('Minimum variance')).toBeInTheDocument()
    expect(screen.getByText('Hierarchical risk parity')).toBeInTheDocument()
  })

  it('names the method properly rather than echoing the engine key', () => {
    render(<ScenarioPanel payload={SCENARIO} />)
    expect(screen.getByText(/Ledoit–Wolf covariance/)).toBeInTheDocument()
    expect(screen.queryByText(/ledoit wolf/)).not.toBeInTheDocument()
  })

  it('shows the volatility improvement as a delta', () => {
    render(<ScenarioPanel payload={SCENARIO} />)
    expect(screen.getByText('-2.40pp')).toBeInTheDocument()
  })

  it('renders a justified no-change verdict', () => {
    const noChange = {
      scenario: { ...SCENARIO.scenario, verdict: 'NO_CHANGE_JUSTIFIED', accepted: false },
      disclosure: ['Minimum variance improves volatility by only 0.04pp on this window, below the 0.10pp threshold.'],
    }
    render(<ScenarioPanel payload={noChange} />)
    expect(screen.getByText('No change is justified')).toBeInTheDocument()
    expect(screen.getByText(/below the 0.10pp threshold/)).toBeInTheDocument()
  })

  it('renders a rejection rather than a recommendation', () => {
    const rejected = {
      scenario: { ...SCENARIO.scenario, verdict: 'REJECTED', violations: ['min-variance puts 80% in Equity, above the 50% category cap'] },
      disclosure: ['The proposed allocation violates a hard constraint.'],
    }
    render(<ScenarioPanel payload={rejected} />)
    expect(screen.getByText('Rejected — a constraint is violated')).toBeInTheDocument()
    expect(screen.getByText(/above the 50% category cap/)).toBeInTheDocument()
  })

  it('states that expected returns are never estimated', () => {
    render(<ScenarioPanel payload={{ scenario: null, disclosure: ['Not enough history.'] }} />)
    expect(screen.getByText('No proposal available')).toBeInTheDocument()
    expect(screen.getByText(/Expected returns are never estimated/)).toBeInTheDocument()
  })
})

describe('ContributionPanel', () => {
  const PAYLOAD = {
    window_months: 36,
    total_contribution_pct: 12.5,
    portfolio_return_pct: 11.8,
    residual_pct: -0.7,
    holdings: [
      { scheme_id: 1, scheme_name: 'Big Driver', weight_pct: 60, fund_return_pct: 18,
        contribution_pp: 10.8 },
      { scheme_id: 2, scheme_name: 'Dragged', weight_pct: 40, fund_return_pct: 4.25,
        contribution_pp: 1.7 },
    ],
    disclosure: ['Contributions use your CURRENT weights … The residual is what weight drift and cash-flow timing explain — it is shown, not absorbed.'],
  }

  it('ranks holdings by contribution and shows the weight and fund return', () => {
    render(<ContributionPanel payload={PAYLOAD} />)
    expect(screen.getByText('Big Driver')).toBeInTheDocument()
    expect(screen.getByText('+10.80pp')).toBeInTheDocument()
    expect(screen.getByText('60.0% · +18.0%')).toBeInTheDocument()
  })

  it('reports the residual rather than absorbing it', () => {
    render(<ContributionPanel payload={PAYLOAD} />)
    expect(screen.getByText(/Residual \(weight drift/)).toBeInTheDocument()
    expect(screen.getByText('-0.70pp')).toBeInTheDocument()
  })

  it('renders an honest empty state', () => {
    render(<ContributionPanel payload={{ holdings: [], disclosure: ['No NAV history.'] }} />)
    expect(screen.getByText('No attribution available')).toBeInTheDocument()
    expect(screen.getByText('No NAV history.')).toBeInTheDocument()
  })
})
