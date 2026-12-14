import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { colors, semanticColor, instrumentColor, withAlpha } from '../utils/theme'

/**
 * TB-04 acceptance: the JS token mirror cannot drift from the CSS tokens.
 *
 * A mirror is only safe if it is checkable. These assertions read the real
 * stylesheet, so changing `--instrument-call` without updating `utils/theme.js`
 * (or vice versa) fails the suite. That is the whole reason the mirror is allowed
 * to exist — chart `stroke`/`fill` are SVG presentation attributes, where
 * `var()` does not resolve, so the literals cannot be avoided.
 */

const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const token = (name) => {
  const m = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(CSS)
  return m ? m[1].trim() : null
}

const PAIRS = [
  ['color-bg-deeper', colors.page],
  ['color-bg-primary', colors.panel],
  ['color-bg-secondary', colors.raised],
  ['color-bg-elevated', colors.elevated],
  ['color-text-primary', colors.textPrimary],
  ['color-text-secondary', colors.textSecondary],
  ['text-muted', colors.textMuted],
  ['text-primary-alt', colors.textValue],
  ['color-accent', colors.accent],
  ['color-accent-blue', colors.accentLight],
  ['signal-bullish', colors.bullish],
  ['signal-bearish', colors.bearish],
  ['signal-neutral', colors.neutral],
  ['color-warning', colors.warn],
  ['instrument-call', colors.call],
  ['instrument-put', colors.put],
]

describe('the JS token mirror matches the stylesheet', () => {
  it('every mirrored colour equals its CSS token', () => {
    const drifted = PAIRS
      .map(([name, mirrored]) => [name, token(name), mirrored])
      .filter(([, css, mirrored]) => css !== mirrored)
      .map(([name, css, mirrored]) => `--${name}: CSS ${css} vs theme ${mirrored}`)
    expect(drifted).toEqual([])
  })

  it('reads the real stylesheet (a guard on the guard)', () => {
    expect(CSS.length).toBeGreaterThan(10_000)
    expect(token('color-accent')).toBe('#4A7FB3')
    expect(token('not-a-token')).toBeNull()
  })

  it('instrument identity and signal direction stay separate', () => {
    expect(colors.call).not.toBe(colors.bullish)
    expect(colors.put).not.toBe(colors.bearish)
  })
})

describe('chart colour helpers', () => {
  it('signs map to the signal vocabulary, zero stays neutral', () => {
    expect(semanticColor(5)).toBe(colors.bullish)
    expect(semanticColor(-5)).toBe(colors.bearish)
    expect(semanticColor(0)).toBe(colors.neutral)
    expect(semanticColor(null)).toBe(colors.neutral)
  })

  it('option type maps to instrument identity', () => {
    expect(instrumentColor('CE')).toBe(colors.call)
    expect(instrumentColor('PE')).toBe(colors.put)
  })

  it('withAlpha produces a usable rgba for chart washes', () => {
    expect(withAlpha('#4FD1C5', 0.15)).toBe('rgba(79, 209, 197, 0.15)')
    expect(withAlpha('var(--x)', 0.2)).toBe('var(--x)')
  })
})
