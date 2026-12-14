import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

/**
 * Shell-structure guard (UI Elevation Phase 0; extended in Phase 2 for the layout families).
 *
 * This environment has no browser, so there is no screenshot to diff. The next best thing — and for
 * *structural* work the more precise one — is to assert the shell's composition directly.
 *
 * **Phase 2 changed what is asserted here, deliberately and in the same commit.** The content boundary
 * used to be an inline `maxWidth: 1480px` on `<main>`; it is now a **named layout family** supplied by
 * a class, so `toHaveStyle({ maxWidth })` would no longer mean anything (jsdom does not apply the
 * stylesheet). The assertions below therefore pin the *family*, which is the new contract — and they
 * fail if a route is mapped to the wrong family, which is the regression that matters.
 */

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'audit@leverage.test' }, logout: vi.fn() }),
}))
vi.mock('../components/assistant/AssistantLauncher', () => ({ default: () => null }))
vi.mock('../components/auth/DeleteAccountDialog', () => ({ default: () => null }))
vi.mock('../components/CommandPalette', () => ({
  default: () => null,
  PAGE_JUMPS: [
    { group: 'Screen', to: '/screener', label: 'Screener', icon: null, description: 'Find funds' },
    { group: 'Plan', to: '/portfolio', label: 'Portfolio', icon: null, description: 'Your book' },
  ],
}))

import Layout from '../components/Layout'

function renderShell(path, ui = <div>content</div>) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Layout>{ui}</Layout>
    </MemoryRouter>,
  )
}

const main = () => document.querySelector('main')
const footer = () => document.querySelector('footer')

describe('the shell owns the content boundary, by named family (UI-05)', () => {
  it('renders exactly one <main>, and it carries a page class', () => {
    renderShell('/compare')
    expect(document.querySelectorAll('main')).toHaveLength(1)
    expect(main().classList.contains('page')).toBe(true)
  })

  it.each([
    ['/compare', 'analytical'],
    ['/dashboard', 'analytical'],
    ['/funds/119539', 'analytical'],
    ['/portfolio', 'analytical'],
    ['/screener', 'workspace'],
    ['/methodology', 'prose'],
    ['/system-health', 'utility'],
  ])('%s is served by the %s family', (path, family) => {
    const { unmount } = renderShell(path)
    expect(main().classList.contains(`page--${family}`)).toBe(true)
    // Exactly one family modifier, or the ordering of two would be undecidable.
    const modifiers = [...main().classList].filter((c) => c.startsWith('page--'))
    expect(modifiers).toEqual([`page--${family}`])
    unmount()
  })

  it('a page must not add its own page-level width (the nine-width problem)', () => {
    // The shell's children are the page's own markup. If a page adds `mx-auto max-w-*` at its root
    // there are two competing boundaries again — which is exactly what UI-05 removed.
    renderShell('/compare')
    const child = main().firstElementChild
    expect(child.className).not.toMatch(/max-w-\[?\d/)
  })
})

describe('the footer aligns with the content boundary (UI-29)', () => {
  it('takes the same family modifier as <main>', () => {
    renderShell('/compare')
    expect(footer()).not.toBeNull()
    expect(footer().classList.contains('page-footer')).toBe(true)
    expect(footer().classList.contains('page--analytical')).toBe(true)
  })

  it('follows a non-default family too', () => {
    renderShell('/methodology')
    expect(footer().classList.contains('page--prose')).toBe(true)
  })

  it('is suppressed on the full-height screener route only', () => {
    const { unmount } = renderShell('/screener')
    expect(footer()).toBeNull()
    unmount()

    renderShell('/compare')
    expect(footer()).not.toBeNull()
  })

  it('no longer hard-codes a width that disagrees with the page (was 1400 inside 1480)', () => {
    renderShell('/compare')
    expect(footer().style.maxWidth).toBe('')
  })
})

describe('the shell chrome is unchanged', () => {
  it('renders the sticky 70px header', () => {
    renderShell('/compare')
    const nav = document.querySelector('nav')
    expect(nav).not.toBeNull()
    expect(nav).toHaveStyle({ height: '70px', position: 'sticky' })
  })

  it('renders the children inside <main>', () => {
    renderShell('/compare')
    expect(screen.getByText('content')).toBeInTheDocument()
    expect(main().contains(screen.getByText('content'))).toBe(true)
  })
})

describe('navigation affordances follow the route, not the page', () => {
  it('shows the contextual back button on an inner route', () => {
    renderShell('/compare')
    expect(screen.getByRole('button', { name: /go back/i })).toBeInTheDocument()
  })

  it('suppresses it on the dashboard (there is nothing to go back to)', () => {
    renderShell('/dashboard')
    expect(screen.queryByRole('button', { name: /go back/i })).toBeNull()
  })

  it('suppresses it where the page carries its own breadcrumbs (UI-16)', () => {
    // Fund Detail and AMC render Breadcrumbs; giving them a contextual back button too meant two
    // competing navigation controls for one page.
    for (const path of ['/funds/119539', '/amc/HDFC']) {
      const { unmount } = renderShell(path)
      expect(screen.queryByRole('button', { name: /go back/i }), path).toBeNull()
      unmount()
    }
  })

  it('still shows it on a page that has neither breadcrumbs nor its own parent link', () => {
    for (const path of ['/screener', '/portfolio', '/methodology']) {
      const { unmount } = renderShell(path)
      expect(screen.getByRole('button', { name: /go back/i }), path).toBeInTheDocument()
      unmount()
    }
  })
})
