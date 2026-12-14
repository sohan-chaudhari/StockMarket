/**
 * telemetry — a dependency-free RUM for LEVERAGE (UX-041).
 *
 * The UX audit's most consequential gap was that **nothing measured the experience**. There was no
 * p75 INP, no LCP, no route timing and no task events, so an improvement could only be *asserted*.
 * This module closes that gap with the browser's own `PerformanceObserver` — no `web-vitals`
 * dependency, no bundle cost worth measuring, no schema change.
 *
 * Design rules:
 *   * **Never throw and never block.** Every path is guarded; a telemetry failure must be invisible.
 *   * **Fire-and-forget.** Samples are buffered and flushed with `fetch(keepalive: true)` on
 *     `pagehide`/tab-hide and every 30 s. The server answers 202 and swallows its own errors.
 *   * **Opt-outable.** `localStorage['mfv1:telemetry:off'] = '1'` disables it for a user or a test.
 *   * **Thresholds are the published ones** (web.dev): INP good ≤ 200 ms, LCP good ≤ 2 500 ms,
 *     CLS good ≤ 0.1. They are reported, not enforced.
 */

const OFF_KEY = 'mfv1:telemetry:off'
const FLUSH_MS = 30000
const MAX_BUFFER = 60

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api/v1'

let buffer = []
let events = []
let started = false
let timer = null

/** Collapse route params to a stable label: `/funds/123` → `/funds/:code`. */
export function routeLabel(pathname) {
  if (typeof pathname !== 'string' || !pathname) return '/'
  const parts = pathname.split('/').filter(Boolean)
  return '/' + parts
    .map((seg) => (
      // A numeric id, an AMFI scheme code, or a uuid — all are "an id", not a distinct route.
      // `\d+` (not `\d{3,}`) because AMC ids are small integers like `/amc/7`.
      /^\d+$/.test(seg) || /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(seg) ? ':id' : seg
    ))
    .join('/')
}

function disabled() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(OFF_KEY) === '1'
  } catch {
    return false
  }
}

/** Buffer a browser measurement. Safe to call with anything. */
export function record(metric, value, route) {
  if (disabled()) return
  const v = Number(value)
  if (!Number.isFinite(v) || v < 0) return
  if (buffer.length >= MAX_BUFFER) buffer.shift()
  buffer.push({ metric: String(metric).slice(0, 24), route: route || routeLabel(currentPath()), value: Math.round(v * 100) / 100 })
}

/** Buffer a task event (e.g. `compare.created`, `error.shown`, `retry.clicked`). */
export function trackEvent(name) {
  if (disabled()) return
  if (events.length >= MAX_BUFFER) events.shift()
  events.push(String(name).slice(0, 48))
}

function currentPath() {
  try {
    return window.location.pathname + window.location.search
  } catch {
    return '/'
  }
}

/** Send everything buffered. Fire-and-forget; never throws. */
export function flush() {
  if (disabled()) return
  if (buffer.length === 0 && events.length === 0) return
  const payload = JSON.stringify({ metrics: buffer, events })
  buffer = []
  events = []
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      // `sendBeacon` survives a page unload, which is exactly when the last samples arrive.
      const blob = new Blob([payload], { type: 'application/json' })
      if (navigator.sendBeacon(`${BASE_URL}/monitoring/ux-metrics`, blob)) return
    }
    fetch(`${BASE_URL}/monitoring/ux-metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
      credentials: 'include',
    }).catch(() => {})
  } catch {
    /* a dropped sample is not a problem worth surfacing */
  }
}

function observe(type, cb, opts) {
  try {
    if (typeof PerformanceObserver === 'undefined') return
    const obs = new PerformanceObserver((list) => {
      try {
        cb(list.getEntries())
      } catch {
        /* ignore */
      }
    })
    obs.observe({ type, buffered: true, ...(opts || {}) })
  } catch {
    /* unsupported entry type — fine */
  }
}

/**
 * Start collection. Idempotent. Call once at boot.
 */
export function initTelemetry() {
  if (started || disabled() || typeof window === 'undefined') return
  started = true

  // ── Core Web Vitals ─────────────────────────────────────────────────────────
  let lcp = 0
  observe('largest-contentful-paint', (entries) => {
    const last = entries[entries.length - 1]
    if (last) lcp = last.startTime
  })
  // LCP is finalised when the page is hidden / the user interacts.
  const finaliseLcp = () => { if (lcp > 0) record('lcp', lcp) }

  let cls = 0
  observe('layout-shift', (entries) => {
    for (const e of entries) if (!e.hadRecentInput) cls += e.value
  })

  // INP proxy: the longest interaction duration so far, per route.
  let inp = 0
  observe('event', (entries) => {
    for (const e of entries) if (e.duration > inp) inp = e.duration
  }, { durationThreshold: 40 })

  observe('first-input', (entries) => {
    const e = entries[0]
    if (e && e.duration > inp) inp = e.duration
  })

  observe('paint', (entries) => {
    for (const e of entries) {
      if (e.name === 'first-contentful-paint') record('fcp', e.startTime)
    }
  })

  observe('navigation', (entries) => {
    const nav = entries[0]
    if (nav) {
      record('ttfb', nav.responseStart - nav.startTime)
      record('route_ms', nav.duration)
    }
  })

  // ── Route transitions ───────────────────────────────────────────────────────
  // Patch the History API so a client-side navigation is timed without touching every page.
  try {
    let navStart = performance.now()
    const wrap = (fn) => function wrapped(...args) {
      navStart = performance.now()
      return fn.apply(this, args)
    }
    history.pushState = wrap(history.pushState)
    history.replaceState = wrap(history.replaceState)
    window.addEventListener('popstate', () => { navStart = performance.now() })

    // Report the route's time-to-paint on the frame after the route renders.
    const reportRoute = () => {
      const ms = performance.now() - navStart
      if (ms > 0 && ms < 60000) record('route_ms', ms, routeLabel(currentPath()))
    }
    const origPush = history.pushState
    void origPush
    window.addEventListener('mfv1:route-rendered', reportRoute)
  } catch {
    /* history patching is best-effort */
  }

  // ── Finalise + flush ────────────────────────────────────────────────────────
  const onHide = () => {
    finaliseLcp()
    record('cls', cls)
    if (inp > 0) record('inp', inp)
    flush()
  }
  window.addEventListener('pagehide', onHide)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onHide()
  })

  timer = setInterval(() => {
    record('cls', cls)
    if (inp > 0) record('inp', inp)
    flush()
  }, FLUSH_MS)
  if (timer && typeof timer.unref === 'function') timer.unref()
}

/** Test/ops helper. */
export function stopTelemetry() {
  if (timer) clearInterval(timer)
  started = false
}
