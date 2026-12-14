/**
 * comparePercentiles — build the per-fund, per-metric percentile map used by the
 * matrix heat and the percentile strip, from up to three sources in priority
 * order:
 *
 *   1. `reference.percentiles` — computed from the same cache as the matrix,
 *      each fund ranked **within its own category + plan cohort**;
 *   2. each fund's stored `percentile_snapshot` (engine-computed) — fills any
 *      metric the live cohort could not rank, so the grid is never half-empty;
 *   3. any successful `peer-analysis` (adds rank detail).
 *
 * Every entry also carries the fund's **raw value** for that metric, so the
 * matrix tooltip can show "value · percentile" without re-threading the matrix.
 * Nothing is invented: a metric with no percentile in any source is simply
 * absent, and the UI renders a deliberate neutral tint for it.
 */

export function quartileOfPercentile(pct) {
  if (pct == null || !Number.isFinite(Number(pct))) return null
  const p = Number(pct)
  if (p >= 75) return 1
  if (p >= 50) return 2
  if (p >= 25) return 3
  return 4
}

export function buildPeerByCode(comparison, peerAnalysis = {}) {
  const ref = comparison?.reference
  const out = {}

  // Raw values per metric per code (from the comparison matrix).
  const values = {}
  for (const m of (comparison?.metrics ?? [])) {
    values[m.metric_name] = m.values || {}
  }
  const rawOf = (metric, code) => values?.[metric]?.[code] ?? null

  // n_peers may be per-group when the compared funds span categories.
  const peerCount = (code) => {
    const groups = ref?.groups
    if (Array.isArray(groups)) {
      const g = groups.find((x) => (x.fund_codes || []).includes(code))
      if (g) return g.n_peers ?? null
    }
    return ref?.n_peers ?? null
  }

  for (const [metric, map] of Object.entries(ref?.percentiles || {})) {
    for (const [code, pct] of Object.entries(map || {})) {
      if (pct == null) continue
      if (!out[code]) out[code] = { byMetric: {} }
      out[code].byMetric[metric] = {
        metric,
        value: rawOf(metric, code),
        percentile: pct,
        quartile: quartileOfPercentile(pct),
        n_peers: peerCount(code),
        source: 'cohort',
      }
    }
  }

  for (const f of (comparison?.funds ?? [])) {
    const code = String(f.scheme_code)
    const snap = f.percentile_snapshot
    if (!snap || typeof snap !== 'object') continue
    for (const [metric, pct] of Object.entries(snap)) {
      if (metric.startsWith('_') || pct == null) continue
      if (out[code]?.byMetric?.[metric]) continue // live cohort percentile wins
      if (!out[code]) out[code] = { byMetric: {} }
      out[code].byMetric[metric] = {
        metric,
        value: rawOf(metric, code),
        percentile: Number(pct),
        quartile: quartileOfPercentile(pct),
        n_peers: null,
        source: 'engine_snapshot',
      }
    }
  }

  for (const [code, info] of Object.entries(peerAnalysis || {})) {
    if (!info?.byMetric) continue
    out[code] = { byMetric: { ...(out[code]?.byMetric || {}), ...info.byMetric } }
  }

  return out
}
