import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

vi.mock('../../api/recommendations', () => ({ exploreRecommendations: vi.fn() }))
import { exploreRecommendations } from '../../api/recommendations'
import ExplorePanel from './ExplorePanel'

const PAYLOAD = {
  sleeve: 'debt',
  category_key: null,
  tier_as_of: '2026-06-30',
  tier_engine_version: 'tier-3.0.0',
  n_candidates: 2,
  funds: [
    {
      scheme_id: 1, scheme_code: 'X1', fund_name: 'Alpha Gilt Fund', sebi_category: 'Debt Scheme - Gilt Fund',
      category_key: 'debt_gilt', sleeve: 'debt', tier: 'Top', tier_display: 'Top', tier_score: 88.2,
      investor_fit_score: 71, final_score: 82, cagr_3y: 0.071, sharpe_3y: 1.2, max_drawdown: -0.02,
      volatility_3y: 0.01, ter_percent: 0.42,
    },
    {
      scheme_id: 2, scheme_code: 'X2', fund_name: 'Beta Liquid Fund', sebi_category: 'Debt Scheme - Liquid Fund',
      category_key: 'debt_liquid', sleeve: 'debt', tier: 'Good', tier_display: 'Good', tier_score: 74.0,
      investor_fit_score: 65, final_score: 70, cagr_3y: 0.068, sharpe_3y: 0.9, max_drawdown: -0.001,
      volatility_3y: 0.004, ter_percent: 0.20,
    },
  ],
  disclosure: 'Same certified PIT tier screen and investor-fit engine as the plan, filtered to a sleeve or category.',
}

beforeEach(() => {
  exploreRecommendations.mockReset()
  exploreRecommendations.mockResolvedValue({ data: PAYLOAD })
})

describe('ExplorePanel', () => {
  it('requests a sleeve and renders tier + fit per fund', async () => {
    render(<ExplorePanel initialSleeve="debt" />)
    await waitFor(() => expect(exploreRecommendations).toHaveBeenCalled())
    expect(exploreRecommendations.mock.calls.at(-1)[0].sleeve).toBe('debt')
    expect(await screen.findByText('Alpha Gilt Fund')).toBeInTheDocument()
    expect(screen.getByText('Beta Liquid Fund')).toBeInTheDocument()
    expect(screen.getByText('71')).toBeInTheDocument()          // investor fit
    expect(screen.getByText(/Top 88/)).toBeInTheDocument()       // tier badge
    expect(screen.getByText(/7.1%/)).toBeInTheDocument()         // 3Y CAGR
    expect(screen.getByText(/Same certified PIT tier screen/)).toBeInTheDocument()
  })

  it('shows an honest empty state when a sleeve has no certified funds', async () => {
    exploreRecommendations.mockResolvedValue({ data: { ...PAYLOAD, funds: [], n_candidates: 0 } })
    render(<ExplorePanel initialSleeve="gold" />)
    expect(await screen.findByText(/No funds in this sleeve/)).toBeInTheDocument()
  })

  it('degrades honestly when explore is unavailable', async () => {
    exploreRecommendations.mockRejectedValue({ response: { data: { error: 'Quality tiers are not certified yet' } } })
    render(<ExplorePanel />)
    expect(await screen.findByText(/Explore is unavailable/)).toBeInTheDocument()
    expect(screen.getByText(/not certified yet/)).toBeInTheDocument()
  })
})
