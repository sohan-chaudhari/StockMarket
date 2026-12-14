import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import InvestmentPlan from './InvestmentPlan'

const FUNDS = [
  { scheme_id: 1, scheme_name: 'Alpha Flexi Cap', sleeve: 'equity', sub_sleeve: 'Flexi / Multi Cap', suggested_allocation_percent: 12 },
  { scheme_id: 2, scheme_name: 'Beta Large Cap', sleeve: 'equity', sub_sleeve: 'Large Cap', suggested_allocation_percent: 8 },
  { scheme_id: 3, scheme_name: 'Gamma Liquid', sleeve: 'debt', sub_sleeve: null, suggested_allocation_percent: 60 },
  { scheme_id: 4, scheme_name: 'Delta Gold', sleeve: 'gold', sub_sleeve: null, suggested_allocation_percent: 20 },
]

describe('InvestmentPlan', () => {
  it('turns the weights into rupees across sleeve → sub-sleeve → fund', () => {
    render(<InvestmentPlan funds={FUNDS} />)
    // sleeves with their rupee totals (default ₹1,00,000)
    expect(screen.getByText('Indian equity')).toBeInTheDocument()
    expect(screen.getByText('Gold')).toBeInTheDocument()
    expect(screen.getAllByText('₹20,000').length).toBeGreaterThan(0)   // equity 20% (and gold 20%)
    expect(screen.getAllByText('₹60,000').length).toBeGreaterThan(0)   // debt 60%
    // sub-sleeves inside equity
    expect(screen.getByText('Flexi / Multi Cap')).toBeInTheDocument()
    expect(screen.getByText('Large Cap')).toBeInTheDocument()
    // the fund line shows both % and ₹
    expect(screen.getByText('Alpha Flexi Cap')).toBeInTheDocument()
    expect(screen.getByText('₹12,000')).toBeInTheDocument()
  })

  it('recomputes for a chosen amount (₹1 crore preset)', () => {
    render(<InvestmentPlan funds={FUNDS} />)
    fireEvent.click(screen.getByText('₹1,00,00,000'))
    expect(screen.getAllByText('₹60,00,000').length).toBeGreaterThan(0)   // debt 60% of 1cr
    expect(screen.getAllByText('₹20,00,000').length).toBeGreaterThan(0)   // gold 20% of 1cr
  })

  it('states honestly when no weights are stored', () => {
    render(<InvestmentPlan funds={[]} />)
    expect(screen.getByText(/Investment plan unavailable/)).toBeInTheDocument()
  })
})
