import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({
  default: {
    get: vi.fn(async (url) => {
      if (url.includes('quality-tier')) {
        return {
          data: {
            tier: 'Top', tier_display: 'Top', tier_score: 92.7, gate_band: 'STRONG',
            return_reliable: true, is_capped: false, as_of_date: '2026-06-30',
            closure_risk: { flag: null },
            pillars: { downside: 100, consistency: 100, risk_adjusted: 99.3, cost: 79.7, data_capacity: 58.3 },
          },
        }
      }
      if (url.includes('peer-analysis')) {
        return { data: { composite_rank: 12, n_peers: 190, composite_percentile: 94, metric_ranks: [] } }
      }
      return { data: {} }
    }),
  },
}))

import QualityHeader from './QualityHeader'

describe('QualityHeader', () => {
  it('renders the semi-circle gauge and facts grid without crashing', async () => {
    render(<QualityHeader schemeCode="1" volatility3y={0.14} />)
    await waitFor(() => expect(screen.getByText('Quality Summary')).toBeInTheDocument())
    expect((await screen.findAllByText(/92\.7/)).length).toBeGreaterThan(0)
    expect(screen.getByText('OUT OF 100')).toBeInTheDocument()
    expect(screen.getByText('Gate band')).toBeInTheDocument()
    expect(screen.getByText('Peer rank')).toBeInTheDocument()
  })
})
