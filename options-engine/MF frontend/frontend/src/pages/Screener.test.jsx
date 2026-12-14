import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('../api/funds', () => ({
  listFunds: vi.fn(async () => ({
    data: {
      funds: [
        {
          scheme_code: '1',
          scheme_name: 'Test Fund',
          sebi_category: 'Equity',
          category_key: 'equity_flexi_cap',
          category_label: 'Equity - Flexi Cap',
          plan_type: 'Direct',
          tier: 'Top',
          tier_display: 'Top',
          tier_score: 70,
          cagr_1y: 0.1,
          cagr_3y: 0.12,
          cagr_5y: 0.11,
          sharpe_3y: 1.1,
          sortino_3y: 1.2,
          volatility_3y: 0.14,
          max_drawdown: -0.1,
          alpha_3y: 0.02,
          information_ratio: 0.5,
          rolling_consistency: 0.8,
          ulcer_index: 0.05,
          top10_concentration: 23,
          ter_percent: 1.0,
          aum_crores: 100,
          nav_count: 900,
          amc_short_name: 'AMC',
        },
        {
          scheme_code: '2',
          scheme_name: 'Test Index Fund',
          sebi_category: 'Index Funds - Equity Funds',
          category_key: 'equity_index',
          category_label: 'Equity - Index',
          plan_type: 'Direct',
          tier: 'INSUFFICIENT_DATA',
          tier_display: 'INSUFFICIENT_DATA',
          tier_score: null,
          quality_peers: 'equity_index',
          cagr_1y: 0.1,
          cagr_3y: 0.12,
          cagr_5y: 0.11,
          sharpe_3y: 1.1,
          sortino_3y: 1.2,
          volatility_3y: 0.14,
          max_drawdown: -0.1,
          alpha_3y: 0.02,
          information_ratio: 0.5,
          rolling_consistency: 0.8,
          ulcer_index: 0.05,
          top10_concentration: 23,
          ter_percent: 0.2,
          aum_crores: 500,
          nav_count: 900,
          amc_short_name: 'AMC',
        },
      ],
      total: 2,
      pages: 1,
      data_quality: { completeness: 0.9, as_of_date: '2026-06-30' },
    },
  })),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'a@b.com' }, logout: () => {} }),
}))

import Screener from './Screener'
import { listFunds } from '../api/funds'

/** A fresh QueryClient per test, wrapped in the router the page expects. */
function makeWrapper(client) {
  return function Wrapper({ children }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/screener']}>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
}

describe('Screener page', () => {
  it('renders the universe with a Tier Score column without crashing', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<Screener />, { wrapper: makeWrapper(client) })
    await waitFor(() => expect(screen.getByText('Fund Screener')).toBeInTheDocument())
    expect((await screen.findAllByText('Test Fund')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Tier Score').length).toBeGreaterThan(0)
    // A domestic equity index is outside the active-fund model: display-only dash,
    // not the INSUFFICIENT_DATA error label.
    expect(screen.getAllByTitle(
      'Not tiered - passive index/ETF; outside the active-fund quality ranking'
    ).length).toBeGreaterThan(0)
    expect(screen.queryByText('INSUFFICIENT_DATA')).not.toBeInTheDocument()
    // sections start collapsed; expanding Scheme Info reveals the canonical category label
    expect(screen.queryByText('Equity - Flexi Cap')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Scheme Info'))
    expect((await screen.findAllByText('Equity - Flexi Cap')).length).toBeGreaterThan(0)
  })
})

describe('Screener universe caching', () => {
  it('does NOT refetch the universe when the page is remounted', async () => {
    /* The bug this guards against, and why it mattered: the universe used to live in component
     * state filled by a `useEffect`, so EVERY navigation to /screener re-fetched the whole universe
     * - 3 sequential HTTP requests, ~8,800 funds, ~6.5 s of wall time - and threw it away on
     * unmount. TanStack Query was already configured but this path bypassed it entirely.
     *
     * Remounting with the SAME QueryClient must therefore make no further requests. */
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = makeWrapper(client)

    listFunds.mockClear()
    const first = render(<Screener />, { wrapper })
    await waitFor(() => expect(screen.getAllByText('Test Fund').length).toBeGreaterThan(0))
    const callsAfterFirstMount = listFunds.mock.calls.length
    expect(callsAfterFirstMount).toBeGreaterThan(0)

    first.unmount()
    render(<Screener />, { wrapper })       // same client: the cache is warm
    await waitFor(() => expect(screen.getAllByText('Test Fund').length).toBeGreaterThan(0))

    expect(listFunds.mock.calls.length).toBe(callsAfterFirstMount)
  })
})
