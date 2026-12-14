import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Cascade guard (Stage 2A, task P0-02).
 *
 * Tailwind emits its output at the position of the `@tailwind` directive. While
 * `@tailwind utilities` sat near the top of `src/index.css`, every utility was
 * emitted *before* the component classes written below it — and at equal
 * specificity the later rule wins, so `className="glass-panel p-4"` would have
 * silently kept the component's padding.
 *
 * The Stage-2A baseline build proved the ordering defect in the built CSS
 * (`.flex` at char 5282, `.glass-panel` at 8204). The directive now lives last.
 * This test pins that invariant at source level, because `dist/` is gitignored
 * and usually absent when the unit suite runs.
 *
 * THE RULE: new component CSS goes above the directive, never below it.
 */

const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
// Comments legitimately mention the directive; only real at-rules count.
const CSS_NO_COMMENTS = CSS.replace(/\/\*[\s\S]*?\*\//g, '')

function directiveIndex() {
  return CSS_NO_COMMENTS.indexOf('@tailwind utilities')
}

describe('Tailwind utilities are emitted after component CSS', () => {
  it('declares @tailwind utilities exactly once', () => {
    const count = CSS_NO_COMMENTS.split('@tailwind utilities').length - 1
    expect(count).toBe(1)
  })

  it('has no component rule after the utilities directive', () => {
    const index = directiveIndex()
    expect(index).toBeGreaterThan(-1)
    const tail = CSS_NO_COMMENTS.slice(index + '@tailwind utilities'.length)
    // Allow only the trailing semicolon and whitespace after the directive.
    const stripped = tail.replace(/^\s*;/, '').trim()
    expect(stripped).toBe('')
  })

  it('still declares the base and components layers before utilities', () => {
    expect(CSS_NO_COMMENTS.indexOf('@tailwind base')).toBeGreaterThan(-1)
    expect(CSS_NO_COMMENTS.indexOf('@tailwind components')).toBeGreaterThan(-1)
    expect(CSS_NO_COMMENTS.indexOf('@tailwind components')).toBeLessThan(directiveIndex())
  })

  it('is reading the real stylesheet (a guard on the guard)', () => {
    expect(CSS.length).toBeGreaterThan(10_000)
    expect(CSS).toContain('.glass-panel')
  })
})
