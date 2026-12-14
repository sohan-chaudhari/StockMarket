/**
 * savedViews — localStorage-backed persistence for user "saved objects":
 * reusable Screener configurations and a fund Watchlist.
 *
 * Every function is null-safe and never throws: a missing/browser-less
 * localStorage, corrupt JSON, quota errors or malformed payloads all degrade
 * to empty results / nulls so callers never crash. No server state is implied.
 */

export const SCREENS_KEY = 'leveraged.saved_screens'
export const WATCHLIST_KEY = 'leveraged.watchlist'

/* ── storage primitives ─────────────────────────────────────── */

function storage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    /* access can throw in sandboxed/private contexts */
  }
  return null
}

function readJson(key, fallback) {
  try {
    const store = storage()
    if (!store) return fallback
    const raw = store.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed == null ? fallback : parsed
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try {
    const store = storage()
    if (!store) return false
    store.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function makeId(prefix) {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID()}`
    }
  } catch {
    /* fall through */
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function nowIso() {
  try {
    return new Date().toISOString()
  } catch {
    return ''
  }
}

function asArray(value) {
  return Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : []
}

function asString(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value)
}

/* ── Saved screens ──────────────────────────────────────────── */

/**
 * Deep-sanitize a JSON-safe value: strings are trimmed (dropping empties),
 * finite numbers / booleans are kept, arrays and plain objects are recursed
 * (bounded depth) and empty containers collapse to `undefined` so they are
 * omitted. Anything else (functions, symbols, undefined) is dropped.
 */
function sanitizeValue(value, depth = 0) {
  if (value == null) return undefined
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean') return value
  if (depth > 3) return undefined
  if (Array.isArray(value)) {
    const arr = value.map((v) => sanitizeValue(v, depth + 1)).filter((v) => v !== undefined)
    return arr.length ? arr : undefined
  }
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      const clean = sanitizeValue(v, depth + 1)
      if (clean !== undefined) out[k] = clean
    }
    return Object.keys(out).length ? out : undefined
  }
  return undefined
}

/**
 * Persist a screener filter payload. Legacy screens used flat
 * `search` / `category` / `planType` keys; the Screener 2.0 payload extends
 * this with arrays (`categories`, `amcs`, `capBuckets`), nested `ranges` and a
 * `formula` object. All forms are preserved as long as they are JSON-safe.
 */
function sanitizeFilters(filters) {
  const f = filters && typeof filters === 'object' ? filters : {}
  const out = {}
  const cleaned = sanitizeValue(f)
  if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned)) {
    Object.assign(out, cleaned)
  }
  return out
}

function sanitizeSort(sort) {
  const s = sort && typeof sort === 'object' ? sort : {}
  const out = {}
  if (asString(s.key).trim()) out.key = asString(s.key).trim()
  if (s.dir === 'asc' || s.dir === 'desc') out.dir = s.dir
  return out
}

/** All saved screens, newest first. */
export function listScreens() {
  const screens = asArray(readJson(SCREENS_KEY, []))
  return screens.slice().reverse()
}

/** Persist a new screen. Returns the stored screen, or null on failure. */
export function saveScreen({ name, note, filters, sort } = {}) {
  try {
    const existing = asArray(readJson(SCREENS_KEY, []))
    const screen = {
      id: makeId('screen'),
      name: asString(name).trim() || 'Untitled screen',
      note: asString(note).trim(),
      filters: sanitizeFilters(filters),
      sort: sanitizeSort(sort),
      created_at: nowIso(),
      updated_at: nowIso(),
    }
    const ok = writeJson(SCREENS_KEY, [...existing, screen])
    return ok ? screen : null
  } catch {
    return null
  }
}

/** Remove a screen by id. Returns true if something was removed. */
export function removeScreen(id) {
  try {
    if (id == null) return false
    const existing = asArray(readJson(SCREENS_KEY, []))
    const next = existing.filter((s) => s.id !== id)
    if (next.length === existing.length) return false
    return writeJson(SCREENS_KEY, next)
  } catch {
    return false
  }
}

/** Rename a screen. Returns the updated screen, or null if not found. */
export function renameScreen(id, name) {
  try {
    if (id == null) return null
    const existing = asArray(readJson(SCREENS_KEY, []))
    let updated = null
    const next = existing.map((s) => {
      if (s.id !== id) return s
      updated = { ...s, name: asString(name).trim() || s.name || 'Untitled screen', updated_at: nowIso() }
      return updated
    })
    if (!updated) return null
    return writeJson(SCREENS_KEY, next) ? updated : null
  } catch {
    return null
  }
}

function encodeBase64Url(value) {
  try {
    const json = JSON.stringify(value)
    if (typeof btoa !== 'function') return ''
    return btoa(encodeURIComponent(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  } catch {
    return ''
  }
}

/**
 * Encode an arbitrary screen snapshot for the URL (UX-010).
 *
 * The Screener keeps its filters in the URL as `?f=<this>` so a view is shareable and survives
 * back/forward. Same encoding as the named-screen share link, so one decoder serves both.
 */
export function encodeScreenSnapshot(value) {
  return encodeBase64Url(value)
}

/** Decode the `s` share parameter produced by `screenShareUrl`. Null on failure. */
export function decodeScreenParam(value) {  try {
    if (typeof value !== 'string' || !value || typeof atob !== 'function') return null
    let b64 = value.replace(/-/g, '+').replace(/_/g, '/')
    while (b64.length % 4) b64 += '='
    const parsed = JSON.parse(decodeURIComponent(atob(b64)))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** Absolute shareable URL for a screen id; embeds a snapshot so it works cross-device. */
export function screenShareUrl(id) {  try {
    const origin =
      typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : ''
    const base = `${origin}/screener`
    if (id == null) return base
    const screen = listScreens().find((s) => s.id === id)
    if (!screen) return `${base}?screen=${encodeURIComponent(id)}`
    const encoded = encodeBase64Url(screen)
    return `${base}?screen=${encodeURIComponent(screen.id)}${encoded ? `&s=${encoded}` : ''}`
  } catch {
    return '/screener'
  }
}

/* ── Watchlist ──────────────────────────────────────────────── */

function schemeCodeOf(fund) {  if (!fund || typeof fund !== 'object') return null
  const raw = fund.scheme_code ?? fund.schemeCode ?? fund.scheme_id ?? fund.id
  if (raw == null || raw === '') return null
  return String(raw)
}

/** All saved funds, most recently added first. */
export function listWatchlist() {
  const funds = asArray(readJson(WATCHLIST_KEY, []))
  return funds.slice().reverse()
}

/** Add (or refresh) a fund. Returns the stored entry, or null on failure. */
export function addToWatchlist(fund) {
  try {
    const code = schemeCodeOf(fund)
    if (!code) return null
    const existing = asArray(readJson(WATCHLIST_KEY, []))
    const prior = existing.find((f) => schemeCodeOf(f) === code)
    const entry = {
      scheme_code: code,
      scheme_name: asString(fund.scheme_name ?? fund.schemeName ?? prior?.scheme_name) || `Fund ${code}`,
      amc_short_name: asString(fund.amc_short_name ?? prior?.amc_short_name),
      sebi_category: asString(fund.sebi_category ?? prior?.sebi_category),
      plan_type: asString(fund.plan_type ?? prior?.plan_type),
      composite_score: fund.legacy_composite_score ?? fund.composite_score ?? prior?.composite_score ?? null,
      tier: fund.tier ?? prior?.tier ?? null,
      tier_display: fund.tier_display ?? prior?.tier_display ?? null,
      tier_score: fund.tier_score ?? prior?.tier_score ?? null,
      added_at: prior?.added_at || nowIso(),
    }
    const next = prior
      ? existing.map((f) => (schemeCodeOf(f) === code ? entry : f))
      : [...existing, entry]
    return writeJson(WATCHLIST_KEY, next) ? entry : null
  } catch {
    return null
  }
}

/** Remove a fund by scheme code. Returns true if something was removed. */
export function removeFromWatchlist(schemeCode) {
  try {
    const code = schemeCodeOf({ scheme_code: schemeCode })
    if (!code) return false
    const existing = asArray(readJson(WATCHLIST_KEY, []))
    const next = existing.filter((f) => schemeCodeOf(f) !== code)
    if (next.length === existing.length) return false
    return writeJson(WATCHLIST_KEY, next)
  } catch {
    return false
  }
}

/** Whether a scheme code is currently saved. */
export function isInWatchlist(schemeCode) {
  try {
    const code = schemeCodeOf({ scheme_code: schemeCode })
    if (!code) return false
    return asArray(readJson(WATCHLIST_KEY, [])).some((f) => schemeCodeOf(f) === code)
  } catch {
    return false
  }
}
