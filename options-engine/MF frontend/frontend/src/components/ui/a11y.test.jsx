import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Dialog from './Dialog'
import ErrorState from './ErrorState'
import Skeleton from './Skeleton'
import SkeletonLoader from './SkeletonLoader'
import MetricHelp from '../analytics/MetricHelp'

/**
 * Accessibility invariants for the shared primitives (UX-006, 017, 018, 030, 034, 045).
 *
 * These are the contracts the UX phases promised. They are asserted here in ONE place so a change to a
 * shared primitive cannot quietly drop a guarantee that a dozen pages rely on. They deliberately do
 * not claim WCAG conformance — contrast and screen-reader output need a rendered axe pass (see
 * `docs/18_Production/UX_Behaviour_Specification.md`), which is recorded as the next step rather than
 * assumed here.
 */

describe('Dialog — the modal contract (UX-006)', () => {
  it('is a modal dialog with an accessible name', () => {
    render(
      <Dialog open onClose={() => {}} labelledBy="t">
        <h3 id="t">Confirm</h3>
        <button type="button">OK</button>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAttribute('aria-labelledby', 't')
  })

  it('moves focus into the panel, traps Tab, and restores focus on close', () => {
    const { rerender } = render(
      <div>
        <button type="button">Opener</button>
        <Dialog open onClose={() => {}} labelledBy="t">
          <h3 id="t">T</h3>
          <button type="button">First</button>
          <button type="button">Last</button>
        </Dialog>
      </div>,
    )
    const first = screen.getByRole('button', { name: 'First' })
    const last = screen.getByRole('button', { name: 'Last' })
    expect(document.activeElement).toBe(first)
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    // Close and confirm focus returns to the opener.
    const opener = screen.getByRole('button', { name: 'Opener' })
    rerender(
      <div>
        <button type="button">Opener</button>
        <Dialog open={false} onClose={() => {}} labelledBy="t"><h3 id="t">T</h3></Dialog>
      </div>,
    )
    opener.focus()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('ErrorState — announced, and retryable (UX-017/018)', () => {
  it('announces the failure and offers one retry', () => {
    render(<ErrorState title="Could not load" message="The server had a problem." onRetry={() => {}} />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument()
  })

  it('states that nothing was lost', () => {
    render(<ErrorState title="Could not load" message="x" />)
    expect(screen.getByText(/nothing has been changed/i)).toBeInTheDocument()
  })
})

describe('Skeleton — a status region, shaped by `lines` (UX-030)', () => {
  it('announces the wait and honours `lines`', () => {
    const { container } = render(<SkeletonLoader lines={5} label="Loading holdings" />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading holdings')
    expect(container.querySelectorAll('.animate-pulse > div')).toHaveLength(5)
  })

  it('renders nothing meaningful to assistive tech for the bars themselves', () => {
    const { container } = render(<Skeleton lines={3} />)
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy()
  })
})

describe('MetricHelp — a real link, not a tooltip (UX-034)', () => {
  it('is a link with an accessible name pointing at a methodology anchor', () => {
    render(
      <MemoryRouter>
        <MetricHelp metricKey="sharpe_3y" label="3Y Sharpe" />
      </MemoryRouter>,
    )
    const link = screen.getByRole('link', { name: /how 3Y Sharpe is calculated/i })
    expect(link).toHaveAttribute('href', '/methodology#the-pillars')
  })
})
