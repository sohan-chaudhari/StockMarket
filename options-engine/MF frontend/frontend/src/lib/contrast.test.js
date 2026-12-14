import { describe, it, expect } from 'vitest'
import { theme } from './theme'
import { contrastRatio, meetsAA, meetsNonTextAA, parseColor, compositeOver, relativeLuminance } from './contrast'

/**
 * WCAG contrast, measured (UX-037 follow-up; resolved by UI-01).
 *
 * The axe gate cannot decide contrast — jsdom has no layout engine, so axe reports `color-contrast` as
 * `incomplete` rather than as a pass. That left the audit's largest accessibility question unanswered:
 * *does the palette actually meet AA?* It does not need a browser: WCAG contrast is a pure function of
 * two colours. This measures every text/background pair the app actually uses and **enforces the
 * result**, so the answer cannot drift back into assumption.
 *
 * **UI-01 (approved, UI Elevation Phase 1) RESOLVED the shortfall.** The `muted` token measured
 * **3.90:1** on the card, **3.66:1** on the elevated surface and **2.93:1 on a soft success/error
 * fill** — AA needs 4.5. It was lightened from `#64748B` to `#8A9CB5`, which clears AA on every
 * surface it is used on (the tinted fills are the binding case) while staying measurably dimmer than
 * `text.secondary` (`#94A3B8`), so the muted↔secondary hierarchy survives.
 *
 * It is now a **text pair** in the list below, not an "accepted shortfall": if it ever drops back under
 * 4.5:1 the suite fails, which is the whole point of having measured it.
 *
 * One shortfall remains, deliberately: `accent.base` (`#4A7FB3`) at **4.40:1** on the card. It is a
 * chart/border token governed by SC 1.4.11's **3:1** non-text rule, and it is recorded here with its
 * floor rather than quietly changed.
 */

const CARD = theme.background.card
const ELEVATED = theme.background.elevated
const PRIMARY = theme.background.primary

/** Flatten a translucent token onto an opaque surface so it can be measured as it renders. */
function over(token, surface) {
  const fg = parseColor(token)
  const bg = parseColor(surface)
  if (!fg || !bg) return null
  const flat = compositeOver(fg, bg)
  return '#' + [flat.r, flat.g, flat.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

/**
 * The soft fills the app actually paints text on. These are the binding cases for `muted`: a muted
 * caption inside a success/amber/warning pill is the darkest surface it ever sits on.
 */
const TINTED = {
  positive: over(theme.positive.bg, CARD),
  negative: over(theme.negative.bg, CARD),
  accent: over(theme.accent.bg, CARD),
  warning: over(theme.warning.bg, CARD),
}

/** Text/background pairs the application renders. Every one must clear 4.5:1. */
const TEXT_PAIRS = [
  ['text.primary', theme.text.primary, CARD],
  ['text.secondary', theme.text.secondary, CARD],
  ['text.primary / elevated', theme.text.primary, ELEVATED],
  ['text.secondary / elevated', theme.text.secondary, ELEVATED],
  ['text.primary / page', theme.text.primary, PRIMARY],
  ['accent.light', theme.accent.light, CARD],
  ['positive.base', theme.positive.base, CARD],
  ['positive.light', theme.positive.light, CARD],
  ['negative.base', theme.negative.base, CARD],
  ['negative.light', theme.negative.light, CARD],
  ['warning.base', theme.warning.base, CARD],
  ['warning.light', theme.warning.light, CARD],
  ['purple.light', theme.purple.light, CARD],

  // UI-01 — the token that used to be the worst measured contrast in the product.
  ['text.muted on card', theme.text.muted, CARD],
  ['text.muted on elevated', theme.text.muted, ELEVATED],
  ['text.muted on page', theme.text.muted, PRIMARY],
  ['text.muted on a tinted positive fill', theme.text.muted, TINTED.positive],
  ['text.muted on a tinted negative fill', theme.text.muted, TINTED.negative],
  ['text.muted on a tinted accent fill', theme.text.muted, TINTED.accent],
  ['text.muted on a tinted warning fill', theme.text.muted, TINTED.warning],
]

/**
 * The one remaining measured AA shortfall for **normal-size** text, with the value it must not fall
 * below. `accent.base` is used as a chart line / border / chart-axis token, where SC 1.4.11 asks 3:1.
 */
const KNOWN_AA_SHORTFALLS = {
  'accent.base on card': {
    ratio: 4.4,
    floor: 4.35,
    note: 'accent used as a chart/border token — passes the 3:1 non-text rule (SC 1.4.11)',
  },
}

describe('WCAG contrast maths', () => {
  it('computes the canonical black/white ratio', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1)
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 3)
  })

  it('is symmetric', () => {
    expect(contrastRatio('#7BA8D0', '#131313')).toBeCloseTo(contrastRatio('#131313', '#7BA8D0'), 6)
  })

  it('composites a translucent colour onto its surface', () => {
    const flat = contrastRatio('rgba(255,255,255,0.5)', '#000000')
    const opaque = contrastRatio('#808080', '#000000')
    expect(flat).toBeCloseTo(opaque, 1)
  })

  it('returns null for an unparseable colour rather than guessing', () => {
    expect(contrastRatio('not-a-colour', '#000')).toBeNull()
    expect(parseColor('#zzz')).toBeNull()
    expect(parseColor(undefined)).toBeNull()
  })

  it('expands 3-digit hex', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 })
    expect(relativeLuminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 5)
  })

  it('applies the AA thresholds', () => {
    expect(meetsAA(4.5)).toBe(true)
    expect(meetsAA(4.49)).toBe(false)
    expect(meetsAA(3, { large: true })).toBe(true)
    expect(meetsNonTextAA(3)).toBe(true)
    expect(meetsNonTextAA(2.99)).toBe(false)
    expect(meetsAA(null)).toBe(false)
  })
})

