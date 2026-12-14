import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * The declared scales are now TRUE, and the layering has an order (UI Elevation Phase 5).
 *
 * Two of the audit's findings were "a token scale exists and nothing obeys it":
 *
 *  · **UI-26/27 — spacing and radius.** The declared spacing scale skipped **20px**, but the
 *    components use Tailwind's utilities, where `p-5` *is* 20px — so the token scale was aspirational
 *    and unused. And the radius tokens are a step out of step with the class names they stand beside
 *    (`--radius-md` is 12px, which is `rounded-xl`). Both are now stated explicitly and asserted, so a
 *    future reader cannot "fix" a component to the wrong step.
 *
 *  · **UI-13 — the type-size zoo.** The audit measured **~20** distinct ad-hoc sizes; the true count
 *    was **37**. They are collapsed to a role set with sub-pixel deltas (see the mapping in the
 *    Phase 5 commit), and this guard stops the zoo growing back — including *near*-duplicates, which
 *    are what made the original drift invisible.
 *
 *  · **UI-10 — layering.** Thirteen ad-hoc values with three overlays colliding at 50.
 */

const SRC = resolve(process.cwd(), 'src')
const CSS = readFileSync(resolve(SRC, 'index.css'), 'utf8')

function cssVar(name) {
  const m = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(CSS)
  return m ? m[1].trim() : null
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (/\.(jsx?)$/.test(entry)) {
      out.push({ rel: full.slice(SRC.length + 1).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

const MODULES = walk(SRC)

describe('the layering scale has an order, not just values (UI-10)', () => {
  const TIERS = [
    'z-table-sticky', 'z-panel', 'z-sticky-section', 'z-sticky-action', 'z-nav', 'z-header-menu',
    'z-launcher', 'z-drawer', 'z-assistant', 'z-dialog', 'z-toast', 'z-page-loader',
  ]

  it('every tier is declared and they are strictly increasing', () => {
    const values = TIERS.map((t) => Number(cssVar(t)))
    expect(values.every((v) => Number.isFinite(v)), `undefined tier among ${TIERS.join(', ')}`).toBe(true)
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i], `${TIERS[i]} (${values[i]}) must sit above ${TIERS[i - 1]} (${values[i - 1]})`)
        .toBeGreaterThan(values[i - 1])
    }
  })

  it('a dialog sits ABOVE the nav and above content-level overlays', () => {
    // The collision the audit found: the dialog, the combobox dropdown and the column picker were all
    // at 50 — so a dialog could render *under* an open dropdown.
    expect(Number(cssVar('z-dialog'))).toBeGreaterThan(Number(cssVar('z-nav')))
    expect(Number(cssVar('z-dialog'))).toBeGreaterThan(Number(cssVar('z-panel')))
  })

  it('the assistant sits above the mobile drawer (it used to be the other way round)', () => {
    expect(Number(cssVar('z-assistant'))).toBeGreaterThan(Number(cssVar('z-drawer')))
  })

  it('the full-page loader is above everything', () => {
    const loader = Number(cssVar('z-page-loader'))
    for (const t of TIERS.filter((x) => x !== 'z-page-loader')) {
      expect(loader).toBeGreaterThan(Number(cssVar(t)))
    }
  })

  it('the application chrome uses the tokens, not raw numbers', () => {
    // `zIndex: 50` and friends in JSX are what let the scale drift in the first place. A *computed*
    // expression (PercentileStrip stacks N dots with `20 - i`) is a stacking order within one element,
    // not a tier — so this forbids bare literals, which is exactly the mistake it is guarding against.
    const offenders = []
    for (const { rel, text } of MODULES) {
      if (/\.test\.jsx?$/.test(rel)) continue
      for (const m of text.matchAll(/zIndex:\s*(\d+)\s*[,}]/g)) offenders.push(`${rel}: zIndex: ${m[1]}`)
    }
    expect(offenders).toEqual([])
  })
})

describe('the spacing and radius scales are the ones actually in use (UI-26 / UI-27)', () => {
  it('the spacing scale is Tailwind\'s default scale — including the 20px step it used to skip', () => {
    const expected = [4, 8, 12, 16, 20, 24, 32, 40, 48]
    const actual = expected.map((_, i) => Number.parseInt(cssVar(`space-${i + 1}`), 10))
    expect(actual).toEqual(expected)
  })

  it('every spacing step is a multiple of 4px (so nothing lands off-grid)', () => {
    for (let i = 1; i <= 9; i += 1) {
      expect(Number.parseInt(cssVar(`space-${i}`), 10) % 4, `--space-${i}`).toBe(0)
    }
  })

  it('the radius tokens map to the Tailwind classes used beside them', () => {
    // `--radius-md` is 12px, which is `rounded-xl` — one step away from what its name suggests. The
    // mapping is written down and asserted so a component cannot be "corrected" to the wrong step.
    expect(cssVar('radius-sm')).toBe('8px') // rounded-lg  · controls
    expect(cssVar('radius-md')).toBe('12px') // rounded-xl · surfaces
    expect(cssVar('radius-lg')).toBe('16px') // rounded-2xl · the auth card
    expect(cssVar('radius-pill')).toBe('999px')
  })
})

describe('the type scale does not drift back into a zoo (UI-13)', () => {
  const sizes = (() => {
    const found = []
    for (const { text } of MODULES) {
      for (const m of text.matchAll(/text-\[([0-9.]+)rem\]/g)) found.push(Number(m[1]))
    }
    return [...new Set(found)].sort((a, b) => a - b)
  })()

  it('uses a bounded role set, not ~20 arbitrary values (it was 37)', () => {
    expect(sizes.length, `distinct sizes: ${sizes.join(', ')}`).toBeLessThanOrEqual(15)
  })

  it('has no near-duplicate sizes — the drift that made the zoo invisible', () => {
    // 0.7 vs 0.72 vs 0.74 vs 0.75 vs 0.76 vs 0.775 vs 0.78 was the original problem: deltas far too
    // small to see individually, and far too many to call a scale. Nothing may now sit within 0.04rem
    // (0.64px) of a neighbour.
    for (let i = 1; i < sizes.length; i += 1) {
      const gap = sizes[i] - sizes[i - 1]
      expect(gap, `${sizes[i - 1]}rem and ${sizes[i]}rem are indistinguishable`).toBeGreaterThanOrEqual(0.04)
    }
  })

  it('the scan is real (a guard on the guard)', () => {
    expect(MODULES.length).toBeGreaterThan(150)
    expect(sizes.length).toBeGreaterThanOrEqual(8)
  })
})
