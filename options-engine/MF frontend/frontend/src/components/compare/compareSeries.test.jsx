import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import GrowthCompareChart from './GrowthCompareChart'
import UnderwaterChart from './UnderwaterChart'
import CalendarYearHeatmap from './CalendarYearHeatmap'

const FUNDS = [
  { scheme_code: 'A', scheme_name: 'Alpha Flexi Cap Fund', amc_short_name: 'Alpha MF', color: '#33b1ff' },
  { scheme_code: 'B', scheme_name: 'Beta Flexi Cap Fund', amc_short_name: 'Beta MF', color: '#be95ff' },
]
const AXIS = ['2024-01-01', '2024-06-01', '2024-12-01', '2025-06-01']
const GROWTH = { A: [10000, 10500, 11200, 11800], B: [10000, 10200, 10800, 11300] }

describe('GrowthCompareChart', () => {
  it('renders a legend naming each fund and the benchmark', () => {
    render(<GrowthCompareChart axis={AXIS} series={GROWTH} benchmark={[10000, 10300, 10900, 11500]} benchmarkCode="NIFTY500" funds={FUNDS} />)
    expect(screen.getByText('Alpha MF')).toBeInTheDocument()
    expect(screen.getByText('Beta MF')).toBeInTheDocument()
    expect(screen.getByText('NIFTY500')).toBeInTheDocument()
  })

  it('shows an honest empty state without data', () => {
    render(<GrowthCompareChart axis={[]} series={{}} funds={FUNDS} />)
    expect(screen.getByText(/No aligned growth data/)).toBeInTheDocument()
  })
})

describe('UnderwaterChart', () => {
  it('renders the underwater legend', () => {
    render(<UnderwaterChart axis={AXIS} series={{ A: [0, -2, -1, -3], B: [0, -1, -2, -1] }} funds={FUNDS} />)
    expect(screen.getByText(/0% = a fresh high/)).toBeInTheDocument()
    expect(screen.getByText('Alpha MF')).toBeInTheDocument()
  })

  it('shows an honest empty state without data', () => {
    render(<UnderwaterChart axis={[]} series={{}} funds={FUNDS} />)
    expect(screen.getByText(/No aligned drawdown data/)).toBeInTheDocument()
  })
})

describe('CalendarYearHeatmap', () => {
  it('renders a row per fund and a column per year', () => {
    render(<CalendarYearHeatmap years={['2023', '2024']} series={{ A: [10.5, -4.2], B: [8.1, 6.3] }} funds={FUNDS} />)
    expect(screen.getByText('2023')).toBeInTheDocument()
    expect(screen.getByText('2024')).toBeInTheDocument()
    expect(screen.getByText('10.5%')).toBeInTheDocument()
    expect(screen.getByText('-4.2%')).toBeInTheDocument()
  })

  it('renders a benchmark row when provided', () => {
    render(<CalendarYearHeatmap years={['2024']} series={{ A: [10.5], B: [8.1] }} benchmark={[7.2]} benchmarkCode="NIFTY500" funds={FUNDS} />)
    expect(screen.getByText('NIFTY500')).toBeInTheDocument()
  })
})
