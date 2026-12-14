import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import PCRStrip from './PCRStrip'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'

beforeEach(() => {
  useMarketStore.getState().reset()
  useSignalStore.getState().reset()
})

describe('PCRStrip', () => {
  it('renders all labels', () => {
    render(<PCRStrip />)
    expect(screen.getByText('PCR Skew')).toBeTruthy()
    expect(screen.getByText('Put OI')).toBeTruthy()
    expect(screen.getByText('Call OI')).toBeTruthy()
    expect(screen.getByText('Weighted')).toBeTruthy()
    expect(screen.getByText('Concentration')).toBeTruthy()
  })

  it('shows dashes on empty data', () => {
    render(<PCRStrip />)
    const dashes = screen.getAllByText('--')
    expect(dashes.length).toBeGreaterThanOrEqual(2)
  })

  it('renders from status prop breakdown', () => {
    const status = {
      breakdown: {
        weighted_pcr: {
          skew_direction: 'BULLISH',
          put_weighted_oi: 2500000,
          call_weighted_oi: 1800000,
          weighted_pcr: 1.39
        }
      },
      oi_microstructure: { concentration_pct: 8.5 }
    }
    render(<PCRStrip status={status} />)
    expect(screen.getByText('BULLISH')).toBeTruthy()
    expect(screen.getByText('2.5M')).toBeTruthy()   // put OI
    expect(screen.getByText('1.8M')).toBeTruthy()   // call OI
    expect(screen.getByText('1.39')).toBeTruthy()    // weighted
    expect(screen.getByText('8.5% MEDIUM')).toBeTruthy()
  })

  it('renders from latest prop breakdown', () => {
    const latest = {
      breakdown: {
        weighted_pcr: {
          skew_direction: 'BEARISH',
          atm_put_oi: 1200000,
          atm_call_oi: 900000,
          weighted_pcr: 0.75
        }
      }
    }
    render(<PCRStrip latest={latest} />)
    expect(screen.getByText('BEARISH')).toBeTruthy()
    expect(screen.getByText('1.2M')).toBeTruthy()
    expect(screen.getByText('900.0K')).toBeTruthy()
    expect(screen.getByText('0.75')).toBeTruthy()
  })

  it('shows HIGH concentration for >= 10%', () => {
    const status = {
      breakdown: { weighted_pcr: { weighted_pcr: 1.0 } },
      oi_microstructure: { concentration_pct: 15 }
    }
    render(<PCRStrip status={status} />)
    expect(screen.getByText('15.0% HIGH')).toBeTruthy()
  })
})
