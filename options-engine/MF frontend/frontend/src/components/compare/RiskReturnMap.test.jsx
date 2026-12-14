import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import RiskReturnMap from './RiskReturnMap'

const FUNDS = [
  { id: 'A', name: 'Alpha Flexi Cap Fund', volatility: 12.6, return: 12.4, aum: 93775, color: '#33b1ff', tier: 'Top' },
  { id: 'B', name: 'Beta Flexi Cap Fund', volatility: 12.0, return: 15.3, aum: 34740, color: '#be95ff', tier: 'Top' },
  { id: 'C', name: 'Canara Hybrid Fund', volatility: 3.6, return: 7.8, aum: 2000, color: '#08bdba', tier: 'Good', offCohort: true },
]
const CLOUD = [{ vol: 16.2, ret: 19.0 }, { vol: 14.5, ret: 10.3 }]

describe('RiskReturnMap', () => {
  it('renders the peer-cloud legend, the funds and the AUM size key', () => {
    render(<RiskReturnMap funds={FUNDS} cloud={CLOUD} cohortLabel="Equity - Flexi Cap" nPeers={38} />)
    expect(screen.getByText(/Equity - Flexi Cap peers \(38\)/)).toBeInTheDocument()
    expect(screen.getByText('Alpha Flexi Cap Fund')).toBeInTheDocument()
    expect(screen.getByText('Canara Hybrid Fund')).toBeInTheDocument()
    expect(screen.getByText('bubble size = AUM')).toBeInTheDocument()
  })

  it('explains the crosshair and gives the occupancy read when all funds share a cohort', () => {
    render(<RiskReturnMap funds={FUNDS.slice(0, 2)} cloud={CLOUD} nPeers={38} xThreshold={14.5} yThreshold={12} />)
    expect(screen.getByText(/Crosshair = category median \(volatility 14.5%, return 12.0%\)/)).toBeInTheDocument()
    expect(screen.getByText(/of 2 funds sit at or above the median return/)).toBeInTheDocument()
    expect(screen.getByText(/Association, not causation/)).toBeInTheDocument()
  })

  it('is honest when the funds span categories (no single peer set)', () => {
    render(<RiskReturnMap funds={FUNDS} cloud={CLOUD} mixed nPeers={38} />)
    expect(screen.getByText(/span more than one category/)).toBeInTheDocument()
    expect(screen.getByText(/dashed rings mark funds outside/)).toBeInTheDocument()
  })

  it('shows an empty state without plottable funds', () => {
    render(<RiskReturnMap funds={[]} cloud={[]} />)
    expect(screen.getByText(/No risk–return data/)).toBeInTheDocument()
  })
})
