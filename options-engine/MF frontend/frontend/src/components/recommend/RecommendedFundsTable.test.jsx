import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import RecommendedFundsTable from './RecommendedFundsTable'

const FUNDS = [
  {
    scheme_id: 1, scheme_code: '118955', scheme_name: 'HDFC Flexi Cap Fund',
    amc: 'HDFC Mutual Fund', sleeve: 'equity', sub_sleeve: 'flexi',
    instrument_class: 'indian_equity', instrument_label: 'Equity Fund',
    tier: 'Top', tier_display: 'Top', tier_score: 94.2,
    suggested_allocation_percent: 20.1, cagr_3y: 15.0, sharpe_3y: 0.99,
    ter_percent: 0.77, action_guidance: { why: 'Top-quartile category performer.' },
  },
  {
    scheme_id: 2, scheme_code: '119000', scheme_name: 'SBI Large & Midcap Fund',
    amc: 'SBI Mutual Fund', sleeve: 'equity', sub_sleeve: 'large',
    tier: 'Good', tier_display: 'Good', tier_score: 81.0,
    suggested_allocation_percent: 12.6, cagr_3y: 13.2, sharpe_3y: 0.81,
    ter_percent: 0.85, action_guidance: null,
  },
]

describe('RecommendedFundsTable', () => {
  it('renders the authoritative weights and links to the fund page', () => {
    render(<MemoryRouter><RecommendedFundsTable funds={FUNDS} /></MemoryRouter>)
    expect(screen.getByText('HDFC Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('20.1%')).toBeInTheDocument()
    expect(screen.getByText('12.6%')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'HDFC Flexi Cap Fund' })).toHaveAttribute('href', '/funds/118955')
    expect(screen.getByText(/Equity Fund/)).toBeInTheDocument()
  })

  it('states an empty book instead of rendering a zero table', () => {
    render(<MemoryRouter><RecommendedFundsTable funds={[]} /></MemoryRouter>)
    expect(screen.getByText(/No funds in this plan/i)).toBeInTheDocument()
  })
})
