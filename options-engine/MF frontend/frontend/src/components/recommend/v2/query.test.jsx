import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../../api/recommendations'
import QueryExplorer from './QueryExplorer'

vi.mock('../../../api/recommendations', () => ({
  getRecommendationUniverseMeta: vi.fn(),
  getRecommendationBuckets: vi.fn(),
  queryRecommendations: vi.fn(),
}))

const META = {
  tier_as_of: '2026-06-30',
  n_universe: 948,
  amcs: ['HDFC Mutual Fund', 'Nippon India Mutual Fund', 'Invesco Mutual Fund'],
  sub_sleeves: ['large', 'flexi', 'mid', 'small'],
}

const RESULT = {
  tier_as_of: '2026-06-30',
  n_matched: 3,
  n_funds: 2,
  risk_profile: 80,
  elapsed_ms: 12,
  cache: { hit: false },
  funds: [
    {
      scheme_id: 1, fund_name: 'HDFC Mid Cap Fund', amc: 'HDFC Mutual Fund',
      sub_sleeve: 'mid', sleeve: 'equity', tier: 'Top', tier_score: 85,
      weight: 0.4, cagr_3y: 0.15, sharpe: 0.9, ter_percent: 0.7,
    },
    {
      scheme_id: 2, fund_name: 'Invesco India Small Cap Fund', amc: 'Invesco Mutual Fund',
      sub_sleeve: 'small', sleeve: 'equity', tier: 'Top', tier_score: 79,
      weight: 0.3, cagr_3y: 0.18, sharpe: 0.8, ter_percent: 0.6,
    },
  ],
  cap_mix: {
    realised: { defensive: 0.3, mid: 0.4, small: 0.3 },
    max_weight: 0.4, cap_satisfied: true, missing: [],
  },
  overlap_flags: [
    { a: 1, b: 2, a_name: 'HDFC Mid Cap Fund', b_name: 'Invesco India Small Cap Fund',
      score: 90.1, category: 'Very high redundancy', reason: 'Very high redundancy',
      flag_type: 'material_redundancy', evidence_basis: 'holdings', confidence_tier: 'high',
      provisional: false },
  ],
  growth: {
    start_value: 10000, end_value: 11850, cagr_pct: 18.5,
    points: [
      { date: '2025-01-31', value: 10000 },
      { date: '2025-06-30', value: 11000 },
      { date: '2025-12-31', value: 11850 },
    ],
  },
  warnings: [],
  disclosure: 'Custom query over the certified tier universe.',
}

