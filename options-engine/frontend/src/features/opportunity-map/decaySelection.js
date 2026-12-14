/**
 * Stable selection for the Time Decay Intelligence table.
 *
 * The projection is regenerated every signal cycle and, since 2026-11-03, its
 * `current_premium` / `decay_pct` are patched from the websocket at ~2.5 Hz.
 * Sorting by a value that ticks makes rows jump in and out of the top-5
 * ("strikes coming and going"). Selection is therefore driven by a *stable*
 * score (the server-computed selling score, which premium patches never touch),
 * membership is carried across renders, and a challenger only displaces an
 * incumbent when it wins by `margin`.
 *
 * Pure function so the behaviour is unit-testable.
 */

export const DEFAULT_MARGIN = 6

export function rowKey(row) {
  return `${Number(row?.strike)}|${row?.option_type}`
}

function passesFilters(row, filters) {
  switch (filters?.itm_threshold) {
    case 'itm_20':
      if (!(Number(row.prob_itm) <= 20)) return false
      break
    case 'itm_50':
      if (!(Number(row.prob_itm) <= 50)) return false
      break
    default:
      break
  }
  switch (filters?.decay_threshold) {
    case 'decay_60':
      if (!(Number(row.decay_pct) >= 60)) return false
      break
    case 'decay_80':
      if (!(Number(row.decay_pct) >= 80)) return false
      break
    default:
      break
  }
  return true
}

/** Stable ranking: selling score desc, strike asc. Never uses a live field. */
export function rankRows(rows) {
  return rows.slice().sort((a, b) => {
    const sa = Number(a?.selling_score ?? 0)
    const sb = Number(b?.selling_score ?? 0)
    if (sb !== sa) return sb - sa
    return Number(a?.strike ?? 0) - Number(b?.strike ?? 0)
  })
}

/**
 * @param {Array} rows        projection rows (all_projections)
 * @param {Object} filters    { itm_threshold, decay_threshold }
 * @param {Array}  prevKeys   keys shown on the previous render (may be empty)
 * @param {number} limit      how many rows to show
 * @param {number} margin     how much a challenger must beat an incumbent by
 * @returns {{ rows: Array, keys: Array }} selection in display order
 */
export function selectDecayRows(rows, filters, prevKeys = [], limit = 5, margin = DEFAULT_MARGIN) {
  const all = Array.isArray(rows) ? rows : []
  const eligible = all.filter((r) => passesFilters(r, filters))
  if (!eligible.length) return { rows: [], keys: [] }

  const byKey = new Map(eligible.map((r) => [rowKey(r), r]))
  const ranked = rankRows(eligible)

  // Keep incumbents that are still eligible, in stable ranking order.
  const kept = prevKeys.filter((k) => byKey.has(k))

  // A challenger must beat the weakest incumbent by `margin` to displace it.
  let floor = -Infinity
  if (kept.length >= limit) {
    const keptScores = kept.map((k) => Number(byKey.get(k).selling_score ?? 0))
    floor = Math.min(...keptScores) + margin
  }

  const chosen = []
  for (const key of kept) chosen.push(byKey.get(key))
  for (const row of ranked) {
    if (chosen.length >= limit) break
    const key = rowKey(row)
    if (chosen.some((r) => rowKey(r) === key)) continue
    if (Number(row.selling_score ?? 0) < floor) continue
    chosen.push(row)
  }

  const selected = rankRows(chosen.slice(0, limit))
  return { rows: selected, keys: selected.map(rowKey) }
}
