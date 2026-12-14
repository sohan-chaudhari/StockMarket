import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { contrastRatio, meetsAA, meetsNonTextAA, parseColor, compositeOver } from '../utils/contrast'

/**
 * WCAG contrast, measured (P0-03, Wave 1).
 *
 * Adapted for Options Intelligence from the Mutual Fund reference's
 * `src/lib/contrast.test.js`. The palette is read from the real stylesheet, so
 * this measures what ships rather than what a comment claims.
 *
 * History that makes this guard necessary: the audit measured muted text at
 * **3.93:1** (`#64748B` on the navy panel) and 2.47:1 (`#475569`) against a 4.5:1
 * requirement — used for labels, captions, breadcrumbs and nav across the whole
 * app. Stage 2A corrected the token and migrated 249 call sites; Wave 1 moved the
 * surface stack from navy to neutral near-black. Both of those are exactly the
 * kind of edit that can silently reintroduce a failing pair.
 *
 * Two classes of pair are measured separately, because they have different rules:
 *  - TEXT roles must clear 4.5:1 (SC 1.4.3). These are asserted to pass.
 *  - GRAPHIC roles (chart strokes, borders, the accent as a fill) are held to the
 *    3:1 non-text floor (SC 1.4.11). `--color-accent` (#4A7FB3) measures 4.40:1 on
 *    the panel — below the TEXT bar, which is precisely why accent *text* uses
 *    `--color-accent-blue` (#7BA8D0). That division is asserted, not assumed.
 */

const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

function cssVar(name) {
  const match = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(CSS)
  return match ? match[1].trim() : null
}

const SURFACES = {
  'page (--color-bg-deeper)': cssVar('color-bg-deeper'),
  'panel (--color-bg-primary)': cssVar('color-bg-primary'),
  'raised (--color-bg-secondary)': cssVar('color-bg-secondary'),
  'elevated (--color-bg-elevated)': cssVar('color-bg-elevated'),
}

/** Text roles actually used as readable text somewhere in the app. */
const TEXT_ROLES = {
  'primary text (--color-text-primary)': cssVar('color-text-primary'),
  'secondary text (--text-secondary)': cssVar('text-secondary'),
  'muted text (--text-muted)': cssVar('text-muted'),
  'value text (--text-primary-alt)': cssVar('text-primary-alt'),
  'bullish (--signal-bullish)': cssVar('signal-bullish'),
  'bearish (--signal-bearish)': cssVar('signal-bearish'),
  'neutral (--signal-neutral)': cssVar('signal-neutral'),
  'warning (--color-warning)': cssVar('color-warning'),
  'accent TEXT (--color-accent-blue)': cssVar('color-accent-blue'),
  'call identity (--instrument-call)': cssVar('instrument-call'),
  'put identity (--instrument-put)': cssVar('instrument-put'),
}

/** Graphic roles: fills and chart strokes that must be *distinguishable* UI. 3:1 floor only.
 *
 * `--color-border` is deliberately not in this list. At rgba(148,163,184,0.08) it
 * is a decorative divider, not the boundary of an interactive control — the
 * reference ships the same value for the same purpose, and SC 1.4.11 exempts
 * boundaries that are not needed to identify a component. Interactive affordances
 * (buttons, inputs, focus rings) carry their own stronger border/outline. */
const GRAPHIC_ROLES = {
  'accent fill (--color-accent)': cssVar('color-accent'),
}

/** Flatten a translucent colour onto an opaque surface so it can be measured as it renders. */
function flattenOver(token, surface) {
  const fg = parseColor(token)
  const bg = parseColor(surface)
  if (!fg || !bg) return null
  if (fg.a >= 1) return token
  const flat = compositeOver(fg, bg)
  return '#' + [flat.r, flat.g, flat.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

/** Where muted/neutral copy actually sits: on translucent hover/badge fills, not bare panels. */
const TRANSLUCENT_FILLS = {
  'hover fill rgba(255,255,255,.06)': 'rgba(255,255,255,0.06)',
  'subtle fill rgba(255,255,255,.03)': 'rgba(255,255,255,0.03)',
  'bearish tint rgba(232,145,145,.08)': 'rgba(232,145,145,0.08)',
  'bullish tint rgba(92,214,138,.10)': 'rgba(92,214,138,0.10)',
  'warning tint rgba(201,180,115,.12)': 'rgba(201,180,115,0.12)',
}

describe('text roles meet WCAG AA (4.5:1) on every surface', () => {
  for (const [surfaceName, surface] of Object.entries(SURFACES)) {
    for (const [roleName, role] of Object.entries(TEXT_ROLES)) {
      it(`${roleName} on ${surfaceName}`, () => {
        const ratio = contrastRatio(role, surface)
        expect(ratio, `unparseable pair: ${role} on ${surface}`).not.toBeNull()
        expect(
          meetsAA(ratio),
          `${roleName} on ${surfaceName} = ${ratio?.toFixed(2)}:1 (AA needs 4.5:1)`,
        ).toBe(true)
      })
    }
  }
})

describe('muted + value text still clears AA on translucent fills', () => {
  for (const [fillName, fill] of Object.entries(TRANSLUCENT_FILLS)) {
    it(`muted text on ${fillName}`, () => {
      const flattened = flattenOver(fill, SURFACES['panel (--color-bg-primary)'])
      const ratio = contrastRatio(cssVar('text-muted'), flattened)
      expect(ratio, `unparseable pair over ${fillName}`).not.toBeNull()
      expect(meetsAA(ratio), `--text-muted on ${fillName} = ${ratio?.toFixed(2)}:1`).toBe(true)
    })
  }
})

describe('graphic roles meet the 3:1 non-text floor', () => {
  for (const [surfaceName, surface] of Object.entries(SURFACES)) {
    for (const [roleName, role] of Object.entries(GRAPHIC_ROLES)) {
      it(`${roleName} on ${surfaceName}`, () => {
        const ratio = contrastRatio(role, surface)
        expect(meetsNonTextAA(ratio), `${roleName} on ${surfaceName} = ${ratio?.toFixed(2)}:1`).toBe(true)
      })
    }
  }
})

describe('the accent split is real, not aspirational', () => {
  it('accent-text token clears AA where the accent fill does not', () => {
    const panel = SURFACES['panel (--color-bg-primary)']
    const fill = contrastRatio(cssVar('color-accent'), panel)
    const text = contrastRatio(cssVar('color-accent-blue'), panel)
    // The reference makes the same split for the same reason; if the accent fill
    // ever starts clearing 4.5:1 this assertion is stale, not broken.
    expect(fill).toBeLessThan(4.5)
    expect(meetsNonTextAA(fill)).toBe(true)
    expect(meetsAA(text)).toBe(true)
  })

  it('instrument identity is still distinct from both signal directions', () => {
    // The audit's F-01: one hue cannot mean "call option" and "gain" at once.
    expect(cssVar('instrument-call')).not.toBe(cssVar('signal-bullish'))
    expect(cssVar('instrument-put')).not.toBe(cssVar('signal-bearish'))
  })

  it('muted is dimmer than secondary (the hierarchy the reference keeps)', () => {
    const panel = SURFACES['panel (--color-bg-primary)']
    const muted = contrastRatio(cssVar('text-muted'), panel)
    const secondary = contrastRatio(cssVar('text-secondary'), panel)
    expect(muted).toBeLessThan(secondary)
  })
})
