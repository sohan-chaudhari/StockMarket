import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Dead-CSS guard (DS-09 / VR-02).
 *
 * Wave 7 removed 53 unreferenced rule blocks (index.css 1063 → 702 lines). The
 * audit's F-10 was the opposite problem: ~50 dead classes *including* the entire
 * `.matrix-table` and `.tab-btn` systems, while tables and tabs were re-implemented
 * inline. Dead CSS is how a stylesheet stops describing the product, so the removal
 * is pinned here: a class that nothing references fails this test.
 *
 * Anything genuinely intentional (a utility with no current consumer yet) must be
 * listed in ALLOWED with a reason — that keeps the backlog visible instead of
 * letting it grow silently.
 */

const SRC = resolve(process.cwd(), 'src')
const CSS = readFileSync(join(SRC, 'index.css'), 'utf8')
const CSS_NO_COMMENTS = CSS.replace(/\/\*[\s\S]*?\*\//g, '')

/** Utilities kept on purpose (documented, not accidental). */
const ALLOWED = new Map([
  ['sr-only', 'screen-reader utility used by DataTable <caption> and PageHeader'],
  ['sr-only-focusable', 'pairs with .skip-link; kept for future sr-only links'],
  ['page--prose', 'published page family, no consumer yet'],
  ['page--utility', 'published page family, no consumer yet'],
  ['page--workspace', 'published page family, no consumer yet'],
  ['label-xs', 'type role published for future use'],
  ['label-md', 'type role published for future use'],
  ['val-md', 'value role published for future use'],
  ['val-sm', 'value role published for future use'],
  ['is-interactive', 'IS-01 state utility; consumed by components as they migrate off inline styles'],
  ['is-selected', 'IS-01 selected-state utility, same' ],
  ['is-disabled', 'IS-01 disabled-state utility, same'],
])

function collectSources(dir = SRC, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      collectSources(full, out)
    } else if (/\.(jsx?|html)$/.test(entry) && !/\.test\.jsx?$/.test(entry)) {
      out.push(readFileSync(full, 'utf8'))
    }
  }
  return out
}

const SOURCE_TEXT = collectSources().join('\n')

function definedClasses() {
  const classes = new Set()
  // Skip url(...) contents — the Google Fonts URL contains `fonts.googleapis.com`,
  // which the naive `.com` match would otherwise read as a class.
  const withoutUrls = CSS_NO_COMMENTS.replace(/url\([^)]*\)/g, '')
  for (const m of withoutUrls.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) classes.add(m[1])
  return classes
}

describe('the stylesheet describes what the app actually uses', () => {
  it('has no dead class selectors beyond the documented allowlist', () => {
    const dead = [...definedClasses()].filter((cls) => {
      if (ALLOWED.has(cls)) return false
      return !new RegExp(`(?<![a-zA-Z0-9_-])${cls}(?![a-zA-Z0-9_-])`).test(SOURCE_TEXT)
    })
    expect(dead.sort()).toEqual([])
  })

  it('the allowlist itself is still needed (no stale entries)', () => {
    const defined = definedClasses()
    const stale = [...ALLOWED.keys()].filter((cls) => !defined.has(cls))
    expect(stale).toEqual([])
  })

  it('removed systems stay removed (F-10)', () => {
    for (const gone of ['matrix-table', 'tab-btn', 'main-grid', 'top-stats', 'brand-badge', 'layer-grid', 'alpha-panel']) {
      expect(definedClasses().has(gone), `${gone} came back`).toBe(false)
    }
  })

  it('the stylesheet kept the rules that ARE used', () => {
    const defined = definedClasses()
    for (const kept of ['glass-panel', 'badge', 'tab-strip', 'label-sm', 'val-lg', 'skip-link', 'dash-grid', 'page']) {
      expect(defined.has(kept), `${kept} was removed but is still referenced`).toBe(true)
    }
  })

  it('is smaller than the pre-DS-09 stylesheet (a guard on the guard)', () => {
    // 1063 lines before the removal. The point of this guard is to catch a
    // framework's worth of unused CSS coming back, not to pin an exact size — the
    // real check is the dead-class test above, which verifies every defined class
    // is referenced somewhere in the app.
    // 2026-10-30: 845 lines after the live-site audit added the auth shell, the
    // phone header rules and the accent/type token steps (all reachable code).
    expect(CSS.split('\n').length).toBeLessThan(900)
    expect(CSS).toContain('@tailwind utilities')
  })
})
