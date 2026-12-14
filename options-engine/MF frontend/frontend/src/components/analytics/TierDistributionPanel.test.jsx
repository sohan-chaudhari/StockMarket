import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const dist = {
  scheme_code: '1', metric: 'cagr_3y', metric_label: '3Y CAGR', unit: '%',
  direction: 'higher', scope: 'all', peer_key: 'equity_flexi_cap', n_group: 30,
  total: 30, as_of: '2026-06-30', source: 'fund_metrics_snapshot (pit-3.0.0)',
  bins: 6, x_min: -10, x_max: 40, fund_value: 14.2, fund_tier: 'Good',
  series: [
    { tier: 'Top', n: 10, counts: [0, 1, 2, 3, 3, 1] },
    { tier: 'Good', n: 12, counts: [1, 2, 3, 3, 2, 1] },
    { tier: 'Weak', n: 8, counts: [3, 2, 2, 1, 0, 0] },
  ],
  tier_points: {
    Top: [{ scheme_code: 'a', scheme_name: 'HDFC Flexi Cap', value: 30, is_fund: false }],
    Good: [{ scheme_code: 'b', scheme_name: 'PPFAS Flexi Cap', value: 14.2, is_fund: true }],
    Weak: [{ scheme_code: 'c', scheme_name: 'X Weak Fund', value: -5, is_fund: false }],
  },
  category_peers: [],
}

vi.mock('../../api/client', () => ({
  default: { get: vi.fn(async () => ({ data: dist })) },
}))

import TierDistributionPanel from './TierDistributionPanel'

describe('TierDistributionPanel', () => {
  it('renders the beeswarm with tier rows and marks this fund', async () => {
    render(<TierDistributionPanel schemeCode="1" />)
    await waitFor(() => expect(screen.getByText('Where it sits')).toBeInTheDocument())
    expect(screen.getByText('Top')).toBeInTheDocument()
    expect(screen.getByText('Good')).toBeInTheDocument()
    expect(screen.getByText('Weak')).toBeInTheDocument()
    expect(screen.getByText('Your fund')).toBeInTheDocument()
    expect(screen.getByRole('img')).toBeInTheDocument()
  })
})
