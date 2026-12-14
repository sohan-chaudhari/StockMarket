import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Primitive + state guards for the CP-01/08/09 and IS-01/RS-05/RS-06 work.
 *
 * These pin the four things that are invisible to a build and were each a finding
 * in the audit: panel padding drifting back into inline styles, a form control
 * with a hand-rolled height, jargon explained by an unstyleable `title=`, and
 * meaning carried by colour alone.
 */

const SRC = resolve(process.cwd(), 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8')

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (/\.jsx$/.test(entry) && !/\.test\.jsx$/.test(entry)) {
      out.push({ rel: full.slice(SRC.length + 1).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

const FILES = walk(SRC)

describe('panel padding comes from the scale, not from inline styles (CP-01)', () => {
  it('no panel sets an inline padding anymore', () => {
    // Stay inside the opening tag (`[^>]`) so a child element's padding cannot
    // produce a false positive.
    const offenders = FILES
      .filter((f) => /className="glass-panel[^"]*"[^>]{0,300}?padding:/.test(f.text))
      .map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('the padding scale is published and named', () => {
    const css = read('index.css')
    for (const member of ['panel--compact', 'panel--flush', 'panel--tight', 'panel--spacious']) {
      expect(css).toContain(`.${member}`)
    }
  })

  it('the Panel primitive renders the same classes as the normalised call sites', () => {
    const panel = read('components/ui/Panel.jsx')
    expect(panel).toContain("'glass-panel'")
    expect(panel).toContain("'panel'")
    expect(panel).toContain('panel--')
    expect(panel).toContain('PanelHeader')
  })

  it('most panels are on the scale (ratchet on the migration)', () => {
    const normalised = FILES.reduce(
      (n, f) => n + ((f.text.match(/className="glass-panel[^"]*panel panel--/g) || []).length),
      0,
    )
    expect(normalised).toBeGreaterThan(70)
  })
})

describe('form controls share one shape (CP-08)', () => {
  it('the Field primitive uses the field tokens', () => {
    const field = read('components/ui/Field.jsx')
    expect(field).toContain('var(--field-height)')
    expect(field).toContain('var(--field-pad-icon)')
    expect(field).toContain('htmlFor')
    expect(field).toContain('aria-describedby')
    expect(field).toContain('aria-invalid')
  })

  it('the login form renders through Field rather than hand-built inputs', () => {
    const login = read('pages/auth/LoginPage.jsx')
    expect(login).toContain("components/ui/Field")
    expect(login).toMatch(/<Field/)
    // the old pattern: a label + absolutely-positioned icon + raw input
    expect(login).not.toMatch(/<label style=\{\{/)
  })
})

describe('jargon has a real definition, not a title attribute (CP-09)', () => {
  it('MetricHelp exposes a tooltip with an accessible description', () => {
    const help = read('components/ui/MetricHelp.jsx')
    expect(help).toContain('role="tooltip"')
    expect(help).toContain('aria-describedby')
    expect(help).toContain('aria-label')
    expect(help).toContain("e.key === 'Escape'")
  })

  it('the market context bar explains its three jargons', () => {
    const ctx = read('features/analytics/ContextBar.jsx')
    expect(ctx).toContain('MetricHelp')
    expect(ctx).toMatch(/IV Percentile/)
  })
})

describe('interaction states are tokenised (IS-01)', () => {
  it('the state tokens exist in the stylesheet', () => {
    const css = read('index.css')
    for (const token of ['--state-hover-bg', '--state-selected-bg', '--state-selected-text', '--state-disabled-opacity', '--row-hover-bg']) {
      expect(css).toContain(token)
    }
  })

  it('the shared table uses the row hover state', () => {
    expect(read('components/ui/DataTable.jsx')).toContain('className="is-row"')
  })
})

describe('meaning is not carried by colour alone (RS-05) / targets are touchable (RS-06)', () => {
  it('the chain states direction with an arrow as well as a colour', () => {
    const chain = read('features/analytics/sections/ChainAnalyticsSection.jsx')
    expect(chain).toContain('▲')
    expect(chain).toContain('▼')
  })

  it('touch targets grow to 32px on coarse pointers only', () => {
    const css = read('index.css')
    expect(css).toContain('@media (pointer: coarse)')
    expect(css).toMatch(/min-height:\s*32px/)
  })

  it('a mobile drawer replaces the strip below 900px (SH-04)', () => {
    const css = read('index.css')
    expect(css).toContain('.nav-mobile-trigger')
    expect(css).toMatch(/\.nav-strip-groups\s*\{\s*display:\s*none/)
    const bar = read('features/analytics/AnalyticsTopBar.jsx')
    expect(bar).toContain('nav-mobile-trigger')
    expect(bar).toContain('<Dialog')
  })

  it('the nav strip is not a scroll container, so its dropdowns can overlay', () => {
    // Regression guard (found live 2026-10-30): the strip once carried
    // overflowX:'auto' to stop sideways page scroll in the 900-1080px squeeze.
    // Per spec that also forces overflow-y to 'auto', making the strip a clip
    // box — and the group dropdowns are position:absolute/top:100% children of
    // it, so they were clipped out of existence and only visible by scrolling
    // inside the 32px-tall header. Wrapping replaced scrolling.
    const bar = read('features/analytics/AnalyticsTopBar.jsx')
    const strip = bar.slice(bar.indexOf('className="nav-strip-groups"'))
    const styleLine = strip.slice(0, strip.indexOf('>'))
    expect(styleLine).not.toMatch(/overflow[XY]?\s*:/)
    expect(styleLine).toContain('flexWrap')
  })
})
