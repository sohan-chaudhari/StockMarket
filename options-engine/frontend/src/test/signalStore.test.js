import { describe, it, expect, beforeEach } from 'vitest'
import useSignalStore from '../stores/signalStore'

describe('signalStore', () => {
  beforeEach(() => {
    useSignalStore.getState().reset()
  })

  it('starts with default state', () => {
    const s = useSignalStore.getState()
    expect(s.latest).toEqual({})
    expect(s.history).toEqual([])
    expect(s.options_smc).toEqual({})
  })

  it('update merges data', () => {
    useSignalStore.getState().update({ latest: { signal: 'BUY' } })
    expect(useSignalStore.getState().latest).toEqual({ signal: 'BUY' })
  })

  it('update preserves unset fields', () => {
    useSignalStore.getState().update({ latest: { signal: 'BUY' } })
    useSignalStore.getState().update({ history: [{ id: 1 }] })
    expect(useSignalStore.getState().latest).toEqual({ signal: 'BUY' })
    expect(useSignalStore.getState().history).toEqual([{ id: 1 }])
  })

  it('setAlphaMetrics replaces array', () => {
    useSignalStore.getState().setAlphaMetrics([{ metric: 'test', value: 1 }])
    expect(useSignalStore.getState().alphaMetrics).toEqual([{ metric: 'test', value: 1 }])
  })

  describe('mergeIndexOhlc', () => {
    it('sets empty array when no existing data', () => {
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-01-01', o: 100, h: 101, l: 99, c: 100 }])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)
    })

    it('appends strictly new candles', () => {
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-01-01', o: 100, h: 101, l: 99, c: 100 }])
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-01-02', o: 101, h: 102, l: 100, c: 101 }])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(2)
    })

    it('updates the last candle when time matches', () => {
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-01-01', o: 100, h: 101, l: 99, c: 100 }])
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-01-01', o: 100, h: 102, l: 99, c: 101 }])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)
      expect(useSignalStore.getState().index_ohlc[0].h).toBe(102)
    })

    it('caps at 10000 candles', () => {
      const manyCandles = Array.from({ length: 10000 }, (_, i) => ({
        time: `2024-01-${String(Math.min(i + 1, 31)).padStart(2, '0')}T${String((i * 5) % 1440).padStart(4, '0')}`,
        o: 100, h: 101, l: 99, c: 100 + (i % 5)
      }))
      useSignalStore.getState().mergeIndexOhlc(manyCandles)
      expect(useSignalStore.getState().index_ohlc.length).toBeLessThanOrEqual(10000)
    })

    it('rejects stale backend data', () => {
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-06-01T10:00', o: 100, h: 101, l: 99, c: 100 }])
      // Backend returns older candle — should be ignored
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-05-01T10:00', o: 90, h: 91, l: 89, c: 90 }])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)
      expect(useSignalStore.getState().index_ohlc[0].c).toBe(100)
    })

    it('accepts the full history when only a couple of live bars are held (bootstrap)', () => {
      const existing = [
        { time: '2024-06-01T09:55', o: 100, h: 101, l: 99, c: 100 },
        { time: '2024-06-01T10:00', o: 100, h: 102, l: 98, c: 101 },
      ]
      useSignalStore.getState().mergeIndexOhlc(existing)
      // Backend returns overlapping candles + newer ones
      const incoming = [
        { time: '2024-06-01T09:50', o: 99, h: 100, l: 98, c: 99 },
        { time: '2024-06-01T09:55', o: 100, h: 101, l: 99, c: 100 },
        { time: '2024-06-01T10:00', o: 101, h: 103, l: 98, c: 102 },
        { time: '2024-06-01T10:05', o: 102, h: 104, l: 101, c: 103 },
        { time: '2024-06-01T10:10', o: 103, h: 105, l: 102, c: 104 },
      ]
      useSignalStore.getState().mergeIndexOhlc(incoming)
      const result = useSignalStore.getState().index_ohlc
      // 2026-11-03: two live bars must NOT block the REST payload — dropping it
      // left the chart with a handful of candles and visible gaps.
      expect(result).toHaveLength(5)
      expect(result[0].time).toBe('2024-06-01T09:50')
      expect(result[result.length - 1].c).toBe(104)
      expect(result[2].h).toBe(103) // 10:00 high updated 102→103
    })

    it('ignores incoming candles older than an established history', () => {
      const base = Date.parse('2024-06-01T03:45:00Z')
      const existing = Array.from({ length: 150 }, (_, i) => ({
        time: new Date(base + i * 5 * 60000).toISOString().replace('.000Z', ''),
        o: 100, h: 101, l: 99, c: 100,
      }))
      useSignalStore.getState().mergeIndexOhlc(existing)
      useSignalStore.getState().mergeIndexOhlc([
        { time: '2024-06-01T03:40:00', o: 1, h: 1, l: 1, c: 1 },
      ])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(150)
    })

    it('handles initial load where single SSE candle arrives before REST history batch', () => {
      // 1. Single SSE candle arrives first
      useSignalStore.getState().mergeIndexOhlc([
        { time: '2024-06-01T10:00', o: 100, h: 101, l: 99, c: 100 }
      ])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)

      // 2. REST history batch arrives later, containing earlier candles and the live candle
      const history = [
        { time: '2024-06-01T09:45', o: 98, h: 99, l: 97, c: 98 },
        { time: '2024-06-01T09:50', o: 99, h: 100, l: 98, c: 99 },
        { time: '2024-06-01T09:55', o: 100, h: 101, l: 99, c: 100 },
        { time: '2024-06-01T10:00', o: 100, h: 102, l: 99, c: 101 }, // live candle in history
      ]
      useSignalStore.getState().mergeIndexOhlc(history)
      const result = useSignalStore.getState().index_ohlc

      // The store should have ALL 4 candles, keeping the live SSE version for the last candle (close=100, high=101)
      expect(result).toHaveLength(4)
      expect(result[0].time).toBe('2024-06-01T09:45')
      expect(result[3].time).toBe('2024-06-01T10:00')
      expect(result[3].c).toBe(100) // preserved SSE close
      expect(result[3].h).toBe(101) // preserved SSE high
    })

    it('handles repeated updates to the same candle', () => {
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-06-01T10:00', o: 100, h: 101, l: 99, c: 100 }])
      for (let i = 0; i < 10; i++) {
        useSignalStore.getState().mergeIndexOhlc([
          { time: '2024-06-01T10:00', o: 100, h: 101 + i, l: 99, c: 100 + i }
        ])
      }
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)
      expect(useSignalStore.getState().index_ohlc[0].c).toBe(109)
      expect(useSignalStore.getState().index_ohlc[0].h).toBe(110)
    })

    it('handles empty or null incoming gracefully', () => {
      useSignalStore.getState().mergeIndexOhlc([{ time: '2024-06-01T10:00', o: 100, h: 101, l: 99, c: 100 }])
      useSignalStore.getState().mergeIndexOhlc(null)
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)
      useSignalStore.getState().mergeIndexOhlc([])
      expect(useSignalStore.getState().index_ohlc).toHaveLength(1)
    })

    it('handles consecutive 5-minute candles correctly', () => {
      // Simulate the real-world pattern: backend returns 3 candles
      const batch1 = [
        { time: '2024-06-01T09:55', o: 100, h: 101, l: 99, c: 100 },
        { time: '2024-06-01T10:00', o: 100, h: 102, l: 98, c: 101 },
        { time: '2024-06-01T10:05', o: 101, h: 103, l: 100, c: 102 },
      ]
      useSignalStore.getState().mergeIndexOhlc(batch1)
      expect(useSignalStore.getState().index_ohlc).toHaveLength(3)

      // Next poll: same 3 candles with 10:05 updated + 1 new
      const batch2 = [
        { time: '2024-06-01T09:55', o: 100, h: 101, l: 99, c: 100 },
        { time: '2024-06-01T10:00', o: 100, h: 102, l: 98, c: 101 },
        { time: '2024-06-01T10:05', o: 101, h: 104, l: 100, c: 103 },
        { time: '2024-06-01T10:10', o: 103, h: 105, l: 102, c: 104 },
      ]
      useSignalStore.getState().mergeIndexOhlc(batch2)
      const r2 = useSignalStore.getState().index_ohlc
      expect(r2).toHaveLength(4)
      expect(r2[2].h).toBe(104) // 10:05 high updated from 103→104
      expect(r2[3].c).toBe(104) // New candle appended
    })
  })

  it('reset restores defaults', () => {
    useSignalStore.getState().update({ latest: { signal: 'SELL' }, history: [{ id: 1 }] })
    useSignalStore.getState().reset()
    const s = useSignalStore.getState()
    expect(s.latest).toEqual({})
    expect(s.history).toEqual([])
    expect(s.options_smc).toEqual({})
  })
})

