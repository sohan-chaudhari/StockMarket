import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../components/Layout', () => ({
  default: ({ children }) => <div>{children}</div>,
}))
vi.mock('../api/recommendations', () => ({
  getLatestRecommendation: vi.fn(),
  getRecommendationSession: vi.fn(),
  generateRecommendations: vi.fn(),
  getBestFunds: vi.fn(),
  getGrowthComparison: vi.fn(),
  generateExplanations: vi.fn(),
  queryRecommendations: vi.fn(),
  getRecommendationUniverseMeta: vi.fn(),
  getRecommendationBuckets: vi.fn(),
  applyScreen: vi.fn(),
}))

import * as api from '../api/recommendations'
import Recommendations from './Recommendations'

const SESSION = {
  session_id: 7,
  kind: 'plan',
  status: 'COMPLETED',
  created_at: '2026-10-20T10:00:00Z',
  scoring_engine_version: 'tier-3.0.0',
  personalized: true,
  inputs_hash: 'abc123def456',
  investor_dna_snapshot: {
    primary_goal: 'RETIREMENT',
    investment_horizon_years: 20,
    risk_score: 80,
    equity_comfort: 80,
  },
  quality: { tier_as_of: '2026-06-30', is_stale: false, tier_engine_version: 'tier-3.0.0' },
  model_versions: { tier: 'tier-3.0.0', policy: 'alloc-policy-1.2.3' },
  allocation: {
    policy_version: 'alloc-policy-1.2.3',
    policy: { sleeves: [], notes: [] },
    weights: { 1: 1 },
    strategies: [{
      label: 'Balance', equity_pct: 100, score: 1,
      sleeves: { equity: 1 }, funds: [],
    }],
    strategy_meta: { version: '1.0.0', n_funds: 1, n_combinations_scored: 1, disclosure: 'Simulated.' },
  },
  funds: [{
    scheme_id: 1, scheme_code: '118955', scheme_name: 'HDFC Flexi Cap Fund',
    sleeve: 'equity', sub_sleeve: 'flexi', tier: 'Top', tier_display: 'Top',
    tier_score: 94.2, suggested_allocation_percent: 100,
    cagr_3y: 15.0, sharpe_3y: 0.99, ter_percent: 0.77,
  }],
}

describe('Recommendations page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getLatestRecommendation.mockResolvedValue({ data: SESSION })
    api.getBestFunds.mockResolvedValue({ data: { best_funds: [] } })
    api.getGrowthComparison.mockResolvedValue({ data: null })
    api.generateExplanations.mockResolvedValue({ data: { explanations: {} } })
  })

  it('switches to an explicitly exploratory screen, not the saved plan', async () => {
    api.getRecommendationUniverseMeta.mockResolvedValue({
      data: { tier_as_of: '2026-06-30', n_universe: 10, amcs: [], sub_sleeves: [] },
    })
    api.getRecommendationBuckets.mockResolvedValue({ data: { buckets: [] } })
    api.queryRecommendations.mockResolvedValue({
      data: {
        kind: 'screen', screen_id: 'screen_x', personalized: false,
        tier_as_of: '2026-06-30', n_matched: 0, n_funds: 0, funds: [],
        weights: {}, cap_mix: null, overlap_flags: [],
        overlap: { measured: false, basis: 'returns-only', n_pairs: 0, n_flagged: 0 },
        warnings: [], risk_profile: 80, elapsed_ms: 1, disclosure: 'screen',
      },
    })
    render(<MemoryRouter><Recommendations /></MemoryRouter>)
    await waitFor(() => expect(screen.getAllByText('My plan').length).toBeGreaterThan(0))
    screen.getByRole('button', { name: 'Explore' }).click()
    await waitFor(() => expect(screen.getByText(/Unsaved sandbox/i)).toBeInTheDocument())
    expect(screen.getByText('Build a screen')).toBeInTheDocument()
  })

  it('shows the saved plan, its identity and the authoritative fund table', async () => {
    render(<MemoryRouter><Recommendations /></MemoryRouter>)
    await waitFor(() => expect(screen.getAllByText('My plan').length).toBeGreaterThan(0))
    expect(screen.getByText('Personalised plan')).toBeInTheDocument()
    expect(screen.getByText('as of 2026-06-30')).toBeInTheDocument()
    expect(screen.getByText('HDFC Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('Recommended funds')).toBeInTheDocument()
    expect(screen.getByLabelText('Performance and risk evidence')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Regenerate plan' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Explore' })).toBeInTheDocument()
    expect(screen.getAllByText(/Diversification/i).length).toBeGreaterThan(0)
    expect(screen.queryByText(/Methodology & disclosures/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Diversification at a glance/i)).not.toBeInTheDocument()
  })
})
