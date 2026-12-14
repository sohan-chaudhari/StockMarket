import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Skeleton from '../components/ui/Skeleton'

/**
 * The loading vocabulary, enforced (UI Elevation Phase 4 — UI-09 + UI-23).
 *
 * The audit found **seven** distinct visual loading treatments and three hand-rolled `animate-pulse`
 * blocks duplicating the shared `Skeleton`. It also found the skeletons were the wrong *shape*: the
 * chart placeholder was a fixed **180px** while the charts it stood in for are **300px**, so every one
 * of those sections jumped ~120px the moment its data landed and the page settled over and over.
 *
 * Both are now assertions rather than intentions.
 */

const SRC = resolve(process.cwd(), 'src')

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (/\.jsx?$/.test(entry)) {
      out.push(full.slice(SRC.length + 1).replace(/\\/g, '/'))
    }
  }
  return out
}

describe('one loading vocabulary (UI-23)', () => {
  it('no module hand-rolls an animate-pulse outside the Skeleton primitive', () => {
    // Test files are excluded: they assert against the class name on purpose.
    const offenders = walk(SRC)
      .filter((rel) => rel !== 'components/ui/Skeleton.jsx' && !/\.test\.jsx?$/.test(rel))
      .filter((rel) => readFileSync(resolve(SRC, rel), 'utf8').includes('animate-pulse'))
    expect(offenders).toEqual([])
  })

  it('the scan is real (a guard on the guard)', () => {
    expect(walk(SRC).length).toBeGreaterThan(150)
    expect(readFileSync(resolve(SRC, 'components/ui/Skeleton.jsx'), 'utf8')).toContain('animate-pulse')
  })
})

describe('skeletons are dimension-true (UI-09)', () => {
  it('honours an explicit height', () => {
    const { container } = render(<Skeleton variant="chart" height={220} />)
    expect(container.querySelector('.animate-pulse > div').style.height).toBe('220px')
  })

  it('defaults to the height of the charts it stands in for', () => {
    // 300px is what ReturnsBlock and GrowthOf10000 actually render.
    const { container } = render(<Skeleton variant="chart" />)
    expect(container.querySelector('.animate-pulse > div').style.height).toBe('300px')
  })

  it('still renders the text and card variants', () => {
    const { container } = render(<Skeleton lines={5} />)
    expect(container.querySelectorAll('.animate-pulse > div')).toHaveLength(5)
  })

  it.each([
    ['components/analytics/ReturnsBlock.jsx', 'h-[300px]', 'variant="chart" height={300}'],
    ['components/analytics/GrowthOf10000.jsx', 'h-[300px]', 'variant="chart" height={300}'],
    ['components/analytics/RankTrendChart.jsx', 'height={220}', 'variant="chart" height={220}'],
  ])('%s sizes its skeleton to the chart it stands in for', (rel, loadedHeight, skeleton) => {
    // The point is that the two numbers *agree*; before this the loaded chart and its placeholder
    // were different values, which is what caused the shift.
    const text = readFileSync(resolve(SRC, rel), 'utf8')
    expect(text, `${rel} no longer renders a ${loadedHeight} chart`).toContain(loadedHeight)
    expect(text, `${rel} does not size its skeleton to match`).toContain(skeleton)
  })

  it('the fund-detail chart sections use the chart variant, not a fixed line count', () => {
    // `lines={6}` was ~120px of bars standing in for a 300px chart — the worst offender.
    for (const rel of ['components/analytics/ReturnsBlock.jsx', 'components/analytics/GrowthOf10000.jsx']) {
      const text = readFileSync(resolve(SRC, rel), 'utf8')
      expect(text).not.toMatch(/SkeletonLoader lines=\{5,6\}/)
    }
  })
})
