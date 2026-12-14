import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render as rtlRender, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/* The verdict now comes from a TanStack Query cache, so renders need a provider. Shadowing
 * `render` fixes every call site at once. */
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

vi.mock('../../api/funds', () => ({ getCompareVerdict: vi.fn() }))
import { getCompareVerdict } from '../../api/funds'
import CompareVerdict from './CompareVerdict'

const DATA = {
  verdict: 'HDFC Flexi Cap Fund leads this set on the weighted composite (57/100) across 16 dimensions.',
  source: 'llm',
  as_of: '2026-10-11',
  takeaways: [
    { label: 'Highest 3Y CAGR', text: 'HDFC Flexi Cap Fund at 15.33%', metric: 'cagr_3y' },
    { label: 'Lowest cost', text: 'Parag Parikh Flexi Cap Fund at 69.00%', metric: 'ter_percent' },
  ],
  coverage: { metrics_used: 16, metrics_total: 16, n_peers: 38, plan_type: 'Direct', as_of: '2026-10-11', n_funds: 2 },
  grounded_on: ['FundMetricsCache', 'nav_history'],
}

beforeEach(() => {
  getCompareVerdict.mockReset()
  getCompareVerdict.mockResolvedValue({ data: DATA })
})

describe('CompareVerdict', () => {
  it('renders nothing without at least two funds', () => {
    const { container } = render(<CompareVerdict schemeCodes={['A']} />)
    expect(container).toBeEmptyDOMElement()
    expect(getCompareVerdict).not.toHaveBeenCalled()
  })

  it('shows the verdict, source badge, takeaways and coverage', async () => {
    render(<CompareVerdict schemeCodes={['A', 'B']} />)
    expect(await screen.findByText(/leads this set on the weighted composite/)).toBeInTheDocument()
    expect(screen.getByText('AI-phrased · grounded')).toBeInTheDocument()
    expect(screen.getByText('Highest 3Y CAGR')).toBeInTheDocument()
    expect(screen.getByText(/16 of 16 metrics/)).toBeInTheDocument()
    expect(screen.getByText(/38 peers/)).toBeInTheDocument()
    expect(screen.getByText(/not investment advice/)).toBeInTheDocument()
  })

  it('labels the deterministic fallback honestly', async () => {
    getCompareVerdict.mockResolvedValue({ data: { ...DATA, source: 'template' } })
    render(<CompareVerdict schemeCodes={['A', 'B']} />)
    expect(await screen.findByText('Deterministic')).toBeInTheDocument()
  })

  it('degrades honestly when the verdict is unavailable', async () => {
    getCompareVerdict.mockRejectedValue({ response: { data: { error: 'Verdict unavailable' } } })
    render(<CompareVerdict schemeCodes={['A', 'B']} />)
    await waitFor(() => expect(screen.getByText(/Verdict unavailable/)).toBeInTheDocument())
    expect(screen.getByText(/comparison below is unaffected/)).toBeInTheDocument()
  })
})
