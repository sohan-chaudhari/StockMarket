import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render as rtlRender, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

/**
 * A render smoke test for the compare page's **matrix**.
 *
 * This exists because a real defect shipped from this file: `MetricHelp` was used in the matrix
 * headers without being imported, so opening a comparison raised `ReferenceError: MetricHelp is not
 * defined` and the ErrorBoundary replaced the page. `react/jsx-no-undef` is now enabled in oxlint (and
 * proven to catch that exact line), but a lint rule about *identifiers* would not catch a runtime
 * shape problem in the same subtree — so the matrix is rendered for real here.
 *
 * The charts are stubbed (they are pure presentation and need far more payload than this test cares
 * about); the matrix, its columns and the metric-help links are the real components.
 */

vi.mock('../components/Layout', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../components/compare/CompareHero', () => ({ default: () => <div>hero</div> }))
vi.mock('../components/compare/CompareVerdict', () => ({ default: () => <div>verdict</div> }))
vi.mock('../components/compare/SectionNav', () => ({ default: () => <nav>sections</nav> }))
vi.mock('../components/compare/ReturnsBars', () => ({ default: () => <div>returns</div> }))
vi.mock('../components/compare/PercentileStrip', () => ({ default: () => <div>percentiles</div> }))
vi.mock('../components/compare/RiskReturnMap', () => ({ default: () => <div>scatter</div> }))
vi.mock('../components/compare/OverallRankingBars', () => ({ default: () => <div>ranking</div> }))
vi.mock('../components/compare/GroupScoreBars', () => ({ default: () => <div>groups</div> }))
vi.mock('../components/compare/GrowthCompareChart', () => ({ default: () => <div>growth</div> }))
vi.mock('../components/compare/UnderwaterChart', () => ({ default: () => <div>drawdown</div> }))
vi.mock('../components/compare/CalendarYearHeatmap', () => ({ default: () => <div>calendar</div> }))
vi.mock('../components/compare/OverlapMatrix', () => ({ default: () => <div>overlap</div> }))
vi.mock('../components/compare/CostImpactPanel', () => ({ default: () => <div>cost</div> }))
vi.mock('../components/viz', () => ({ ConsistencyHeatmap: () => <div>consistency</div> }))

vi.mock('../api/funds', () => ({
  compareFunds: vi.fn(),
  getCompareSeries: vi.fn(() => Promise.resolve({ data: { axis: [], series: {}, benchmark: null } })),
  getPeerAnalysis: vi.fn(() => Promise.reject(new Error('n/a'))),
  getRollingReturns: vi.fn(() => Promise.reject(new Error('n/a'))),
  getCategories: vi.fn(() => Promise.resolve({ data: { categories: [] } })),
  getPortfolioOverlap: vi.fn(() => Promise.reject(new Error('n/a'))),
  getCompareVerdict: vi.fn(() => Promise.resolve({ data: { verdict: 'v', takeaways: [], coverage: {} } })),
  listFunds: vi.fn(() => Promise.resolve({ data: { funds: [] } })),
}))

import { compareFunds } from '../api/funds'
import CompareFunds from './CompareFunds'

const fund = (code, name) => ({
  scheme_code: code,
  scheme_name: name,
  category: 'Flexi Cap Fund',
  amc_name: 'HDFC',
  amc_short_name: 'HDFC',
  tier: 'Top',
  tier_display: 'Top',
  tier_score: 80,
  metrics: { cagr_3y: 0.15, sharpe_3y: 1.2 },
})

const PAYLOAD = {
  funds: [fund('1001', 'Fund One'), fund('1002', 'Fund Two')],
  metrics: [
    {
      metric_name: 'cagr_3y', display_name: '3Y CAGR', unit: '%', higher_is_better: true,
      values: { 1001: 0.15, 1002: 0.12 }, rank_scores: { 1001: 100, 1002: 0 }, ranks: { 1001: 1, 1002: 2 }, winner: '1001',
    },
    {
      metric_name: 'sharpe_3y', display_name: '3Y Sharpe Ratio', unit: '', higher_is_better: true,
      values: { 1001: 1.2, 1002: 1.1 }, rank_scores: { 1001: 100, 1002: 0 }, ranks: { 1001: 1, 1002: 2 }, winner: '1001',
    },
  ],
  overall_scores: { 1001: 72, 1002: 55 },
  overall_ranks: { 1001: 1, 1002: 2 },
  overall_winner: '1001',
  reference: {
    as_of: '2026-06-30', n_peers: 38, category_key: 'equity_flexi_cap', category_label: 'Flexi Cap',
    category_average: {}, benchmark: {}, groups: [], mixed_categories: false, peer_cloud: [],
  },
  version: '1.0.0',
}

const render = (ui) => rtlRender(ui, {
  wrapper: ({ children }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/compare?codes=1001,1002']}>{children}</MemoryRouter>
    </QueryClientProvider>
  ),
})

describe('CompareFunds — the matrix renders', () => {
  beforeEach(() => {
    compareFunds.mockReset()
    compareFunds.mockResolvedValue({ data: PAYLOAD })
  })

  it('renders the comparison matrix with its metric columns and their help links', async () => {
    render(<CompareFunds />)

    // The bug was here: the metric headers render MetricHelp, which was not imported.
    await waitFor(() => expect(screen.getByText('3Y CAGR')).toBeInTheDocument())
    expect(screen.getByText('3Y Sharpe Ratio')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /power-select fund comparison/i })).toBeInTheDocument()

    // Every metric column offers the one-hop route to its definition (UX-034/045).
    const helpLinks = screen.getAllByRole('link', { name: /how .* is calculated/i })
    expect(helpLinks.length).toBeGreaterThanOrEqual(2)
    expect(helpLinks[0]).toHaveAttribute('href', expect.stringContaining('/methodology#'))

    // The funds themselves are on the rows (they also appear in the selection chips, so this is a
    // presence check rather than a uniqueness check), and the as-of date is shown (UX-013).
    expect(screen.getAllByText('Fund One').length).toBeGreaterThan(0)
    expect(screen.getByText(/data as of/i)).toBeInTheDocument()
  })

  it('gives the chip remove control a real 24x24 target (SC 2.5.8)', async () => {
    // UI-25: this was `p-0 text-base` — an ~16px glyph leaning on the Inline exception. The *size*
    // requirement is now met outright, which is strictly better than being excepted.
    render(<CompareFunds />)
    await waitFor(() => expect(screen.getAllByText('Fund One').length).toBeGreaterThan(0))

    const remove = screen.getAllByRole('button', { name: /^remove /i })[0]
    expect(remove.className).toMatch(/\bh-6\b/)
    expect(remove.className).toMatch(/\bw-6\b/)
    expect(remove.className).toMatch(/\binline-flex\b/)
    expect(remove.className).not.toMatch(/\btext-base\b/)
  })

  it('does not crash when the comparison has no metrics', async () => {
    compareFunds.mockResolvedValue({ data: { ...PAYLOAD, metrics: [] } })
    render(<CompareFunds />)
    await waitFor(() => expect(screen.getAllByText('Fund One').length).toBeGreaterThan(0))
  })
})
