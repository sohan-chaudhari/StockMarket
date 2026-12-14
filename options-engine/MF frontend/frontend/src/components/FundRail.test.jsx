import { describe, it, expect, vi } from 'vitest'
import { render as rtlRender, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

/* FundRail now reads its NAV series through the TanStack Query cache, so renders need a provider.
 * Shadowing `render` fixes every call site at once. */
const render = (ui, options) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {children}
      </QueryClientProvider>
    ),
    ...options,
  })

vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(async (url) => {
      if (url.includes('nav-history')) {
        return { data: { nav_history: [{ date: '2026-09-18', nav: 268 }, { date: '2026-10-10', nav: 275 }] } }
      }
      if (url.includes('quality-tier')) {
        return { data: { pillars: { downside: 70, consistency: 60, risk_adjusted: 65, cost: 50, data_capacity: 80 } } }
      }
      return { data: {} }
    }),
  },
}))

import FundRail from './FundRail'

const fund = {
  scheme_name: 'Test Fund',
  amc_name: 'AMC',
  category_label: 'Equity - Flexi Cap',
  plan_type: 'Direct',
  tier: 'Top', tier_display: 'Top', tier_score: 70,
  nav_count: 900,
  aum: { quality_status: 'VERIFIED_OFFICIAL', value_crores: 100, as_of_date: '2026-06-30' },
  ter: { quality_status: 'VERIFIED_OFFICIAL', as_of_date: '2026-09-26' },
  ter_percent: 0.69,
  exit_load: '2%',
  minimum_sip_amount: 1000,
  benchmark_code: 'NIFTY 500',
}

describe('FundRail', () => {
  it('renders identity, NAV, at-a-glance and the pillar radar', async () => {
    render(
      <MemoryRouter>
        <FundRail fund={fund} schemeCode="1" inWatch={false} onToggleWatch={() => {}} />
      </MemoryRouter>,
    )
    expect(screen.getByText('Test Fund')).toBeInTheDocument()
    expect(screen.getByText('At a glance')).toBeInTheDocument()
    expect(screen.getByText('Tier position')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText(/275/)).toBeInTheDocument())
  })
})
