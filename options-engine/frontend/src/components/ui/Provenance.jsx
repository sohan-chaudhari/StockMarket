import React, { useEffect, useState } from 'react'

/**
 * Provenance-aware data surfaces (TB-05 / IS-04).
 *
 * The roadmap blocked these two tasks on the backend, and the backend was the right
 * place to unblock them: only it knows when a payload was computed and why it is empty.
 * `routes_analytics.py` now stamps every analytics GET with
 *
 *   provenance: { served_at, source, live, as_of, age_secs, stale, missing_reason }
 *
 * and these two components are the UI half of that contract.
 *
 * `AsOf` renders the panel's data age and, when the chain is older than one refresh
 * cycle, says so — in text and in an `aria-live` region, because "this number is from
 * four minutes ago" is exactly the kind of thing a screen-reader user must not miss.
 *
 * `DataUnavailable` replaces the bare `—` with the reason the value is missing. It
 * never invents a reason: when the payload carries none, it renders the dash and
 * nothing else.
 */

const REASONS = {
  cold_cache: {
    short: 'cold cache',
    long: 'The analytics engine has not produced a cycle yet for this symbol — the panel fills in on the next 3-minute cycle.',
  },
  no_data: {
    short: 'no data',
    long: 'The request succeeded but returned no rows for this selection.',
  },
  upstream_unavailable: {
    short: 'source unavailable',
    long: 'The upstream chain or broker feed did not answer, so this panel has nothing to show right now.',
  },
}

export function reasonText(reason, { short = false } = {}) {
  if (!reason) return null
  const entry = REASONS[reason]
  if (!entry) return short ? String(reason) : `Missing because: ${reason}.`
  return short ? entry.short : entry.long
}

/** Data age / staleness line for a panel that has a provenance object. */
export function AsOf({ provenance, label = 'Data as of', style }) {
  // 2026-11-02: the age used to be a frozen snapshot of the `age_secs` the
  // server computed at response time. If polling stopped (auth expiry, 500s,
  // offline) the header kept claiming "12s ago" over hour-old data. The age is
  // now recomputed locally from `as_of` every second.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 1000)
    return () => clearInterval(id)
  }, [])

  if (!provenance) return null
  const { as_of: asOf, age_secs: age, stale, live, state } = provenance

  let when = null
  let liveAge = age
  if (asOf) {
    const parsed = Date.parse(asOf)
    if (!Number.isNaN(parsed)) {
      when = new Date(parsed).toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      })
      liveAge = Math.max(0, Math.round((Date.now() - parsed) / 1000))
    }
  }

  const parts = []
  if (liveAge != null && Number.isFinite(liveAge)) {
    parts.push(liveAge < 90 ? `${liveAge}s ago` : `${Math.round(liveAge / 60)}m ago`)
  }
  if (!live) parts.push('cold cache')
  if (state && state !== 'LIVE') parts.push(state.toLowerCase())

  const isStale = liveAge != null ? liveAge > 180 : !!stale
  const caption = when ? `${label} ${when}` : 'Awaiting first data cycle'

  return (
    <span
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
        fontSize: 'var(--type-micro)',
        color: isStale || !when ? 'var(--color-warning)' : 'var(--text-muted)',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      <span>{caption}</span>
      {parts.length ? <span>({parts.join(' · ')})</span> : null}
      {isStale && when ? (
        <span role="status" aria-live="polite" style={{ fontWeight: 600 }}>
          — previous cycle
        </span>
      ) : null}
    </span>
  )
}

/** A dash that explains itself. Renders the em dash plus the reason when known. */
export function DataUnavailable({ reason, compact = true, style }) {
  const text = reasonText(reason)
  return (
    <span
      title={text || undefined}
      aria-label={text || 'Data unavailable'}
      style={{
        color: 'var(--text-muted)',
        borderBottom: text ? '1px dotted var(--text-muted)' : 'none',
        cursor: text ? 'help' : 'default',
        ...style,
      }}
    >
      —
      {!compact && text ? (
        <span style={{ marginLeft: '0.3rem', fontSize: 'var(--type-micro)' }}>
          ({reasonText(reason, { short: true })})
        </span>
      ) : null}
    </span>
  )
}

export default AsOf
