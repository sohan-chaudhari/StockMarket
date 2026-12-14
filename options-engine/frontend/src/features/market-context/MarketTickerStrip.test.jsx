import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import MarketTickerStrip from './MarketTickerStrip'
import useMarketStore from '../../stores/marketStore'

beforeEach(() => {
  useMarketStore.getState().reset()
})

describe('MarketTickerStrip', () => {
  it('renders all five ticker labels', () => {
    render(<MarketTickerStrip />)
    expect(screen.getByText('S&P')).toBeTruthy()
    expect(screen.getByText('NASDAQ')).toBeTruthy()
    expect(screen.getByText('DOW')).toBeTruthy()
    expect(screen.getByText('BRENT')).toBeTruthy()
    expect(screen.getByText('NIFTY FUT')).toBeTruthy()
  })

  it('shows dashes when no data', () => {
    render(<MarketTickerStrip />)
    const dashes = screen.getAllByText('--')
    expect(dashes.length).toBeGreaterThanOrEqual(4)
  })

  it('renders values from props data', () => {
    render(<MarketTickerStrip data={{ sp500: 5000, nasdaq: 17000, dowjones: 39000, brent_crude: 82.5 }} />)
    expect(screen.getByText('5,000')).toBeTruthy()
    expect(screen.getByText('17,000')).toBeTruthy()
    expect(screen.getByText('39,000')).toBeTruthy()
    expect(screen.getByText('$82.5')).toBeTruthy()
  })

  it('renders gift_nifty from status prop', () => {
    render(<MarketTickerStrip status={{ nifty: 23000, gift_nifty_ltp: 23200 }} />)
    expect(screen.getByText('23,200')).toBeTruthy()
  })

  it('falls back to store when no props', () => {
    useMarketStore.getState().update({
      globalMarkets: { sp500: 5100 },
      gift_nifty_ltp: 23150
    })
    render(<MarketTickerStrip />)
    expect(screen.getByText('5,100')).toBeTruthy()
    expect(screen.getByText('23,150')).toBeTruthy()
  })

  it('shows change percentage with sign', () => {
    render(<MarketTickerStrip data={{ sp500: 5000, sp500_change: 1.5 }} />)
    expect(screen.getByText('+1.5%')).toBeTruthy()
  })
})
