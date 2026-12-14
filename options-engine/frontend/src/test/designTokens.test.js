import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * The protected visual foundation, pinned (P0-03, Wave 1).
 *
 * Adapted for Options Intelligence from the Mutual Fund reference's
 * `src/test/designTokens.test.js` — not copied: the token NAMES here are
 * Options' own (`--instrument-call/-put`, `--signal-*`, `--elevation-*`), and the
 * values are the ones this project actually ships.
 *
 * Why pin literals rather than assert relationships: a design system drifts one
 * plausible-looking value at a time, and every one of those edits looks fine in
 * isolation. Stage 2A corrected three of them (muted text, positive, negative);
 * without a guard, the next session can silently undo that. Any change to these
 * values now fails this test and has to be justified in the commit that moves
 * them — which is the whole point.
 *
 * What is deliberately NOT pinned:
 *  - `--signal-warn` / `--color-warning` are pinned, but the *usages* are not:
 *    the amber family still doubles as put-identity in places (DS-01 follow-up).
 *  - Tailwind's own config: Options' `tailwind.config.js` carries no brand scale,
 *    so there is nothing to pin there.
 */

// `import.meta.url` is not a `file:` URL under vitest, so the stylesheet is
// anchored to the project root (the `frontend/` directory, where `npm test`
// runs). The "guard on the guard" assertion below fails loudly if this ever
// resolves to the wrong place rather than letting every comparison pass
// vacuously against an empty string.
const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

/** Read a `--custom-property` value out of the `:root` block. */
function cssVar(name) {
  const match = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(CSS)
  return match ? match[1].trim() : null
}

/** Every module under `src/`, for the custom-property scan (which must see JSX). */
function readModules(dir = resolve(process.cwd(), 'src'), out = []) {
  const root = resolve(process.cwd(), 'src')
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      readModules(full, out)
    } else if (/\.(jsx?|css)$/.test(entry) && !/\.test\.jsx?$/.test(entry)) {
      // Test files are excluded: they necessarily quote the property names being
      // checked, so scanning them would make the guard fail on itself.
      out.push({ rel: full.slice(root.length + 1).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

/** The foundation, aligned to the Mutual Fund reference in Wave 1 (DS-01/04/05/07). */
const PROTECTED_CSS_VARS = {
  // Neutral dark surfaces (DS-01) — was the blue-black navy stack.
  'bg-color': '#0A0A0A',
  'color-bg-deeper': '#0A0A0A',
  'color-bg-primary': '#131313',
  'color-bg-secondary': '#1A1A1A',
  'color-bg-elevated': '#1A1A1A',
  'color-bg-focused': '#1A1A1A',

  // Borders.
  'border-color': 'rgba(148, 163, 184, 0.08)',
  'color-border': 'rgba(148, 163, 184, 0.08)',
  'color-border-light': 'rgba(148, 163, 184, 0.04)',

  // Text — DS-02 fixed the inversion; these must not drift back.
  'text-main': '#E5E7EB',
  'text-secondary': '#94A3B8',
  'text-muted': '#8A9CB5',
  'color-text-primary': '#E5E7EB',
  'color-text-secondary': '#94A3B8',

  // Brand + semantic (DS-01/DS-03).
  'color-accent': '#4A7FB3',
  'color-accent-blue': '#7BA8D0',
  'color-positive': '#5CD68A',
  'color-negative': '#E89191',
  'color-warning': '#C9B473',
  'color-green': '#5CD68A',
  'color-red': '#E89191',
  'color-purple': '#8FA6C4',

  // Signal direction — the only gain/loss vocabulary allowed in components.
  'signal-bullish': '#5CD68A',
  'signal-bearish': '#E89191',
  'signal-neutral': '#8A9CB5',
  'signal-warn': '#C9B473',

  // Instrument identity (D-02). Deliberately NOT the reference palette: a call
  // is teal and a put is orange regardless of that contract's own direction.
  'instrument-call': '#4FD1C5',
  'instrument-put': '#DD6B20',

  // Fonts (DS-04).
  'font-heading': "'Inter', sans-serif",
  'font-body': "'Inter', sans-serif",
  'font-mono': "'Space Grotesk', monospace",
  'font-brand': "'Playfair Display', serif",

  // Type scale (DS-05).
  'type-hero': '1.85rem',
  'type-metric': '1.05rem',
  'type-body': '0.875rem',
  'type-label': '0.6875rem',
  'type-micro': '0.625rem',

  // Radius / spacing / surface metrics (DS-07).
  'radius-sm': '8px',
  'radius-md': '12px',
  'radius-lg': '16px',
  'radius-pill': '999px',
  'space-5': '20px',
  'space-6': '24px',
  'field-height': '36px',
  'content-max': '1480px',

  // Layering (DS-07) — one tier per purpose.
  'z-table-sticky': '10',
  'z-nav': '50',
  'z-header-menu': '60',
  'z-drawer': '90',
  'z-dialog': '100',
  'z-toast': '120',
}

describe('the protected visual foundation is unchanged', () => {
  it('every protected CSS variable still has its declared value', () => {
    const drifted = Object.entries(PROTECTED_CSS_VARS)
      .map(([name, expected]) => [name, expected, cssVar(name)])
      .filter(([, expected, actual]) => actual !== expected)
      .map(([name, expected, actual]) => `--${name}: ${actual} (expected ${expected})`)
    expect(drifted).toEqual([])
  })

  it('the custom-property reader actually reads the file (a guard on the guard)', () => {
    // Without this, a typo in every variable name would make the loop above
    // vacuously pass.
    expect(cssVar('color-accent')).toBe('#4A7FB3')
    expect(cssVar('not-a-real-variable')).toBeNull()
    expect(CSS.length).toBeGreaterThan(10_000)
  })

  it('the removed duplicate muted token stays removed', () => {
    // Stage 2A (DS-02) deleted `--text-muted-alt`, which held the dimmer value
    // while `--text-muted` held the brighter one — i.e. "muted" meant two things.
    expect(cssVar('text-muted-alt')).toBeNull()
  })

  it('no stylesheet rule or module reads an undefined custom property', () => {
    // A token can be *defined* from JSX (an inline `style={{ '--x': … }}`), so
    // those count as definitions too. This catches the class of bug where a
    // component asks for `var(--color-text-muted)` and silently inherits.
    const defined = new Set([...CSS.matchAll(/--([a-z0-9-]+)\s*:/gi)].map((m) => m[1]))
    const used = new Set()

    // Strip comments first: documentation legitimately writes `var(--token)` as an
    // example, which is not a usage.
    const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

    for (const { text } of readModules()) {
      const code = stripComments(text)
      for (const m of code.matchAll(/var\(--([a-z0-9-]+)/gi)) used.add(m[1])
      for (const m of code.matchAll(/['"]--([a-z0-9-]+)['"]\s*:/gi)) defined.add(m[1])
    }

    expect([...used].filter((name) => !defined.has(name))).toEqual([])
  })

  it('found the modules it is scanning (a guard on the guard)', () => {
    const modules = readModules()
    expect(modules.length).toBeGreaterThan(60)
    expect(modules.some((m) => m.rel === 'App.jsx')).toBe(true)
  })
})