describe('signalStore.patchLivePremium', () => {
  beforeEach(() => {
    useSignalStore.setState({
      latest: {
        signal: 'BUY_CE',
        top_opportunity: { strike: 23600, type: 'CE', ltp: 80, ltp_source: 'BATCH' },
        price_provenance: { spot: 23610, entry_price: 80, entry_price_source: 'BATCH' },
      },
    })
  })

  it('updates the top_opportunity premium and provenance', () => {
    useSignalStore.getState().patchLivePremium(76.55)
    const latest = useSignalStore.getState().latest
    expect(latest.top_opportunity.ltp).toBe(76.55)
    expect(latest.top_opportunity.ltp_source).toBe('WS')
    expect(latest.price_provenance.entry_price).toBe(76.55)
    expect(latest.price_provenance.entry_price_source).toBe('WS')
    expect(latest.price_provenance.spot).toBe(23610) // untouched
  })

  it('is a no-op for the same price', () => {
    const before = useSignalStore.getState().latest
    useSignalStore.getState().patchLivePremium(80)
    expect(useSignalStore.getState().latest).toBe(before)
  })

  it('is a no-op without a top opportunity or a bad price', () => {
    useSignalStore.setState({ latest: { signal: 'NO_SIGNAL' } })
    const before = useSignalStore.getState().latest
    useSignalStore.getState().patchLivePremium(50)
    expect(useSignalStore.getState().latest).toBe(before)
    useSignalStore.getState().patchLivePremium(null)
    expect(useSignalStore.getState().latest).toBe(before)
  })
})

