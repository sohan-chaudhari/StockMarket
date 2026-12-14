import { useEffect, useState } from 'react'
import { fetchSpot } from '../../services/analyticsApi'
import { pollWhileVisible } from '../../utils/pollWhileVisible'

// Before this hook, ContextBar plus each of GEX/DEX/VEX/Charm/Flow polled
// fetchOiHeatmap independently every 5s solely to read `spot` — up to six
// identical in-flight requests for the same number. This module-level
// singleton runs ONE poll per symbol no matter how many components subscribe,
// and hands every subscriber the same cached value.
//
// 2026-11-03 (Phase 6): the shared poll now hits the tiny /spot endpoint
// instead of the full OI heatmap, runs every 15 s (spot is analytical context,
// not a tick feed), and pauses when the tab is hidden.
const shared = { symbol: null, spot: null, timer: null, subscribers: new Set(), refCount: 0 }

function notify() {
  for (const fn of shared.subscribers) fn(shared.spot)
}

async function poll() {
  if (!shared.symbol) return
  try {
    const d = await fetchSpot(shared.symbol)
    if (d?.spot != null) { shared.spot = d.spot; notify() }
  } catch { /* keep last good value; a transient miss shouldn't blank the ruler */ }
}

function ensurePolling(symbol) {
  if (shared.symbol !== symbol) {
    // Symbol changed globally — a cached spot from the old symbol is invalid.
    shared.symbol = symbol
    shared.spot = null
    notify()
    poll()
  }
  if (!shared.timer) shared.timer = pollWhileVisible(poll, 15000)
}

// Returns the current spot for the given symbol, or null until the first poll
// lands.
export default function useSharedSpot(symbol) {
  const [spot, setSpot] = useState(shared.symbol === symbol ? shared.spot : null)

  useEffect(() => {
    const cb = (s) => setSpot(s)
    shared.subscribers.add(cb)
    shared.refCount += 1
    ensurePolling(symbol)
    // Sync immediately in case another subscriber already has a value cached.
    setSpot(shared.symbol === symbol ? shared.spot : null)

    return () => {
      shared.subscribers.delete(cb)
      shared.refCount -= 1
      if (shared.refCount === 0 && shared.timer) {
        shared.timer()
        shared.timer = null
      }
    }
  }, [symbol])

  return spot
}
