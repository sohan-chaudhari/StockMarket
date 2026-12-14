import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import DiversificationGauge from './DiversificationGauge'

describe('DiversificationGauge', () => {
  it('renders the backend score and label, not a frontend re-estimate', () => {
    render(<DiversificationGauge score={60.1} label="Good" />)
    expect(screen.getByText('60.1')).toBeInTheDocument()
    expect(screen.getByText('Good')).toBeInTheDocument()
    expect(screen.getByText('OUT OF 100')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Diversification score 60.1 out of 100, Good/ })).toBeInTheDocument()
  })

  it('renders a missing score as not measured, never as zero', () => {
    render(<DiversificationGauge score={null} label={null} />)
    expect(screen.getByText('Not measured')).toBeInTheDocument()
    expect(screen.queryByText('0.0')).not.toBeInTheDocument()
  })
})
