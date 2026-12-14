import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/**
 * Fund Detail — the shell-preserving render gate (UI Elevation — UI-08).
 *
 * This page is the most complex in the app and it had **no render test at all**, which is exactly why
 * UI-08 could not be fixed safely before: the change is behavioural (when the page paints) and nothing
 * would have caught a mistake.
 *
 * The defect: seven sections each mounted their own first-load skeleton, appearing at seven different
 * moments — "several cards display separate loading indicators during the same page load". The fix
 * coordinates the first paint on the three **cohort** keys, so those spread-out sections are populated
 * by the time they mount. The remaining four are genuinely independent endpoints and still load on
 * their own, which is the audit's recommendation.
 *
 * The children are stubs: this is about the GATE, not their internals.
 */

vi.mock('../components/Layout', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../components/ui/PageSkeleton', () => ({
  default: ({ label }) => <div data-testid="page-skeleton">{label}</div>,
}))
vi.mock('../components/Breadcrumbs', () => ({ default: () => <nav>crumbs</nav> }))
vi.mock('../components/FundRail', () => ({ default: () => <div>rail</div> }))
vi.mock('../components/FundCard', () => ({ default: () => <div>fund-card</div> }))
vi.mock('../components/fund/PerformanceReference', () => ({ default: () => <div>perf-ref</div> }))
vi.mock('../components/fund/RiskSummary', () => ({ default: () => <div>risk</div> }))
vi.mock('../components/analytics/QualitySummary', () => ({ default: () => <div>quality-summary</div> }))
vi.mock('../components/analytics/TierDistributionPanel', () => ({ default: () => <div>tier-dist</div> }))
vi.mock('../components/analytics/SimilarFunds', () => ({ default: () => <div>similar</div> }))
vi.mock('../components/analytics/ReturnsBlock', () => ({ default: () => <div>returns</div> }))
vi.mock('../components/analytics/GrowthOf10000', () => ({ default: () => <div>growth</div> }))
vi.mock('../components/analytics/RankTrendChart', () => ({ default: () => <div>rank-trend</div> }))
vi.mock('../components/analytics/KeyMetricsPanel', () => ({ default: () => <div>key-metrics</div> }))
vi.mock('../components/analytics/SectorAllocationChart', () => ({ default: () => <div>sectors</div> }))
vi.mock('../components/analytics/TaxDrawer', () => ({ default: () => <div>tax</div> }))

vi.mock('../api/funds', () => ({ getFundDetail: vi.fn() }))
vi.mock('../lib/savedViews', () => ({
  listWatchlist: () => [],
  addToWatchlist: vi.fn(),
  removeFromWatchlist: vi.fn(),
}))
vi.mock('../lib/fundQueries', () => ({
  useQualityTier: vi.fn(),
  useQualityTierHistory: vi.fn(),
  usePeerAnalysis: vi.fn(),
}))

import { getFundDetail } from '../api/funds'
import { usePeerAnalysis, useQualityTier, useQualityTierHistory } from '../lib/fundQueries'
import FundDetail from './FundDetail'

const FUND = {
  scheme_code: '119539',
  scheme_name: 'HDFC Flexi Cap Fund',
  amc_name: 'HDFC AMC',
  nav_start_date: '2015-01-01',
  benchmark_code: 'NIFTY 500',
  sebi_category: 'Flexi Cap Fund',
  plan_type: 'Direct',
  metrics: { volatility_3y: 0.14 },
}

const SETTLED = { isLoading: false, isSuccess: true, data: {}, error: null }

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/funds/119539']}>
        <Routes>
          <Route path="/funds/:schemeCode" element={<FundDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Fund Detail — one coordinated placeholder, not a burst of seven (UI-08)', () => {
  beforeEach(() => {
    getFundDetail.mockReset()
    useQualityTier.mockReturnValue(SETTLED)
    useQualityTierHistory.mockReturnValue(SETTLED)
    usePeerAnalysis.mockReturnValue(SETTLED)
  })

  it('shows a single placeholder while the fund itself is loading — and no section skeletons', () => {
    getFundDetail.mockReturnValue(new Promise(() => {})) // never resolves
    renderPage()

    expect(screen.getByTestId('page-skeleton')).toBeInTheDocument()
    expect(screen.queryByText('quality-summary')).toBeNull()
    expect(screen.queryByText('key-metrics')).toBeNull()
  })

  it('holds the first paint until the COHORT keys settle, instead of letting each section burst', async () => {
    getFundDetail.mockResolvedValue({ data: FUND })
    useQualityTier.mockReturnValue({ ...SETTLED, isLoading: true })

    renderPage()

    await waitFor(() => expect(getFundDetail).toHaveBeenCalled())
    // The fund is loaded, but the cohort is not — so the page still shows ONE placeholder rather than
    // seven sections announcing their own loads.
    expect(screen.getByTestId('page-skeleton')).toBeInTheDocument()
    expect(screen.queryByText('quality-summary')).toBeNull()
  })

  it('renders the sections once the cohort has settled', async () => {
    getFundDetail.mockResolvedValue({ data: FUND })
    renderPage()

    await waitFor(() => expect(screen.getByText('quality-summary')).toBeInTheDocument())
    expect(screen.queryByTestId('page-skeleton')).toBeNull()
    // The sections that consume the cohort keys, and the independent ones, are all present.
    for (const t of ['key-metrics', 'rank-trend', 'returns', 'growth', 'similar', 'tier-dist', 'rail']) {
      expect(screen.getByText(t), t).toBeInTheDocument()
    }
  })

  it('does NOT block the page when a cohort query has failed (only isLoading holds the gate)', async () => {
    // A cohort 422/503 is a legitimate state, not a stuck page. Gating on `isPending` instead of
    // `isLoading` would leave the user on a skeleton forever.
    getFundDetail.mockResolvedValue({ data: FUND })
    usePeerAnalysis.mockReturnValue({ isLoading: false, isSuccess: false, data: undefined, error: new Error('422') })

    renderPage()

    await waitFor(() => expect(screen.getByText('quality-summary')).toBeInTheDocument())
    expect(screen.queryByTestId('page-skeleton')).toBeNull()
  })
})