describe('the palette meets AA for text — measured, not assumed', () => {
  it('the pair list is non-empty and every pair measures a real ratio', () => {
    // A guard on the guard: a typo in `over()` returning null would make the loop below vacuous.
    expect(TEXT_PAIRS.length).toBeGreaterThanOrEqual(20)
    for (const [name, fg, bg] of TEXT_PAIRS) {
      expect(contrastRatio(fg, bg), `${name} could not be measured`).not.toBeNull()
    }
  })

  it('every pair that is expected to pass does pass', () => {
    for (const [name, fg, bg] of TEXT_PAIRS) {
      const ratio = contrastRatio(fg, bg)
      expect(ratio, `${name} = ${ratio && ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('UI-01 is closed: muted clears 4.5:1 on the binding tinted fills, not just on the card', () => {
    // The worst case used to be 2.93:1. Naming the surfaces keeps the fix honest — passing on the
    // card alone was never the requirement.
    for (const [surface, fill] of Object.entries(TINTED)) {
      const ratio = contrastRatio(theme.text.muted, fill)
      expect(ratio, `muted on the tinted ${surface} fill = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('muted stays dimmer than secondary (the fix must not collapse the hierarchy)', () => {
    const muted = relativeLuminance(parseColor(theme.text.muted))
    const secondary = relativeLuminance(parseColor(theme.text.secondary))
    expect(muted).toBeLessThan(secondary)
    // …but not so much darker that it reads as a different colour family.
    expect(secondary - muted).toBeLessThan(0.06)
  })

  it('no pair has joined the shortfall list (a new low-contrast pair fails here)', () => {
    const measured = Object.fromEntries(
      TEXT_PAIRS.map(([name, fg, bg]) => [name, contrastRatio(fg, bg)]),
    )
    measured['accent.base on card'] = contrastRatio(theme.accent.base, CARD)

    const unexpected = Object.entries(measured)
      .filter(([name, ratio]) => !(name in KNOWN_AA_SHORTFALLS) && ratio < 4.5)
      .map(([name, ratio]) => `${name} = ${ratio.toFixed(2)}`)
    expect(unexpected).toEqual([])
  })

  it('no known shortfall has got worse', () => {
    const actual = {
      'accent.base on card': contrastRatio(theme.accent.base, CARD),
    }
    for (const [name, spec] of Object.entries(KNOWN_AA_SHORTFALLS)) {
      expect(actual[name], `${name} (documented ${spec.note})`).toBeGreaterThanOrEqual(spec.floor)
    }
  })

  it('chart colours meet the 3:1 non-text threshold', () => {
    // SC 1.4.11 — graphical objects. The chart palette is drawn as lines/dots on the card.
    for (const colour of theme.chartPalette) {
      const ratio = contrastRatio(colour, CARD)
      expect(ratio, `${colour} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3)
    }
  })
})
