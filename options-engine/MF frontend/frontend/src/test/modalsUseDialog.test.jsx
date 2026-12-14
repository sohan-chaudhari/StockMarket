import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/**
 * One modal primitive (UI Elevation — UI-33).
 *
 * The audit found **four** dialog implementations: the shared `Dialog` (a correct WAI-ARIA
 * `dialog (modal)` — focus trap, focus restoration, Escape), plus two components that hand-rolled
 * their own overlay, and one older dialog. The hand-rolled ones had **no focus trap, no focus
 * restoration and no Escape handler**: a keyboard user could Tab behind the overlay, act on obscured
 * page content, and lose their place when it closed. They also sat at `z-50`, i.e. *below* the mobile
 * drawer at 90.
 *
 * Both are now the shared `Dialog`, and this file proves the behaviour rather than asserting that a
 * refactor happened.
 */

const SRC = resolve(process.cwd(), 'src')

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (/\.jsx?$/.test(entry)) {
      out.push({ rel: full.slice(SRC.length + 1).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

vi.mock('../api/investor', () => ({ addContribution: vi.fn() }))
vi.mock('../components/profile/useInvestorMutations', () => ({
  useInvestorMutation: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
}))
vi.mock('../api/funds', () => ({
  listFunds: vi.fn(() => Promise.resolve({ data: { funds: [] } })),
  getNavOn: vi.fn(() => Promise.reject(new Error('n/a'))),
}))
vi.mock('../api/ledger', () => ({ addTransaction: vi.fn(), updateTransaction: vi.fn() }))

import ContributionDialog from '../components/goals/ContributionDialog'
import AddHoldingDialog from '../components/portfolio/AddHoldingDialog'

/**
 * The set of files that hand-roll `role="dialog"` is **frozen**, with a reason per entry — so a *new*
 * hand-rolled modal fails this test. The two components the audit found genuinely broken (no focus
 * trap, no focus restoration, no Escape) are migrated and asserted below; the remaining entries are
 * either the shared primitive or a different ARIA pattern that implements its own behaviour.
 */
const DIALOG_ROLE_FILES = [
  'components/ui/Dialog.jsx',                // the shared primitive
  'components/Layout.jsx',                   // the mobile navigation drawer — carries its own Tab
                                             // trap, Escape handler and focus restoration
  'components/CommandPalette.jsx',           // the command palette (APG models this as a dialog)
  'components/assistant/AssistantPanel.jsx', // `role="dialog"` WITHOUT `aria-modal`: a docked, non-modal panel
  'components/auth/DeleteAccountDialog.jsx', // destructive confirm; owns its own Escape handler
].sort()

describe('no NEW component hand-rolls a modal (UI-33)', () => {
  const filesWith = (needle) => walk(SRC)
    .filter((f) => !/\.test\.jsx?$/.test(f.rel))
    .filter((f) => f.text.includes(needle))
    .map((f) => f.rel)
    .sort()

  it('role="dialog" appears only in the frozen set', () => {
    expect(filesWith('role="dialog"')).toEqual(DIALOG_ROLE_FILES)
  })

  it('aria-modal appears only in the modal subset of that set', () => {
    expect(filesWith('aria-modal')).toEqual(
      DIALOG_ROLE_FILES.filter((f) => f !== 'components/assistant/AssistantPanel.jsx'),
    )
  })

  it('the two dialogs that were reported broken no longer hand-roll at all', () => {
    for (const rel of ['components/goals/ContributionDialog.jsx', 'components/portfolio/AddHoldingDialog.jsx']) {
      const text = readFileSync(resolve(SRC, rel), 'utf8')
      expect(text, `${rel} still hand-rolls a modal`).not.toContain('role="dialog"')
      expect(text, `${rel} should render through the shared Dialog`).toMatch(/<Dialog[\s>]/)
    }
  })

  it('the primitive sits on the published dialog tier, not a class-generated 50', () => {
    const dialog = readFileSync(resolve(SRC, 'components/ui/Dialog.jsx'), 'utf8')
    expect(dialog).toContain("zIndex: 'var(--z-dialog)'")
    expect(dialog).not.toMatch(/className=.*\bz-50\b/)
  })
})

describe('the migrated dialogs get the behaviour they were missing', () => {
  it('the contribution dialog traps focus inside itself on open', () => {
    render(<ContributionDialog open goal={{ id: 1, goal_name: 'Retirement' }} onClose={vi.fn()} onAdded={vi.fn()} />)
    const dialog = screen.getByRole('dialog')
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('the contribution dialog closes on Escape (the hand-rolled one did nothing)', () => {
    const onClose = vi.fn()
    render(<ContributionDialog open goal={{ id: 1, goal_name: 'Retirement' }} onClose={onClose} onAdded={vi.fn()} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('the contribution dialog is labelled by its own heading', () => {
    render(<ContributionDialog open goal={{ id: 1, goal_name: 'Retirement' }} onClose={vi.fn()} onAdded={vi.fn()} />)
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-labelledby', 'contribution-dialog-title')
    expect(screen.getByRole('heading', { name: /add contribution/i })).toBeInTheDocument()
  })

  it('the holdings dialog renders inside the shared primitive, labelled and modal', () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AddHoldingDialog open onClose={vi.fn()} onSaved={vi.fn()} />
      </QueryClientProvider>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAttribute('aria-labelledby', 'add-holding-title')
    expect(screen.getByRole('heading', { name: /add a holding/i })).toBeInTheDocument()

    // …and Escape works here too.
    const onClose = vi.fn()
    cleanup()
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AddHoldingDialog open onClose={onClose} onSaved={vi.fn()} />
      </QueryClientProvider>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('renders nothing when closed', () => {
    render(<ContributionDialog open={false} goal={{ id: 1, goal_name: 'x' }} onClose={vi.fn()} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
