import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import RecommendationHero from './RecommendationHero'
import {
  SleeveAllocationBar, RiskContributionBars, CorrelationMini, GlidePathChart,
  HedgeDumbbell, PolicyScorecard,
} from './PortfolioVisuals'
import { GoalBullet, FundedStatus, CorpusFan, ActionPlan, AssumptionsBlock } from './GoalVisuals'

const FUNDS = [
  { scheme_id: 1, scheme_name: 'Alpha Flexi Cap', fund_name: 'Alpha Flexi Cap', sleeve: 'equity', suggested_allocation_percent: 45 },
  { scheme_id: 2, scheme_name: 'Beta Liquid', fund_name: 'Beta Liquid', sleeve: 'debt', suggested_allocation_percent: 35 },
  { scheme_id: 3, scheme_name: 'Gold ETF FoF', fund_name: 'Gold ETF FoF', sleeve: 'gold', suggested_allocation_percent: 20 },
]

const POLICY = {
  policy_version: '1.0.0',
  sleeves: [
    { sleeve: 'equity', label: 'Indian equity', target: 0.6, realised: 0.62, delta: 0.02 },
    { sleeve: 'debt', label: 'Debt', target: 0.3, realised: 0.28, delta: -0.02 },
    { sleeve: 'gold', label: 'Gold', target: 0.1, realised: 0.1, delta: 0 },
  ],
  notes: ['Fewer than three sleeves were available in the candidate universe.'],
}

const ALLOCATION = {
  method: 'sleeve_target',
  expected_return: 11.2,
  expected_volatility: 9.4,
  sharpe_ratio: 0.51,
  cvar_95: -3.2,
  weights: { 1: 0.45, 2: 0.35, 3: 0.2 },
  risk_contributions: { 1: 62.0, 2: 18.0, 3: 20.0 },
  policy: POLICY,
  personalisation: { band: 'moderate', tolerance: 6, capacity: 8, band_source: 'tolerance', planning_return: 0.105, required_cagr_used: 0.09 },
  goal: {
    prob_of_success: 0.82, target_prob: 0.8, monthly_sip: 20000, horizon_years: 10,
    current_value: 500000, target_amount: 10000000,
    terminal_percentiles: { '10': 3000000, '50': 7000000, '90': 14000000 },
  },
  correlation: { labels: ['1', '2'], matrix: [[1, 0.2], [0.2, 1]] },
  hedge: {
    with_sleeves: { volatility: 9.4, cvar_95: -3.2 },
    without_sleeves: { volatility: 14.1, cvar_95: -5.6 },
    vol_reduction_pct: 4.7,
    note: 'Same history, defensive sleeves removed — a what-if, not a forecast.',
  },
  glide_path: [
    { years_left: 10, equity: 0.6, debt: 0.3, gold: 0.1 },
    { years_left: 0, equity: 0.25, debt: 0.55, gold: 0.2 },
  ],
  costs: { net_return: 0.098, ter_drag: 0.009, tax_note: 'Equity LTCG 12.5% above ₹1.25 lakh.' },
}

describe('RecommendationHero', () => {
  it('states the band, sleeves and probability, and shows sleeve cards', () => {
    render(<RecommendationHero allocation={ALLOCATION} funds={FUNDS} />)
    expect(screen.getByText(/Moderate plan · 3 sleeves/)).toBeInTheDocument()
    expect(screen.getByText(/82% probability of reaching the target/)).toBeInTheDocument()
    expect(screen.getByText('Indian equity')).toBeInTheDocument()
    expect(screen.getByText('Gold')).toBeInTheDocument()
    expect(screen.getByText('tolerance 6/10 · capacity 8/10')).toBeInTheDocument()
  })

  it('leads with the shortfall and the levers instead of hiding it', () => {
    const alloc = {
      ...ALLOCATION,
      personalisation: { ...ALLOCATION.personalisation, shortfall: { required_cagr: 0.20, planning_return: 0.105, gap: 0.095, levers: ['a', 'b', 'c'] } },
    }
    render(<RecommendationHero allocation={alloc} funds={FUNDS} />)
    expect(screen.getByText(/needs about 20.0% a year/)).toBeInTheDocument()
    expect(screen.getByText(/rather than taking more risk/)).toBeInTheDocument()
  })
})

