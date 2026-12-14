import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The cascade invariant (UI Elevation Phase 1, UI-02).
 *
 * This is the guard for the highest-value finding of the audit. Tailwind emits its output at the
 * position of its directive, and every component class in `index.css` is *unlayered* custom CSS — so
 * for as long as `@tailwind utilities` sat at the top, the utilities were emitted **before** every
 * component class, and at equal specificity the later rule won.
 *
 * The visible consequence was that `pl-9` / `pr-9` / `w-[240px]` layered on `.input-glass` were dead
 * code that looked alive, which put the Login and comparison-search icons on top of the first
 * character typed into the field.
 *
 * The fix moves the directive to the end of the sheet. This test fails if it ever migrates back —
 * the same discipline the repository used when `react/jsx-no-undef` was added *and then proved* to
 * catch its bug by removing the import again.
 */

const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

/** The real directive — not the mentions of it in the explanatory comments. */
const utilitiesIndex = CSS.lastIndexOf('@tailwind utilities')

describe('the sheet is readable (a guard on the guard)', () => {
  it('read the stylesheet and found the directive', () => {
    expect(CSS.length).toBeGreaterThan(10_000)
    expect(utilitiesIndex).toBeGreaterThan(0)
  })
})

describe('@tailwind utilities is last, so a utility beats a component class', () => {
  it('declares each Tailwind directive exactly once', () => {
    // Anchored to the start of a line: the explanatory comments mention the directives by name, so a
    // bare substring count would report false duplicates.
    for (const directive of ['base', 'components', 'utilities']) {
      const found = CSS.match(new RegExp(`^@tailwind ${directive};`, 'gm')) || []
      expect(found, `@tailwind ${directive} should be declared exactly once`).toHaveLength(1)
    }
  })

  it('nothing but whitespace follows the utilities directive', () => {
    const tail = CSS.slice(utilitiesIndex + '@tailwind utilities'.length).replace(/[\s;]/g, '')
    expect(tail).toBe('')
  })

  it('the base and components directives precede it', () => {
    expect(CSS.indexOf('@tailwind base')).toBeLessThan(utilitiesIndex)
    expect(CSS.indexOf('@tailwind components')).toBeLessThan(utilitiesIndex)
  })

  it.each([
    '.input-glass',
    '.input-glass--search',
    '.glassy',
    '.matrix-table',
    '.back-button',
    '.btn-primary',
    '.badge',
    '.assistant-panel',
    '.screener-rail',
  ])('%s is declared before the utilities directive', (selector) => {
    const at = CSS.lastIndexOf(selector)
    // `lastIndexOf` returns -1 for a selector that does not exist, and -1 < utilitiesIndex would
    // make this assertion pass vacuously — so the selector must also be *found*.
    expect(at, `${selector} is not declared in the sheet at all`).toBeGreaterThan(0)
    expect(at, `${selector} is not declared before @tailwind utilities`).toBeLessThan(utilitiesIndex)
  })

  it('states the rule in the sheet itself, so the next editor sees it', () => {
    expect(CSS).toMatch(/new component CSS goes ABOVE this line/i)
  })
})
