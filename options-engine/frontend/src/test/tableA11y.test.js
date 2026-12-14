import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Table accessibility + density guards (TB-02 / TB-03 / VR-02).
 *
 * The audit's A-05 and F-02 were both "invisible in review" defects: sortable
 * headers were `<th onClick>` (no keyboard, no `aria-sort`), and the option chain
 * — the most-read surface in the product — rendered financial numbers at
 * 8.8–10.4px. Neither is caught by a build, a type-check or an axe run, so they
 * are pinned here instead.
 */

const SRC = resolve(process.cwd(), 'src')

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

describe('sortable table headers are keyboard operable (TB-02)', () => {
  it('no component attaches a sort handler to a <th>', () => {
    // Match the opening tag only (`[^>]*` stops at the tag's own `>`), so a
    // legitimate `<th><button onClick>` — the pattern TB-02 introduced — is not
    // flagged. Before TB-02 these were `<th key=… onClick={() => toggleSort(…)}>`.
    const offenders = FILES
      .filter((f) => /<th\b[^>]*\bonClick=/.test(f.text))
      .map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('the shared table announces sort state and uses a real button', () => {
    // TB-01 moved the implementation into components/ui/DataTable; StrikeDataTable
    // is now a thin wrapper over it.
    const table = FILES.find((f) => f.rel.endsWith('components/ui/DataTable.jsx')).text
    expect(table).toContain('aria-sort')
    expect(table).toContain('descending')
    expect(table).toContain('ascending')
    expect(table).toMatch(/<th[\s\S]{0,900}?<button/)
    expect(table).toContain('type="button"')
    expect(table).toContain('scope="col"')
    expect(table).toContain('<caption')
  })

  it('the analytics wrapper delegates instead of re-implementing', () => {
    const wrapper = FILES.find((f) => f.rel.endsWith('analytics/StrikeDataTable.jsx')).text
    expect(wrapper).toContain('components/ui/DataTable')
    expect(wrapper).not.toContain('aria-sort')
  })
})

describe('the option chain meets the density floor (TB-03)', () => {
  const chain = FILES.find((f) => f.rel.endsWith('ChainAnalyticsSection.jsx')).text

  it('declares the cell/header sizes once, at or above the 12px floor', () => {
    const rem = (name) => {
      const m = new RegExp(`const ${name} = '([0-9.]+)rem'`).exec(chain)
      return m ? Number(m[1]) : null
    }
    // 0.75rem = 12px is the audit's floor for a financial number.
    expect(rem('CELL_PRIMARY')).toBeGreaterThanOrEqual(0.75)
    expect(rem('CELL_SECONDARY')).toBeGreaterThanOrEqual(0.75)
    expect(rem('CELL_HEADER')).toBeGreaterThanOrEqual(0.8)
  })

  it('no longer hardcodes sub-floor sizes in the table cell helpers', () => {
    // 0.55rem/0.65rem were the old header/cell values; the remaining literals in
    // this file are toolbar controls, not table data, so scope the check to the
    // Cell/OiBarCell/PctChangeCell functions.
    const cellRegion = chain.slice(chain.indexOf('function Cell('), chain.indexOf('function ToggleButton('))
    expect(cellRegion).not.toContain("'0.65rem'")
    expect(cellRegion).not.toContain("'0.55rem'")
  })

  it('keeps the header sticky inside the panel scroll region', () => {
    expect(chain).toMatch(/<thead style=\{\{[^}]*position: 'sticky'/)
  })

  it('uses tabular figures for cells that tick', () => {
    expect(chain).toContain("fontVariantNumeric: 'tabular-nums'")
  })
})
