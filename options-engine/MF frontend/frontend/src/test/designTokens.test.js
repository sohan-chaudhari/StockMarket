import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { theme } from '../lib/theme'

/**
 * The protected visual foundation, pinned (UI Elevation Phase 0).
 *
 * The UI programme is allowed to change *composition* — widths, spacing, arrangement, component
 * consistency — but the brief protects the **palette, background, font families and type scale**.
 * "Protected" has to be enforceable or it is only an intention, and this environment has no browser
 * with which to diff screenshots. So the foundation is pinned here as literal values, and any phase
 * that moves one of them fails this test and must justify the change in its commit.
 *
 * Scope note — what is deliberately NOT pinned:
 *  - `--text-muted-alt` / `theme.text.muted`. **UI-01 (approved)** lightens this token so muted text
 *    clears WCAG AA 4.5:1 on every surface including the soft success/error fills. It is governed by
 *    `contrast.test.js`, which measures it, rather than pinned to a literal here.
 *  - `tailwind.config.js`'s `brand` scale is intentionally excluded: it is a second, unused colour
 *    scale (UI-06), and pinning it would enshrine the duplication this programme exists to remove.
 */

// `import.meta.url` is not a `file:` URL under vitest, so the stylesheet is anchored to the project
// root (the `frontend/` directory, where `vite.config.js` and `npm test` run from). The "guard on the
// guard" assertion below fails loudly if this ever resolves to the wrong place, rather than letting
// every comparison pass vacuously against an empty string.
const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

/** Read a `--custom-property` value out of the `:root` block. */
function cssVar(name) {
  const match = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(CSS)
  return match ? match[1].trim() : null
}

