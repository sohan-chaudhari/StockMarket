import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * UI primitive guards (CP-03 / CP-05 / CP-06 / CP-07 / IS-02 / IS-03 / VR-02).
 *
 * These pin the contract of the primitives that replaced ad-hoc implementations.
 * They are source-level on purpose: the behaviours they protect (an ARIA modal,
 * a single loading vocabulary, one error state, a keyboard-operable tablist) are
 * invisible to a build and were each confirmed missing by the audit.
 */

const read = (p) => readFileSync(resolve(process.cwd(), 'src', p), 'utf8')

describe('Dialog is a real WAI-ARIA modal (CP-06)', () => {
  const dialog = read('components/ui/Dialog.jsx')

  it('exposes role, aria-modal and a name', () => {
    expect(dialog).toContain('role="dialog"')
    expect(dialog).toContain('aria-modal="true"')
    expect(dialog).toMatch(/aria-labelledby|aria-label/)
  })

  it('traps Tab and restores focus on close', () => {
    expect(dialog).toContain("e.key !== 'Tab'")
    expect(dialog).toContain('shiftKey')
    expect(dialog).toMatch(/previousActive/)
    expect(dialog).toMatch(/target\.focus\(\)/)
  })

  it('locks body scroll and closes on Escape', () => {
    expect(dialog).toContain("document.body.style.overflow = 'hidden'")
    expect(dialog).toContain("e.key === 'Escape'")
  })

  it('uses the z-index scale rather than a magic number', () => {
    expect(dialog).toContain('var(--z-dialog)')
  })
})

describe('modals are rendered through Dialog, not bespoke overlays', () => {
  it('ConfirmModal delegates to Dialog', () => {
    const confirm = read('components/ui/ConfirmModal.jsx')
    expect(confirm).toContain("from './Dialog'")
    expect(confirm).toContain('<Dialog')
    // no second overlay implementation
    expect(confirm).not.toContain('position: \'fixed\'')
  })

  it('FullscreenPanel delegates to Dialog', () => {
    const full = read('features/analytics/FullscreenPanel.jsx')
    expect(full).toContain('<Dialog')
  })

  it('the delete-account overlay delegates to Dialog', () => {
    const header = read('features/market-context/GlobalMarketHeader.jsx')
    expect(header).toContain("import Dialog from '../../components/ui/Dialog'")
    expect(header).toContain('<Dialog')
  })
})

describe('one loading, one empty, one error vocabulary (CP-05 / IS-02 / IS-03)', () => {
  const states = read('components/ui/States.jsx')

  it('States exports Skeleton + EmptyState + ErrorState', () => {
    expect(states).toContain('export function Skeleton')
    expect(states).toContain('export function EmptyState')
    expect(states).toContain('export function ErrorState')
  })

  it('the skeleton is dimension-true (text / card / chart variants)', () => {
    expect(states).toContain("variant === 'chart'")
    expect(states).toContain("variant === 'card'")
  })

  it('empty is announced as status, error as alert with a retry', () => {
    expect(states).toContain('role="status"')
    expect(states).toContain('role="alert"')
    expect(states).toContain('onRetry')
  })

  it('LoadingSkeleton composes the shared Skeleton instead of its own keyframes', () => {
    const loading = read('features/analytics/LoadingSkeleton.jsx')
    expect(loading).toContain('from \'../../components/ui/States\'')
    // The history is documented in a comment that names the old keyframes, so
    // strip comments before asserting on real code.
    const code = loading.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('@keyframes')
  })

  it('error surfaces use ErrorState (boundary + dashboard banner)', () => {
    expect(read('features/analytics/SectionErrorBoundary.jsx')).toContain('ErrorState')
    expect(read('features/analytics/AnalyticsDashboard.jsx')).toContain('ErrorState')
  })
})

describe('Badge has semantic variants (CP-03)', () => {
  const badge = read('components/ui/Badge.jsx')

  it('declares a fixed variant palette', () => {
    expect(badge).toContain('const VARIANTS')
    for (const v of ['green', 'red', 'blue', 'amber', 'purple', 'default']) {
      expect(badge).toContain(`${v}:`)
    }
  })

  it('maps gain/loss onto the signal tokens', () => {
    expect(badge).toContain('var(--signal-bullish)')
    expect(badge).toContain('var(--signal-bearish)')
  })
})

describe('the tablist is keyboard operable (CP-07)', () => {
  const tabs = read('features/analytics/WorkspaceTabs.jsx')

  it('supports arrow keys and Home/End with roving tabindex', () => {
    expect(tabs).toContain("e.key === 'ArrowRight'")
    expect(tabs).toContain("e.key === 'ArrowLeft'")
    expect(tabs).toContain("e.key === 'Home'")
    expect(tabs).toContain("e.key === 'End'")
    expect(tabs).toMatch(/tabIndex=\{on \? 0 : -1\}/)
  })

  it('can label its panel via aria-controls', () => {
    expect(tabs).toContain('aria-controls')
  })
})
