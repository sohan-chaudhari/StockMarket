import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Panel } from './Panel'
import { Badge } from './Badge'
import { MetricCard } from './MetricCard'
import { Card, CardHeader, CardContent, CardTitle } from './Card'
import EmptyState from './EmptyState'
import SkeletonLoader from './SkeletonLoader'
import Loader from './Loader'
import KpiCard from './KpiCard'

describe('Panel', () => {
  it('renders the title and children', () => {
    render(
      <Panel title="Holdings">
        <span>child content</span>
      </Panel>,
    )
    expect(screen.getByText('Holdings')).toBeInTheDocument()
    expect(screen.getByText('child content')).toBeInTheDocument()
  })

  it('renders subtitle and action', () => {
    render(
      <Panel title="Holdings" subtitle="As of today" action={<button>Act</button>}>
        body
      </Panel>,
    )
    expect(screen.getByText('As of today')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Act' })).toBeInTheDocument()
  })
})

describe('Badge', () => {
  it('renders its text', () => {
    render(<Badge variant="green">Active</Badge>)
    expect(screen.getByText('Active')).toBeInTheDocument()
  })
})

describe('MetricCard', () => {
  it('renders the label and value', () => {
    render(<MetricCard label="CAGR" value="14.2%" />)
    expect(screen.getByText('CAGR')).toBeInTheDocument()
    expect(screen.getByText('14.2%')).toBeInTheDocument()
  })
})

describe('EmptyState', () => {
  it('renders the title and reason', () => {
    render(<EmptyState title="No data" reason="Fund has no history yet" />)
    expect(screen.getByText('No data')).toBeInTheDocument()
    expect(screen.getByText('Fund has no history yet')).toBeInTheDocument()
  })
})

describe('SkeletonLoader', () => {
  it('announces a status region and renders `lines` skeleton bars (UX-030)', () => {
    const { container } = render(<SkeletonLoader lines={4} label="Loading holdings" />)
    // The label is announced for assistive tech...
    expect(screen.getByRole('status')).toHaveTextContent('Loading holdings')
    // ...and the placeholder now honours `lines` instead of always rendering one spinner.
    expect(container.querySelectorAll('.animate-pulse > div')).toHaveLength(4)
    // It is a skeleton, not the brand spinner.
    expect(container.querySelector('img')).toBeNull()
  })
})

describe('Loader', () => {
  it('renders a status region with the leverage icon image', () => {
    const { container } = render(<Loader label="Fetching funds" />)
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img.getAttribute('src')).toContain('leverage-icon')
    expect(screen.getByText('Fetching funds')).toBeInTheDocument()
  })

  it('honours the requested size', () => {
    const { container } = render(<Loader size={64} />)
    const wrap = container.querySelector('.leverage-loader__mark-wrap')
    expect(wrap).toHaveStyle({ width: '64px', height: '64px' })
  })
})

describe('KpiCard', () => {
  it('renders the label and a formatted numeric value', () => {
    render(<KpiCard label="AUM" value={1234.5} />)
    expect(screen.getByText('AUM')).toBeInTheDocument()
    expect(screen.getByText('1234.50')).toBeInTheDocument()
  })

  it('keeps integer values unrounded', () => {
    render(<KpiCard label="Funds" value={42} />)
    expect(screen.getByText('42')).toBeInTheDocument()
  })

  it('renders a numeric change with a sign', () => {
    render(<KpiCard label="Return" value="14.2%" change={2.5} />)
    expect(screen.getByText('14.2%')).toBeInTheDocument()
    expect(screen.getByText('+2.50%')).toBeInTheDocument()
    expect(screen.getByText('vs last period')).toBeInTheDocument()
  })

  it('renders a negative change', () => {
    render(<KpiCard label="Drawdown" value={-8} change={-1.25} />)
    expect(screen.getByText('-1.25%')).toBeInTheDocument()
  })

  it('renders a string change verbatim', () => {
    render(<KpiCard label="NAV" value="₹12.34" change="+0.4%" />)
    expect(screen.getByText('₹12.34')).toBeInTheDocument()
    expect(screen.getByText('+0.4%')).toBeInTheDocument()
  })
})

describe('Card', () => {
  it('renders a title and content', () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>Holdings</CardTitle>
        </CardHeader>
        <CardContent>body content</CardContent>
      </Card>,
    )
    expect(screen.getByRole('heading', { name: 'Holdings' })).toBeInTheDocument()
    expect(screen.getByText('body content')).toBeInTheDocument()
  })
})
