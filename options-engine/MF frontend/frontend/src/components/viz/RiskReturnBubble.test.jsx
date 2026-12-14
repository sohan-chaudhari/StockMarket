import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import RiskReturnBubble from './RiskReturnBubble'

const FUNDS = [
  { id: 'A', name: 'Alpha', volatility: 14.0, return: 18.0, aum: 9000, tier: 'Top', color: '#33b1ff' },
  { id: 'B', name: 'Beta', volatility: 16.0, return: 15.0, aum: 4000, tier: 'Good', color: '#be95ff' },
]

describe('RiskReturnBubble', () => {
  it('states the split source and the occupancy read', () => {
    render(<RiskReturnBubble
      funds={FUNDS}
      xThreshold={15}
      yThreshold={16}
      thresholdLabel="the category median (38 peers)"
    />)
    expect(screen.getByText(/Split at the category median \(38 peers\)\./)).toBeInTheDocument()
    expect(screen.getByText(/Association, not causation/)).toBeInTheDocument()
    expect(screen.getByText(/1 of 2 funds sit at or above the median return/)).toBeInTheDocument()
  })

  it('falls back to the compared-set median label when no category threshold is given', () => {
    render(<RiskReturnBubble funds={FUNDS} />)
    expect(screen.getByText(/Split at the compared-set median\./)).toBeInTheDocument()
  })

  it('shows an AUM size key when AUM is available', () => {
    render(<RiskReturnBubble funds={FUNDS} />)
    expect(screen.getByLabelText('Bubble size key: AUM')).toBeInTheDocument()
  })

  it('degrades honestly when AUM is missing', () => {
    render(<RiskReturnBubble funds={FUNDS.map(f => ({ ...f, aum: null }))} />)
    expect(screen.getByText(/AUM unavailable/)).toBeInTheDocument()
  })

  it('shows an empty state without plottable funds', () => {
    render(<RiskReturnBubble funds={[]} />)
    expect(screen.getByText(/No risk–return data/)).toBeInTheDocument()
  })
})