/** Every module under `src/`, for the custom-property scan (which must see JSX, not only CSS). */
function readModules(dir = resolve(process.cwd(), 'src'), out = []) {
  const root = resolve(process.cwd(), 'src')
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      readModules(full, out)
    } else if (/\.(jsx?|css)$/.test(entry) && !/\.test\.jsx?$/.test(entry)) {
      // Test files are excluded: they necessarily quote the very property names being checked (the
      // comment above this guard does), so scanning them would make the guard fail on itself.
      out.push({ rel: full.slice(root.length + 1).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

/** Every value below is the foundation the brief protects. */
const PROTECTED_CSS_VARS = {
  // Backgrounds — the dark institutional surfaces.
  'color-bg-deeper': '#0A0A0A',
  'color-bg-primary': '#131313',
  'color-bg-secondary': '#1A1A1A',
  'color-bg-elevated': '#1A1A1A',
  'bg-color': '#0A0A0A',

  // Text — UI-06 un-inverted these: `muted` is now the DIMMER token, in both systems.
  'text-main': '#E5E7EB',
  'text-secondary': '#94A3B8',
  'text-muted': '#8A9CB5',
  'color-text-primary': '#E5E7EB',
  'color-text-secondary': '#94A3B8',
  'text-primary-alt': '#E2E8F0',

  // Brand + semantic palette.
  'color-accent': '#4A7FB3',
  'color-accent-blue': '#7BA8D0',
  'color-positive': '#5CD68A',
  'color-negative': '#E89191',
  'color-warning': '#C9B473',
  'color-green': '#5CD68A',
  'color-red': '#E89191',
  'color-blue': '#4A7FB3',
  'color-purple': '#8FA6C4',
  'color-amber': '#C9B473',

  // Font families.
  'font-heading': "'Inter', sans-serif",
  'font-body': "'Inter', sans-serif",
  'font-brand': "'Playfair Display', serif",

  // Type scale — the five declared sizes.
  'type-hero': '1.85rem',
  'type-metric': '1.05rem',
  'type-body': '0.875rem',
  'type-label': '0.6875rem',
  'type-micro': '0.625rem',

  // Radius + spacing scale.
  'radius-sm': '8px',
  'radius-md': '12px',
  'radius-lg': '16px',
  'radius-pill': '999px',
  // Spacing scale (UI-26) — aligned to the Tailwind utilities actually in use, so `--space-5` is
  // 20px, exactly like `p-5`.
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '20px',
  'space-6': '24px',
  'space-7': '32px',
  'space-8': '40px',
  'space-9': '48px',

  // The layering scale (UI-10).
  'z-table-sticky': '10',
  'z-panel': '20',
  'z-sticky-section': '30',
  'z-sticky-action': '40',
  'z-nav': '50',
  'z-header-menu': '60',
  'z-launcher': '80',
  'z-drawer': '90',
  'z-assistant': '95',
  'z-dialog': '100',
  'z-toast': '120',
  'z-page-loader': '200',

  // Page families (UI-05) — the shell's content boundaries.
  'content-max': '1480px',
  'content-prose': '980px',
  'content-utility': '900px',

  // The single icon-bearing field padding (UI-17) — was three different numbers.
  'field-pad-icon': '2.25rem',
  // Measured field height (UI-12/UI-17): an input rendered 39.61px beside a 36px button.
  'field-height': '36px',

  // The auth surface (UI-15). The *value* is unchanged; it is pinned so it cannot drift.
  'color-bg-auth': '#050505',
}

/** The JS token mirror that charts and inline styles read from. */
const PROTECTED_JS_TOKENS = {
  'background.primary': theme.background.primary,
  'background.secondary': theme.background.secondary,
  'background.card': theme.background.card,
  'background.elevated': theme.background.elevated,
  'text.primary': theme.text.primary,
  'text.secondary': theme.text.secondary,
  'accent.base': theme.accent.base,
  'accent.light': theme.accent.light,
  'positive.base': theme.positive.base,
  'negative.base': theme.negative.base,
  'warning.base': theme.warning.base,
  'purple.base': theme.purple.base,
}

const EXPECTED_JS_TOKENS = {
  'background.primary': '#0A0A0A',
  'background.secondary': '#131313',
  'background.card': '#131313',
  'background.elevated': '#1A1A1A',
  'text.primary': '#E5E7EB',
  'text.secondary': '#94A3B8',
  'accent.base': '#4A7FB3',
  'accent.light': '#7BA8D0',
  'positive.base': '#5CD68A',
  'negative.base': '#E89191',
  'warning.base': '#C9B473',
  'purple.base': '#8FA6C4',
}

describe('the protected visual foundation is unchanged', () => {
  it('every protected CSS variable still has its declared value', () => {
    const drifted = Object.entries(PROTECTED_CSS_VARS)
      .map(([name, expected]) => [name, expected, cssVar(name)])
      .filter(([, expected, actual]) => actual !== expected)
      .map(([name, expected, actual]) => `--${name}: ${actual} (expected ${expected})`)
    expect(drifted).toEqual([])
  })

  it('the chart/JS token mirror still has its declared values', () => {
    const drifted = Object.entries(EXPECTED_JS_TOKENS)
      .filter(([key, expected]) => PROTECTED_JS_TOKENS[key] !== expected)
      .map(([key, expected]) => `${key}: ${PROTECTED_JS_TOKENS[key]} (expected ${expected})`)
    expect(drifted).toEqual([])
  })

  it('the custom-property reader actually reads the file (a guard on the guard)', () => {
    // Without this, a typo in every variable name would make the loop above vacuously pass.
    expect(cssVar('color-accent')).toBe('#4A7FB3')
    expect(cssVar('not-a-real-variable')).toBeNull()
    expect(CSS.length).toBeGreaterThan(10_000)
  })

  it('pins the approved UI-01 muted value, in both token systems', () => {
    // UI-01: lightening `muted` so it clears 4.5:1 on every surface including the soft success/error
    // fills (`contrast.test.js` measures that). Pinned here because the *specific* value was approved,
    // and because the two token systems must not drift apart again (finding S3).
    expect(cssVar('text-muted')).toBe('#8A9CB5')
    expect(theme.text.muted).toBe('#8A9CB5')
  })

  it('UI-06: the muted name is not inverted — CSS and JS agree on what "muted" means', () => {
    // The defect: CSS `--text-muted` held #94A3B8 (the BRIGHTER value) while `theme.text.muted` held
    // #8A9CB5, so "muted" meant two different colours depending on which system you read.
    expect(cssVar('text-muted')).toBe(theme.text.muted)
    expect(cssVar('text-secondary')).toBe(theme.text.secondary)
    // …and the old, ambiguous name is gone rather than left as a trap.
    expect(cssVar('text-muted-alt')).toBeNull()
  })

  it('no stylesheet rule or module reads an undefined custom property', () => {
    // Found while pinning the foundation: `.amount-input__hint` asked for `var(--color-text-muted)`,
    // defined nowhere, so it silently inherited instead of taking a token. A first version of this
    // guard scanned only the stylesheet — and missed the same bug in `Layout`'s footer, which is why
    // it scans every module too. A token can also be *defined* from JSX (an inline
    // `style={{ '--glow-color': … }}`), so those count as definitions.
    const defined = new Set([...CSS.matchAll(/--([a-z0-9-]+)\s*:/gi)].map((m) => m[1]))
    const used = new Set()

    for (const { text } of readModules()) {
      for (const m of text.matchAll(/var\(--([a-z0-9-]+)/gi)) used.add(m[1])
      for (const m of text.matchAll(/['"]--([a-z0-9-]+)['"]\s*:/gi)) defined.add(m[1])
    }

    expect([...used].filter((name) => !defined.has(name))).toEqual([])
  })

  it('found the modules it is scanning (a guard on the guard)', () => {
    const modules = readModules()
    expect(modules.length).toBeGreaterThan(150)
    expect(modules.some((m) => m.rel === 'components/Layout.jsx')).toBe(true)
  })
})
