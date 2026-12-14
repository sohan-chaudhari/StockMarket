import { describe, it, expect } from 'vitest'
import { donutSlicePath, toSlices, sliceArcs } from './donut'

describe('donut geometry', () => {
  it('builds slices in the shared sleeve order and normalises to 100%', () => {
    const s = toSlices({ equity: 0.6, debt: 0.3, arbitrage: 0.1 })
    expect(s.map((x) => x.key)).toEqual(['equity', 'debt', 'arbitrage'])
    expect(s[0].pct).toBeCloseTo(60, 5)
    expect(s.reduce((a, x) => a + x.pct, 0)).toBeCloseTo(100, 5)
  })

  it('drops zero-weight sleeves', () => {
    const s = toSlices({ equity: 1, gold: 0 })
    expect(s).toHaveLength(1)
    expect(s[0].key).toBe('equity')
  })

  it('handles a missing map without throwing', () => {
    expect(toSlices(null)).toEqual([])
  })

  it('produces contiguous arcs starting at 12 o’clock', () => {
    const arcs = sliceArcs(toSlices({ equity: 0.5, debt: 0.5 }))
    expect(arcs[0].start).toBeLessThan(-Math.PI / 2 + 0.02)   // starts near the top
    expect(arcs[1].start).toBeGreaterThan(arcs[0].end)
  })

  it('returns a closed SVG path', () => {
    const d = donutSlicePath(100, 100, 90, 55, 0, Math.PI / 2)
    expect(d.startsWith('M ')).toBe(true)
    expect(d.endsWith('Z')).toBe(true)
    expect(d).toContain('A 90 90')
    expect(d).toContain('A 55 55')
  })
})
