import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * One scroll region per axis (UI Elevation Phase 5 — UI-21).
 *
 * Why this is a source-level guard: the question is about *layout arithmetic*, and jsdom has no layout
 * engine, so a rendered test cannot decide it. The arithmetic is nevertheless deterministic, and the
 * live measurement could not be taken headlessly (the app's boot refresh rotates a single-use token
 * and React StrictMode double-invokes the effect, so the session is revoked mid-boot — diagnosed and
 * reported separately). Asserting the invariant in the source is the honest alternative to claiming a
 * measurement that was not taken.
 *
 * What the bug actually was: the screener deliberately pinned its own height so only the results card
 * scrolls, but it measured that height from the top of the shell — and the contextual back button adds
 * ~30px above it — so the DOCUMENT ended up ~28px taller than the viewport and *both* the page and the
 * results card scrolled. The shell now owns the boundary and refuses to scroll at lg+.
 */

const SRC = resolve(process.cwd(), 'src')
const CSS = readFileSync(resolve(SRC, 'index.css'), 'utf8')
const SCREENER = readFileSync(resolve(SRC, 'pages/Screener.jsx'), 'utf8')

describe('the workspace family owns the one scroll region (UI-21)', () => {
  it('constrains <main> at lg and refuses to scroll the page', () => {
    const block = /@media \(min-width: 1024px\) \{\s*\.page--workspace \{[^}]*\}/.exec(CSS)
    expect(block, 'there is no lg rule for .page--workspace').not.toBeNull()
    expect(block[0]).toContain('height: calc(100vh - 70px)')
    expect(block[0]).toContain('overflow: hidden')
  })

  it('the header height it subtracts is the real header height', () => {
    // 70px is `Layout`'s nav height. If that changes, this guard is what notices.
    const layout = readFileSync(resolve(SRC, 'components/Layout.jsx'), 'utf8')
    expect(layout).toContain("height: '70px'")
  })

  it('the screener fills the boundary instead of guessing its own height', () => {
    expect(SCREENER).toContain('lg:h-full')
    // The 200px magic number had to be kept in step with the 70px header by hand.
    expect(SCREENER).not.toContain('calc(100vh-200px)')
  })

  it('the reasoning is written down where the next editor will see it', () => {
    expect(CSS).toMatch(/owns the ONE scroll region/i)
  })

  it('the workspace family is the only route allowed a capped-page exception', () => {
    // `/screener` is the single workspace route; everything else is analytical/prose/utility.
    const layout = readFileSync(resolve(SRC, 'components/Layout.jsx'), 'utf8')
    const families = [...layout.matchAll(/\['([^']+)', '(\w+)'\]/g)].map((m) => [m[1], m[2]])
    expect(families).toEqual([
      ['/screener', 'workspace'],
      ['/methodology', 'prose'],
      ['/system-health', 'utility'],
    ])
  })
})
