import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/**
 * Dead-CSS proof (UI Elevation Phase 0; the removals landed in Phase 1 as UI-18).
 *
 * The audit found styling that is declared and never used. Removing it is only *safe* if it is
 * provably unreferenced, and "I grepped and found nothing" is not a proof a future commit can re-run.
 * This file does both halves:
 *
 *  1. **Before removal** the candidate must have zero references in `src/` (excluding its own
 *     definition, and excluding the test files themselves — which necessarily name the symbols they
 *     are looking for, and would otherwise always find a "reference" and prove nothing).
 *  2. **After removal** the selector must actually be gone from the stylesheet.
 *
 * The complement is asserted too: the classes that *are* live must still read as live, so a broken
 * scan cannot silently certify everything as dead.
 */

const SRC = resolve(process.cwd(), 'src')

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (/\.(jsx?|css)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

const FILES = walk(SRC)
// Test files name the very symbols being searched for, so they are excluded from the reference scan.
const SOURCES = FILES.map((file) => ({
  file,
  rel: relative(SRC, file).replace(/\\/g, '/'),
  text: readFileSync(file, 'utf8'),
})).filter((s) => !s.rel.startsWith('test/'))

const STYLESHEET = readFileSync(resolve(SRC, 'index.css'), 'utf8')
/** Comments mention the removed selectors (that is how the removal is documented), so strip them. */
const STYLESHEET_NO_COMMENTS = STYLESHEET.replace(/\/\*[\s\S]*?\*\//g, '')

/** Files (excluding the given ones) that contain `needle`. */
function references(needle, { excluding = [] } = {}) {
  return SOURCES
    .filter((s) => !excluding.includes(s.rel))
    .filter((s) => s.text.includes(needle))
    .map((s) => s.rel)
}

describe('the file walker is real (a guard on the guard)', () => {
  it('found the application sources', () => {
    expect(FILES.length).toBeGreaterThan(150)
    expect(SOURCES.some((s) => s.rel === 'pages/Dashboard.jsx')).toBe(true)
    expect(SOURCES.some((s) => s.rel === 'index.css')).toBe(true)
    expect(SOURCES.length).toBeGreaterThan(100)
  })
})

describe('dead CSS is provably unreferenced', () => {
  it.each([
    'className="skeleton"',
    'skeleton-text',
    'skeleton-block',
    'chart-spinner',
    'leverage-loader-pulse',
    'dashboard-container',
    // Phase 3 (UI-11 / UI-12 / UI-18): a second button system, a second card family, and four
    // typography/surface classes that nothing referenced.
    'btn-primary',
    'btn-ghost',
    'institutional-label',
    'institutional-value',
    'institutional-secondary',
    'glass-panel-elevated',
    'glass-panel-focused',
    'divider-h',
    'animate-slide-up',
    'bodyClassName="!p-0"',
  ])('%s is referenced nowhere outside index.css', (needle) => {
    expect(references(needle, { excluding: ['index.css'] })).toEqual([])
  })
})

describe('the Phase 1 removals actually landed (UI-18)', () => {
  it('App.css is deleted, not merely unimported', () => {
    expect(existsSync(resolve(SRC, 'App.css'))).toBe(false)
    expect(references('App.css')).toEqual([])
  })

  it.each([
    '.dashboard-container',
    '.skeleton {',
    '.skeleton-text',
    '.skeleton-block',
    '.chart-spinner',
    '.leverage-loader-pulse',
    '@keyframes shimmer',
    '@keyframes leveragePulse',
    // Phase 3 removals.
    '.btn-primary',
    '.btn-ghost',
    '.institutional-label',
    '.institutional-surface',
    '.glass-panel-elevated',
    '.glass-panel-focused',
    '.divider-h',
    '.animate-slide-up',
    '@keyframes slideUp',
  ])('%s is gone from index.css', (needle) => {
    expect(STYLESHEET_NO_COMMENTS.includes(needle)).toBe(false)
  })

  it('the padding utility that replaced `!p-0` is a real prop on Panel', () => {
    const panel = readFileSync(resolve(SRC, 'components/ui/Panel.jsx'), 'utf8')
    expect(panel).toContain('bodyFlush')
    expect(panel).toContain('bodyFlush = false')
  })

  it('the loader CSS that is still used was NOT removed with it', () => {
    // `.leverage-loader` and `.leverage-page-loader` are live; only the *pulse* variant was dead.
    expect(STYLESHEET_NO_COMMENTS.includes('.leverage-loader {')).toBe(true)
    expect(STYLESHEET_NO_COMMENTS.includes('.leverage-page-loader')).toBe(true)
  })
})

describe('the components that ARE live stay referenced', () => {
  // If one of these ever reads as unreferenced, the walker or the search has broken, and every
  // "dead" verdict in this file would be untrustworthy.
  it.each(['input-glass', 'glassy', 'matrix-table', 'back-button', 'leverage-loader', 'assistant-panel'])(
    '%s is still used by at least one module',
    (needle) => {
      expect(references(needle, { excluding: ['index.css'] }).length).toBeGreaterThan(0)
    },
  )
})