describe('QueryExplorer', () => {
  beforeEach(() => {
    api.getRecommendationUniverseMeta.mockResolvedValue({ data: META })
    api.getRecommendationBuckets.mockResolvedValue({
      data: { buckets: [{ risk: 80, tag: 'RET15', dna: { investment_horizon_years: 20 }, funds: [], cap_mix: null }] },
    })
    api.queryRecommendations.mockResolvedValue({ data: RESULT })
  })

  it('runs the default query and shows the book', async () => {
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getAllByText('HDFC Mid Cap Fund').length).toBeGreaterThan(0))
    expect(screen.getByText('Best book for this screen')).toBeInTheDocument()
    expect(screen.getByText('40% of equity held')).toBeInTheDocument()
    expect(screen.getAllByText('Invesco India Small Cap Fund').length).toBeGreaterThan(0)
  })

  it('does not run a risk-0 default when the DNA has no usable risk score', async () => {
    render(<MemoryRouter><QueryExplorer initialDna={{ risk_score: 0 }} /></MemoryRouter>)
    await waitFor(() => expect(api.queryRecommendations).toHaveBeenCalled())
    expect(api.queryRecommendations.mock.calls[0][0].risk_profile).toBe(80)
  })

  it('ignores a stale response with a different risk score', async () => {
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getAllByText('HDFC Mid Cap Fund').length).toBeGreaterThan(0))
    api.queryRecommendations.mockResolvedValueOnce({
      data: { ...RESULT, risk_profile: 0, funds: [], n_matched: 0, n_funds: 0 },
    })
    fireEvent.change(screen.getByRole('slider', { name: /risk profile/i }), { target: { value: '90' } })
    fireEvent.click(screen.getByRole('button', { name: /run screen/i }))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getAllByText('HDFC Mid Cap Fund').length).toBeGreaterThan(0)
  })

  it('does not overwrite a user-edited screen when the DNA prop gets a new object identity', async () => {
    const dna = { risk_score: 80, equity_comfort: 90, investment_horizon_years: 7,
                  liquidity_need: 'LOW' }
    const { rerender } = render(<MemoryRouter><QueryExplorer initialDna={dna} /></MemoryRouter>)
    await waitFor(() => expect(screen.getAllByText('HDFC Mid Cap Fund').length).toBeGreaterThan(0))
    const calls = api.queryRecommendations.mock.calls.length
    rerender(<MemoryRouter><QueryExplorer initialDna={{ ...dna }} /></MemoryRouter>)
    await new Promise((r) => setTimeout(r, 10))
    expect(api.queryRecommendations.mock.calls.length).toBe(calls)
  })

  it('parses a JSON text response instead of showing an empty book', async () => {
    api.queryRecommendations.mockResolvedValue({ data: JSON.stringify(RESULT) })
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getAllByText('HDFC Mid Cap Fund').length).toBeGreaterThan(0))
    expect(screen.queryByText(/No fund matches this query/i)).not.toBeInTheDocument()
  })

  it('shows a real error for a malformed response body', async () => {
    api.queryRecommendations.mockResolvedValue({ data: '<html>not json</html>' })
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText(/not valid JSON/i)).toBeInTheDocument())
  })

  it('offers a visible jump to the book when the layout stacks', async () => {
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('Best book for this screen')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /view 2 results/i })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: /screen results/i })).toBeInTheDocument()
  })

  it('shows the sleeve allocation and names every selected sleeve', async () => {
    api.queryRecommendations.mockResolvedValue({
      data: {
        ...RESULT,
        funds: [
          ...RESULT.funds,
          { scheme_id: 3, fund_name: 'Gold BeES', amc: 'Nippon India Mutual Fund',
            sleeve: 'gold', sub_sleeve: 'other', tier: 'Top', tier_score: 62,
            weight: 0.3, cagr_3y: 0.4, sharpe: 1.6, ter_percent: 0.8 },
        ],
        sleeve_weights: { equity: 0.7, gold: 0.3 },
        target: { equity: 0.65, gold: 0.35 },
      },
    })
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('Sleeve allocation')).toBeInTheDocument())
    expect(screen.getAllByText(/Gold/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/\(target/).length).toBeGreaterThan(0)
  })

  it('shows the overlap flag', async () => {
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText(/Overlap evidence/i)).toBeInTheDocument())
    expect(screen.getByText(/Very high redundancy/i)).toBeInTheDocument()
  })

  it('shows the book as a table with weight and cap group', async () => {
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByRole('table')).toBeInTheDocument())
    expect(screen.getAllByText('HDFC Mid Cap Fund').length).toBeGreaterThan(0)
    expect(screen.getAllByText('mid').length).toBeGreaterThan(0)
    expect(screen.getByText('40.0%')).toBeInTheDocument()
  })

  it('states an empty result instead of showing a zero', async () => {
    api.queryRecommendations.mockResolvedValue({
      data: { ...RESULT, funds: [], n_funds: 0, warnings: ['no fund matches these filters: amcs'] },
    })
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText(/No fund matches this query/i)).toBeInTheDocument())
    expect(screen.getAllByText(/no fund matches these filters/i).length).toBeGreaterThan(0)
  })

  it('does not claim zero overlap when no material pair is found', async () => {
    api.queryRecommendations.mockResolvedValue({
      data: {
        ...RESULT,
        overlap_flags: [],
        overlap: { measured: true, threshold: 88, basis: 'returns-only', n_pairs: 10, n_flagged: 0 },
      },
    })
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText(/No material high-confidence redundancy detected/i)).toBeInTheDocument())
    expect(screen.queryByText(/No overlap flagged/i)).not.toBeInTheDocument()
  })

  it('offers an explicit build-plan action without relabelling the screen', async () => {
    const onApply = vi.fn()
    render(<MemoryRouter><QueryExplorer onApply={onApply} /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText(/Build my plan from this universe/i)).toBeInTheDocument())
    screen.getByText(/Build my plan from this universe/i).click()
    expect(onApply).toHaveBeenCalled()
  })

  it('shows a failure message when the query errors', async () => {
    api.queryRecommendations.mockRejectedValue(new Error('boom'))
    render(<MemoryRouter><QueryExplorer /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText(/Query failed/i)).toBeInTheDocument())
  })
})
