import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

/**
 * The merged Portfolio page.
 *
 * There used to be two near-identical pages (`/portfolio` = the model book, `/portfolio/holdings`
 * = what you own) and the owner could not tell which one they were on. These tests lock in the
 * single-page contract: one tab bar, four clearly-labelled views, nothing duplicated.
 */

vi.mock('../components/Layout', () => ({
  default: ({ children }) => <div data-testid="shell">{children}</div>,
}))
vi.mock('../components/portfolio/HoldingsWorkspace', () => ({
  default: () => <div>HOLDINGS BODY</div>,
}))
vi.mock('./PortfolioAnalytics', () => ({ default: () => <div>MODEL PLAN BODY</div> }))
vi.mock('./PortfolioXray', () => ({ default: () => <div>XRAY BODY</div> }))
vi.mock('./PortfolioHistory', () => ({ default: () => <div>HISTORY BODY</div> }))

import Portfolio from './Portfolio'

describe('Portfolio (merged page)', () => {
  it('opens on the user’s own holdings, not the model book', async () => {
    render(<Portfolio />)
    // Tab bodies are code-split (PERF-13), so the first paint is the Suspense fallback and the
    // body resolves asynchronously — `findBy*` waits for it.
    expect(await screen.findByText('HOLDINGS BODY')).toBeInTheDocument()
    expect(screen.queryByText('MODEL PLAN BODY')).not.toBeInTheDocument()
  })

  it('has exactly one tab bar with the four views', () => {
    render(<Portfolio />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    expect(tabs.map((t) => t.textContent)).toEqual(
      ['My portfolio', 'Model plan', 'Look-through', 'Performance'])
  })

  it('switches views without rendering two at once', async () => {
    render(<Portfolio />)
    await screen.findByText('HOLDINGS BODY')
    fireEvent.click(screen.getByRole('tab', { name: 'Model plan' }))
    expect(await screen.findByText('MODEL PLAN BODY')).toBeInTheDocument()
    expect(screen.queryByText('HOLDINGS BODY')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Look-through' }))
    expect(await screen.findByText('XRAY BODY')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Performance' }))
    expect(await screen.findByText('HISTORY BODY')).toBeInTheDocument()
  })

  it('labels the model book as a model, not as your holdings', () => {
    render(<Portfolio />)
    fireEvent.click(screen.getByRole('tab', { name: 'Model plan' }))
    expect(screen.getByText(/a model, not your holdings/i)).toBeInTheDocument()
  })

  it('marks the active tab for assistive technology', () => {
    render(<Portfolio />)
    const active = screen.getByRole('tab', { name: 'My portfolio' })
    expect(active.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Model plan' }))
    expect(screen.getByRole('tab', { name: 'Model plan' }).getAttribute('aria-selected'))
      .toBe('true')
    expect(screen.getByRole('tab', { name: 'My portfolio' }).getAttribute('aria-selected'))
      .toBe('false')
  })
})
