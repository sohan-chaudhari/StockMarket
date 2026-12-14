import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { axeViolations, describeViolation } from '../../test/axe'

// `PageSkeleton` renders inside the app shell by design, and `Layout` needs an AuthProvider. This
// suite audits the *primitives*, not the shell, so the shell is stubbed to a passthrough.
vi.mock('../Layout', () => ({ default: ({ children }) => <div>{children}</div> }))

import Dialog from './Dialog'
import ErrorState from './ErrorState'
import EmptyState from './EmptyState'
import { Panel } from './Panel'
import { Button } from './Button'
import { Badge } from './Badge'
import MetricCard from './MetricCard'
import KpiCard from './KpiCard'
import SkeletonLoader from './SkeletonLoader'
import PageSkeleton from './PageSkeleton'
import Loader from './Loader'
import LoadingOverlay from './LoadingOverlay'

/**
 * The rendered accessibility gate for the shared primitives.
 *
 * Every page is built from these, so a violation here is a violation a dozen pages inherit. axe runs
 * pinned to WCAG 2.2 A + AA; see `src/test/axe.js` for the two layout-dependent rules jsdom cannot
 * decide.
 */
async function expectClean(ui) {
  const { container } = render(<MemoryRouter>{ui}</MemoryRouter>)
  const violations = await axeViolations(container)
  expect(violations.map(describeViolation), 'axe violations').toEqual([])
}

describe('axe — shared primitives meet WCAG 2.2 A/AA', () => {
  it('Dialog (modal semantics, labelled)', async () => {
    await expectClean(
      <Dialog open onClose={() => {}} labelledBy="t">
        <h3 id="t">Confirm</h3>
        <p id="d">This rebuilds your plan.</p>
        <button type="button">Cancel</button>
        <button type="button">Confirm</button>
      </Dialog>,
    )
  })

  it('ErrorState (announced failure with a retry)', async () => {
    await expectClean(
      <ErrorState
        title="Could not load your goals"
        message="The server had a problem. Please try again."
        onRetry={() => {}}
      />,
    )
  })

  it('EmptyState (honest empty with a reason)', async () => {
    await expectClean(
      <EmptyState title="No funds match" reason="Adjust a filter." hint="Nothing has been changed." />,
    )
  })

  it('Panel with a title and an action', async () => {
    await expectClean(
      <Panel title="Holdings" subtitle="Valued on the latest NAV" action={<Badge size="sm">3</Badge>}>
        <p>Body content</p>
      </Panel>,
    )
  })

  it('Button — every variant and size', async () => {
    await expectClean(
      <div>
        <Button variant="primary">Primary</Button>
        <Button variant="ghost" size="sm">Ghost</Button>
        <Button variant="subtle" size="lg">Subtle</Button>
        <Button variant="primary" disabled>Disabled</Button>
      </div>,
    )
  })

  it('Badge — every variant', async () => {
    await expectClean(
      <div>
        <Badge variant="green">Top</Badge>
        <Badge variant="blue">Good</Badge>
        <Badge variant="amber">Average</Badge>
        <Badge variant="red">Weak</Badge>
        <Badge variant="default">Unrated</Badge>
      </div>,
    )
  })

  it('MetricCard and KpiCard', async () => {
    await expectClean(
      <div>
        <MetricCard index={0} label="3Y CAGR" value="12.4%" changeLabel="annualised" color="green" />
        <KpiCard label="Goal Target" value="1.2 Cr" caption="Retirement" />
      </div>,
    )
  })

  it('Loader and skeletons announce a status region', async () => {
    await expectClean(
      <div>
        <Loader label="Loading" />
        <SkeletonLoader lines={4} label="Loading holdings" />
        <PageSkeleton label="Loading fund" lines={4} />
      </div>,
    )
  })

  it('LoadingOverlay is announced', async () => {
    await expectClean(
      <div className="relative">
        <LoadingOverlay show label="Refreshing universe" />
      </div>,
    )
  })
})

describe('the gate itself is non-vacuous (negative control)', () => {
  it('reports a real violation — an icon-only button with no accessible name', async () => {
    const { container } = render(
      <MemoryRouter>
        <button type="button"><svg width="12" height="12" /></button>
      </MemoryRouter>,
    )
    const violations = await axeViolations(container)
    // If this ever returns zero, the gate has stopped testing anything and every pass above is
    // meaningless — which is exactly the failure mode this control exists to catch.
    expect(violations.length).toBeGreaterThan(0)
    expect(violations.map((v) => v.id)).toContain('button-name')
  })
})
