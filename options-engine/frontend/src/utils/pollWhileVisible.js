// Drop-in replacement for `setInterval` used by every analytics/dashboard
// polling effect in this app. None of those call sites checked
// `document.hidden`, so a backgrounded browser tab kept firing every poll at
// full cadence forever — pure wasted requests since the user can't see the
// result. This wraps the same interval but skips the fetch while the tab is
// hidden, and fires an immediate catch-up refresh when the tab regains
// visibility, but only if a full interval has actually elapsed since the
// last run.
//
// That debounce matters: some embedding/automation contexts (headless
// browser drivers, certain OS-level compositing) fire `visibilitychange`
// far more often than a real user actually switches tabs — verified in this
// app's own dev preview, where `document.hidden` was observed flipping every
// ~2s with no real user interaction. Without the elapsed-time guard, every
// one of those spurious toggles would trigger an immediate `fn()` call,
// turning a 20s/120s poll into an effective ~2s poll — worse than no fix at
// all. Guarding on elapsed time means a real "tab was backgrounded for a
// while, refresh now" transition still fires immediately, but rapid/no-op
// toggles are ignored.
//
// Usage (same shape as the `setInterval`/`clearInterval` pattern it
// replaces):
//   useEffect(() => {
//     refresh()
//     const stop = pollWhileVisible(refresh, 20000)
//     return stop
//   }, [refresh])
export function pollWhileVisible(fn, intervalMs) {
  let lastRun = Date.now()

  const id = setInterval(() => {
    if (document.hidden) return
    lastRun = Date.now()
    fn()
  }, intervalMs)

  const onVisibilityChange = () => {
    if (document.hidden) return
    if (Date.now() - lastRun < intervalMs) return
    lastRun = Date.now()
    fn()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)

  return () => {
    clearInterval(id)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