describe('SleeveAllocationBar', () => {
  it('renders the stacked bar with an accessible summary and a treemap toggle', () => {
    render(<SleeveAllocationBar policy={POLICY} funds={FUNDS} />)
    expect(screen.getByRole('img', { name: /Indian equity 62%/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Treemap' }))
    expect(screen.getByRole('img', { name: /treemap/i })).toBeInTheDocument()
  })
})

describe('RiskContributionBars', () => {
  it('shows capital share next to risk share', () => {
    render(<RiskContributionBars weights={ALLOCATION.weights} riskContributions={ALLOCATION.risk_contributions} funds={FUNDS} />)
    expect(screen.getByText(/45.0% capital · 62.0% risk/)).toBeInTheDocument()
    expect(screen.getByText(/a fund whose risk share exceeds its capital share/i)).toBeInTheDocument()
  })

  it('labels a negative (diversifying) contribution instead of drawing an empty bar', () => {
    render(<RiskContributionBars weights={{ 1: 0.5, 2: 0.5 }} riskContributions={{ 1: 55, 2: -5 }} funds={FUNDS} />)
    expect(screen.getByText(/diversifying/)).toBeInTheDocument()
    expect(screen.getByText(/-5.0% risk/)).toBeInTheDocument()
  })

  it('shows an explicit empty state when risk contributions are absent', () => {
    render(<RiskContributionBars weights={{ 1: 1 }} riskContributions={{}} funds={FUNDS} />)
    expect(screen.getByText(/Risk contribution unavailable/)).toBeInTheDocument()
  })
})

describe('CorrelationMini', () => {
  it('renders the matrix with a diversifying note', () => {
    render(<CorrelationMini correlation={ALLOCATION.correlation} funds={FUNDS} />)
    expect(screen.getAllByText('0.20').length).toBeGreaterThan(0)
    expect(screen.getByText(/Green = diversifying/)).toBeInTheDocument()
  })

  it('renders nothing without a matrix', () => {
    render(<CorrelationMini correlation={null} funds={FUNDS} />)
    expect(screen.getByText(/Correlation unavailable/)).toBeInTheDocument()
  })
})

describe('HedgeDumbbell', () => {
  it('compares with vs without the defensive sleeves', () => {
    render(<HedgeDumbbell hedge={ALLOCATION.hedge} />)
    expect(screen.getByText(/with sleeves 9.4%/)).toBeInTheDocument()
    expect(screen.getByText(/without 14.1%/)).toBeInTheDocument()
    expect(screen.getByText(/not a forecast/)).toBeInTheDocument()
  })
})

describe('PolicyScorecard', () => {
  it('shows target, realised and delta per sleeve, plus the notes', () => {
    render(<PolicyScorecard policy={POLICY} />)
    expect(screen.getByText('62%')).toBeInTheDocument()
    expect(screen.getByText('+2pp')).toBeInTheDocument()
    expect(screen.getByText('-2pp')).toBeInTheDocument()
    expect(screen.getByText(/Fewer than three sleeves/)).toBeInTheDocument()
  })
})

describe('GlidePathChart', () => {
  it('renders with an accessible label', () => {
    render(<GlidePathChart glidePath={ALLOCATION.glide_path} />)
    expect(screen.getByRole('img', { name: /Glide path/ })).toBeInTheDocument()
  })

  it('renders nothing with fewer than two points', () => {
    render(<GlidePathChart glidePath={[{ years_left: 5, equity: 1 }]} />)
    expect(screen.getByText(/Glide path unavailable/)).toBeInTheDocument()
  })
})

describe('GoalBullet', () => {
  it('shows the target, the median and the downside framing', () => {
    render(<GoalBullet goal={ALLOCATION.goal} />)
    expect(screen.getByText(/target ₹1,00,00,000/)).toBeInTheDocument()
    expect(screen.getByText(/median ₹70,00,000/)).toBeInTheDocument()
    expect(screen.getByText(/10% of simulations ended below/)).toBeInTheDocument()
  })
})

describe('FundedStatus', () => {
  it('shows the funded share, the on/off-track chip and the shortfall in rupees', () => {
    render(<FundedStatus goal={{ terminal_percentiles: { '50': 7000000 }, target_amount: 10000000, funded_pct: 0.7, prob_of_success: 0.12 }} />)
    expect(screen.getByText('70%')).toBeInTheDocument()
    expect(screen.getByText(/off track|slightly short/)).toBeInTheDocument()
    expect(screen.getByText(/₹30,00,000 short of the target/)).toBeInTheDocument()
    expect(screen.getByText(/12% of simulated paths reached the target/)).toBeInTheDocument()
  })

  it('reports on-track when the median reaches the target', () => {
    render(<FundedStatus goal={{ terminal_percentiles: { '50': 11000000 }, target_amount: 10000000, funded_pct: 1.1, prob_of_success: 0.9 }} />)
    expect(screen.getByText('on track')).toBeInTheDocument()
  })

  it('renders nothing without a target or funded share', () => {
    const { container } = render(<FundedStatus goal={{}} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('CorpusFan', () => {
  const series = [
    { year: 1, p10: 100, p25: 110, p50: 120, p75: 130, p90: 140 },
    { year: 2, p10: 200, p25: 220, p50: 240, p75: 260, p90: 280 },
  ]

  it('renders with an accessible label and the band explanation', () => {
    render(<CorpusFan fanSeries={series} target={250} />)
    expect(screen.getByRole('img', { name: /percentile fan/ })).toBeInTheDocument()
    expect(screen.getByText(/Outer band = P10–P90/)).toBeInTheDocument()
  })

  it('renders nothing without a series', () => {
    const { container } = render(<CorpusFan fanSeries={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('ActionPlan', () => {
  it('gives dated, cost-aware actions including the rebalancing band', () => {
    render(<ActionPlan allocation={ALLOCATION} funds={FUNDS} goal={ALLOCATION.goal} />)
    expect(screen.getByText(/Begin a monthly SIP of ₹20,000/)).toBeInTheDocument()
    expect(screen.getByText(/drifts more than 5 percentage points/)).toBeInTheDocument()
    expect(screen.getByText(/Equity LTCG 12.5%/)).toBeInTheDocument()
  })
})

describe('AssumptionsBlock', () => {
  it('states the assumptions, the audit footer and the mandated disclaimer', () => {
    render(<AssumptionsBlock allocation={ALLOCATION} session={{ session_id: 7, scoring_engine_version: '1.23.0', quality: { tier_as_of: '2026-06-30', tier_engine_version: 'tier-3.0.0' } }} funds={FUNDS} />)
    expect(screen.getByText(/moderate \(tolerance 6\/10, capacity 8\/10\)/)).toBeInTheDocument()
    expect(screen.getByText(/assumption, not a forecast/)).toBeInTheDocument()
    expect(screen.getByText(/tier-3\.0\.0/)).toBeInTheDocument()
    expect(screen.getByText(/#7/)).toBeInTheDocument()
    expect(screen.getByText(/Mutual Fund investments are subject to market risks/)).toBeInTheDocument()
  })
})
