/**
 * contrast — WCAG 2.x contrast maths, so colour is *measured* rather than assumed.
 *
 * Adapted for Options Intelligence from the Mutual Fund reference
 * (`MF frontend/frontend/src/lib/contrast.js`, read-only reference).
 *
 * Why this exists rather than an axe rule: axe cannot decide contrast in jsdom —
 * there is no layout engine, so it reports `color-contrast` as `incomplete`
 * instead of a pass, leaving the audit's largest accessibility question
 * unanswered. WCAG contrast is a pure function of two colours, so it can be
 * computed and asserted directly. That turns "cannot determine" into
 * "measured, documented and guarded" (`src/test/contrast.test.js`).
 *
 * It is also the correct tool for this product specifically: the palette here is
 * a set of CSS custom properties over translucent panel fills, and the audit
 * found muted text at 3.93:1 against a 4.5:1 requirement — a defect that no
 * amount of source-reading would have caught.
 *
 * Reference: WCAG 2.2 SC 1.4.3 (Contrast — Minimum, AA: 4.5:1 normal, 3:1 large)
 * and SC 1.4.11 (Non-text Contrast, AA: 3:1 for graphical objects).
 */

/** Parse `#rgb`, `#rrggbb` or `rgba(r,g,b,a)` into `{r,g,b,a}` (0-255, a 0-1). Null when unparseable. */
export function parseColor(css) {
  if (typeof css !== 'string') return null
  const value = css.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const h = hex[1]
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
      a: 1,
    }
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value)
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    }
  }
  return null
}

/** Flatten a possibly-translucent foreground onto an opaque background. */
export function compositeOver(fg, bg) {
  if (!fg || !bg) return null
  const a = fg.a == null ? 1 : fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

/** WCAG relative luminance. */
export function relativeLuminance({ r, g, b }) {
  const channel = (v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** The contrast ratio between two CSS colours, alpha-composited onto `background` when needed. */
export function contrastRatio(foreground, background) {
  const bg = parseColor(background)
  let fg = parseColor(foreground)
  if (!bg || !fg) return null
  if (fg.a < 1) fg = compositeOver(fg, bg)
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

/** SC 1.4.3 — 4.5:1 for normal text, 3:1 for large text. */
export function meetsAA(ratio, { large = false } = {}) {
  if (ratio == null) return false
  return ratio >= (large ? 3 : 4.5)
}

/** SC 1.4.11 — 3:1 for graphical objects and UI components. */
export function meetsNonTextAA(ratio) {
  if (ratio == null) return false
  return ratio >= 3
}