describe('signalStore.index_ohlc_rev', () => {
  beforeEach(() => useSignalStore.getState().reset())

  it('bumps on a history batch so the chart re-setData()s', () => {
    useSignalStore.getState().mergeIndexOhlc([
      { time: '2024-06-01T09:55', o: 1, h: 1, l: 1, c: 1 },
      { time: '2024-06-01T10:00', o: 1, h: 1, l: 1, c: 2 },
    ])
    const rev1 = useSignalStore.getState().index_ohlc_rev
    useSignalStore.getState().mergeIndexOhlc([
      { time: '2024-06-01T09:55', o: 1, h: 1, l: 1, c: 1 },
      { time: '2024-06-01T10:00', o: 1, h: 1, l: 1, c: 3 },
    ])
    expect(useSignalStore.getState().index_ohlc_rev).toBeGreaterThan(rev1)
  })

  it('does not bump for a single SSE candle (the chart fast path handles it)', () => {
    useSignalStore.getState().mergeIndexOhlc([
      { time: '2024-06-01T10:00', o: 1, h: 1, l: 1, c: 1 },
    ])
    const rev = useSignalStore.getState().index_ohlc_rev
    useSignalStore.getState().mergeIndexOhlc([
      { time: '2024-06-01T10:00', o: 1, h: 2, l: 1, c: 2 },
    ])
    expect(useSignalStore.getState().index_ohlc_rev).toBe(rev)
  })
})

describe('signalStore.mergeIndexOhlc bootstrap', () => {
  beforeEach(() => useSignalStore.getState().reset())

  it('merges a much larger history even when a partial one is held', () => {
    const base = Date.parse('2026-11-03T03:45:00Z')
    // 120 bars of "today" already in the store (e.g. after a partial session)
    const partial = Array.from({ length: 120 }, (_, i) => ({
      time: new Date(base + i * 5 * 60000).toISOString().replace('.000Z', ''),
      o: 1, h: 2, l: 1, c: 1,
    }))
    useSignalStore.getState().mergeIndexOhlc(partial)
    // the bootstrap payload is 1000 bars starting 20 days earlier
    const full = Array.from({ length: 1000 }, (_, i) => ({
      time: new Date(base - 20 * 86400000 + i * 5 * 60000).toISOString().replace('.000Z', ''),
      o: 1, h: 2, l: 1, c: 1,
    }))
    useSignalStore.getState().mergeIndexOhlc(full)
    expect(useSignalStore.getState().index_ohlc.length).toBeGreaterThan(900)
  })
})
