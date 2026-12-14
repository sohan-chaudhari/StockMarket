import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ReturnsBars from './ReturnsBars'
import PercentileStrip from './PercentileStrip'

const FUNDS = [
  { scheme_code: 'A', scheme_name: 'Alpha Flexi Cap Fund', amc_short_name: 'Alpha MF', color: '#33b1ff', cagr_1y: 0.12, cagr_3y: 0.181, cagr_5y: 0.16 },
  { scheme_code: 'B', scheme_name: 'Beta Flexi Cap Fund', amc_short_name: 'Beta MF', color: '#be95ff', cagr_1y: -0.03, cagr_3y: 0.15, cagr_5y: null },
]

describe('ReturnsBars', () => {
  it('renders one bar row per fund for each horizon', () => {
    render(<ReturnsBars funds={FUNDS} reference={{ n_peers: 38 }} />)
    for (const label of ['1Y', '3Y', '5Y']) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    // each fund name appears once per horizon
    expect(screen.getAllByText('Alpha MF')).toHaveLength(3)
    expect(screen.getAllByText('Beta MF')).toHaveLength(3)
    expect(screen.getByText('18.1%')).toBeInTheDocument()
    expect(screen.getByText('-3.0%')).toBeInTheDocument()
  })

  it('states the category median and the benchmark per horizon', () => {
    render(<ReturnsBars
      funds={FUNDS}
      reference={{ n_peers: 38, benchmark_code: 'NIFTY500', benchmark: { cagr_3y: 0.084 }, category_average: { cagr_3y: { median: 0.142 } } }}
    />)
    expect(screen.getByText(/Benchmark NIFTY500/)).toBeInTheDocument()
    expect(screen.getByText(/Category median 14.2%/)).toBeInTheDocument()
  })

  it('states honestly when a horizon has no data', () => {
    const noData = FUNDS.map(f => ({ ...f, cagr_1y: null, cagr_3y: null, cagr_5y: null }))
    render(<ReturnsBars funds={noData} reference={{}} />)
    expect(screen.getAllByText(/No data for this horizon/).length).toBe(3)
  })

  it('flags a fund whose stored metric materially differs from the NAV value', () => {
    const flagged = [
      { ...FUNDS[0], cagr_3y: 0.115, cagr_3y_stored: 0.2668 },
      FUNDS[1],
    ]
    render(<ReturnsBars funds={flagged} reference={{ n_peers: 38 }} />)
    expect(screen.getByText(/stored metric differs from NAV by more than 1.5pp/)).toBeInTheDocument()
    expect(screen.getByText(/known metrics-cache discrepancy/)).toBeInTheDocument()
  })

  it('does not flag funds whose stored metric agrees with NAV', () => {
    const agree = [{ ...FUNDS[0], cagr_3y: 0.181, cagr_3y_stored: 0.180 }, FUNDS[1]]
    render(<ReturnsBars funds={agree} reference={{}} />)
    expect(screen.queryByText(/metrics-cache discrepancy/)).not.toBeInTheDocument()
  })
})

describe('PercentileStrip', () => {
  const peerByCode = {
    A: { byMetric: { sharpe_3y: { percentile: 82 }, ter_percent: { percentile: 20 } } },
    B: { byMetric: { sharpe_3y: { percentile: 44 } } },
  }
  const values = { sharpe_3y: { A: 1.12, B: 0.9 }, ter_percent: { A: 0.62, B: 0.95 } }
  const reference = { n_peers: 38, plan_type: 'Direct', as_of: '2026-06-30', ranks: { sharpe_3y: { A: 7, B: 22 } } }

  it('renders a row only for metrics that have percentiles', () => {
    render(<PercentileStrip funds={FUNDS} peerByCode={peerByCode} values={values} reference={reference} />)
    expect(screen.getByText('Sharpe')).toBeInTheDocument()
    expect(screen.getByText('TER')).toBeInTheDocument()
    expect(screen.queryByText('Sortino')).not.toBeInTheDocument()
  })

  it('shows the 0–100 axis with quartile boundaries and the median band', () => {
    render(<PercentileStrip funds={FUNDS} peerByCode={peerByCode} values={values} reference={reference} />)
    expect(screen.getByText('0 · Q4')).toBeInTheDocument()
    expect(screen.getByText('50 · median')).toBeInTheDocument()
    expect(screen.getByText('100 · Q1')).toBeInTheDocument()
  })

  it('labels each dot with its percentile and keeps the raw value visible', () => {
    render(<PercentileStrip funds={FUNDS} peerByCode={peerByCode} values={values} reference={reference} />)
    expect(screen.getAllByText('82').length).toBeGreaterThan(0)
    expect(screen.getAllByText('44').length).toBeGreaterThan(0)
    expect(screen.getByText('1.12')).toBeInTheDocument()
    expect(screen.getByText('0.62%')).toBeInTheDocument()
  })

  it('discloses the cohort (n, plan, as-of) and the rank affordance', () => {
    render(<PercentileStrip funds={FUNDS} peerByCode={peerByCode} values={values} reference={reference} />)
    expect(screen.getByText(/n=38 · Direct/)).toBeInTheDocument()
    expect(screen.getByText(/as of 2026-06-30/)).toBeInTheDocument()
    expect(screen.getByText(/rank on hover/)).toBeInTheDocument()
  })

  it('hides ranks honestly when the cohort is too small', () => {
    render(<PercentileStrip funds={FUNDS} peerByCode={peerByCode} values={values} reference={{ n_peers: 4 }} />)
    expect(screen.getByText(/ranks hidden, cohort too small/)).toBeInTheDocument()
  })

  it('states honestly when no percentiles are available', () => {
    render(<PercentileStrip funds={FUNDS} peerByCode={{}} values={{}} />)
    expect(screen.getByText(/Peer percentiles are unavailable/)).toBeInTheDocument()
  })
})
