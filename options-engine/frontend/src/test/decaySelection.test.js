import { describe, it, expect } from 'vitest'
import { selectDecayRows, rankRows, rowKey } from '../features/opportunity-map/decaySelection'

const mk = (strike, type, score, decay, probItm = 10) => ({
  strike, option_type: type, selling_score: score, decay_pct: decay, prob_itm: probItm,
  current_premium: 100, tuesday_premium: 50,
})

const DEFAULT_FILTERS = { itm_threshold: 'itm_20', decay_threshold: 'all' }

describe('decaySelection', () => {
  it('ranks by the stable selling score, never by the live decay %', () => {
    const rows = [mk(23600, 'CE', 70, 20), mk(23700, 'CE', 90, 5), mk(23800, 'CE', 80, 99)]
    expect(rankRows(rows).map(rowKey)).toEqual(['23700|CE', '23800|CE', '23600|CE'])
  })

  it('picks five rows by score', () => {
    const rows = Array.from({ length: 8 }, (_, i) => mk(23000 + i * 50, 'CE', 100 - i, 10))
    const { rows: picked } = selectDecayRows(rows, DEFAULT_FILTERS, [], 5)
    expect(picked).toHaveLength(5)
    expect(picked.map(rowKey)).toEqual(['23000|CE', '23050|CE', '23100|CE', '23150|CE', '23200|CE'])
  })

  it('does not reorder when live decay values change', () => {
    const rows = [
      mk(23600, 'CE', 90, 10), mk(23650, 'CE', 85, 12), mk(23700, 'CE', 80, 14),
      mk(23750, 'CE', 70, 16), mk(23800, 'CE', 60, 18), mk(23850, 'CE', 50, 40),
    ]
    const first = selectDecayRows(rows, DEFAULT_FILTERS, [], 5)
    // simulate the websocket patching decay_pct dramatically (23800 now "best")
    const patched = rows.map((r) => (rowKey(r) === '23800|CE' ? { ...r, decay_pct: 95 } : r))
    const second = selectDecayRows(patched, DEFAULT_FILTERS, first.keys, 5)
    expect(second.keys).toEqual(first.keys)
  })

  it('only swaps when a challenger beats the weakest incumbent by the margin', () => {
    const rows = [
      mk(23600, 'CE', 90, 10), mk(23650, 'CE', 85, 10), mk(23700, 'CE', 80, 10),
      mk(23750, 'CE', 70, 10), mk(23800, 'CE', 60, 10), // incumbent floor = 60
      mk(23850, 'CE', 62, 10), // +2 → not enough
    ]
    const first = selectDecayRows(rows, DEFAULT_FILTERS, [], 5)
    const noSwap = selectDecayRows(rows, DEFAULT_FILTERS, first.keys, 5)
    expect(noSwap.keys).toEqual(first.keys)

    const strong = rows.map((r) => (rowKey(r) === '23850|CE' ? { ...r, selling_score: 75 } : r))
    const swapped = selectDecayRows(strong, DEFAULT_FILTERS, first.keys, 5)
    expect(swapped.keys).toContain('23850|CE')
    expect(swapped.keys).toHaveLength(5)
  })

  it('drops a row that stops being eligible and tops the list up', () => {
    const rows = [mk(23600, 'CE', 90, 10), mk(23650, 'CE', 85, 10), mk(23700, 'CE', 80, 10)]
    const first = selectDecayRows(rows, DEFAULT_FILTERS, [], 5)
    expect(first.keys).toHaveLength(3)
    const withNew = [...rows, mk(23750, 'CE', 50, 10, 45)] // prob_itm 45 → filtered out at <20
    const second = selectDecayRows(withNew, DEFAULT_FILTERS, first.keys, 5)
    expect(second.keys).toEqual(first.keys)
    const relaxed = selectDecayRows(withNew, { itm_threshold: 'itm_50', decay_threshold: 'all' }, second.keys, 5)
    expect(relaxed.keys).toContain('23750|CE')
  })

  it('returns an empty selection when nothing passes the filters', () => {
    const rows = [mk(23600, 'CE', 90, 5, 80)]
    const out = selectDecayRows(rows, DEFAULT_FILTERS, ['23600|CE'], 5)
    expect(out).toEqual({ rows: [], keys: [] })
  })
})
