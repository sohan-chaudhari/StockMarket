import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ErrorBoundary from './ErrorBoundary'

function Boom() {
  throw new Error('kaboom')
}

describe('ErrorBoundary', () => {
  it('renders children when there is no error', () => {
    render(<ErrorBoundary><div>safe content</div></ErrorBoundary>)
    expect(screen.getByText('safe content')).toBeInTheDocument()
  })

  it('catches a render error and shows the default fallback instead of blanking', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<ErrorBoundary><Boom /></ErrorBoundary>)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText(/This view crashed while rendering/)).toBeInTheDocument()
    spy.mockRestore()
  })

  it('supports a scoped custom fallback with a reset action', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fallback = (error, reset) => (
      <div role="alert">
        <span>assistant failed</span>
        <button type="button" onClick={reset}>Try again</button>
      </div>
    )
    render(<ErrorBoundary fallback={fallback}><Boom /></ErrorBoundary>)
    expect(screen.getByText('assistant failed')).toBeInTheDocument()
    // reset clears the error and re-renders children (which throw again, so the
    // fallback stays — but the click must not throw)
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Try again' }))).not.toThrow()
    spy.mockRestore()
  })
})
