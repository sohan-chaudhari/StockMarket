import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import HealthRing from './HealthRing'
import DistributionBellCurve from './DistributionBellCurve'
import Sparkline from './Sparkline'

describe('HealthRing', () => {
  it('renders the rounded score and label for a value', () => {
    const { container } = render(<HealthRing value={82.6} label="Quality" />)
    expect(container.querySelector('svg')).not.toBeNull()
    expect(screen.getByText('83')).toBeInTheDocument()
    expect(screen.getByText('Quality')).toBeInTheDocument()
  })

  it('renders a zero score without degrading to the empty state', () => {
    render(<HealthRing value={0} label="Quality" />)
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.queryByText('Score unavailable')).not.toBeInTheDocument()
  })

  it('shows an honest empty state when the value is null', () => {
    render(<HealthRing value={null} label="Quality" />)
    expect(screen.getByText('Score unavailable')).toBeInTheDocument()
    expect(screen.getByText(/could not be computed/i)).toBeInTheDocument()
  })
})

describe('DistributionBellCurve', () => {
  it('renders the distribution with a "you are here" marker for a score', () => {
    const { container } = render(<DistributionBellCurve score={82} />)
    expect(container.querySelector('svg')).not.toBeNull()
    expect(screen.getByRole('img', { name: /forced tier distribution/i })).toBeInTheDocument()
    expect(screen.getByText('YOU ARE HERE')).toBeInTheDocument()
    expect(screen.getByText(/your score/i)).toBeInTheDocument()
    for (const label of ['Weak', 'Average', 'Good', 'Top']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
  })

  it('omits the marker and states the band edges when the score is null', () => {
    expect(() => render(<DistributionBellCurve score={null} />)).not.toThrow()
    expect(screen.queryByText('YOU ARE HERE')).not.toBeInTheDocument()
    expect(screen.getByText(/band edges on the/i)).toBeInTheDocument()
  })

  it('accepts percentile / value aliases', () => {
    render(<DistributionBellCurve percentile={91} />)
    expect(screen.getByText('YOU ARE HERE')).toBeInTheDocument()
  })
})

describe('Sparkline', () => {
  it('renders a chart when there are enough points', () => {
    const { container } = render(<Sparkline values={[1, 2, 3, 4]} />)
    expect(container.querySelector('svg')).not.toBeNull()
    expect(screen.queryByText('—')).not.toBeInTheDocument()
  })

  it('accepts data objects with a value key', () => {
    const { container } = render(<Sparkline data={[{ value: 1 }, { value: 2 }]} />)
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it('shows an honest placeholder for an empty series', () => {
    render(<Sparkline values={[]} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('shows an honest placeholder when only one point exists', () => {
    render(<Sparkline values={[7]} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })
})
