import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchChainAnalytics, fetchIvRank } from '../../../services/analyticsApi'
import { getAuthHeaders } from '../../../services/authApi'
import { API } from '../../../constants/api'
import LoadingSkeleton from '../LoadingSkeleton'
import InsightBanner from '../InsightBanner'
import { buildupTone, moneynessColor } from '../lexicon'
import { colors as themeColors } from '../../../utils/theme'
import { DataUnavailable } from '../../../components/ui/Provenance'

const CALL_COLOR = themeColors.call
const PUT_COLOR = themeColors.put

// Signal-direction colors (buildup dot, synthetic-futures premium sign) are
// derived from lexicon.js's tone vocabulary via this local hex map, keeping
// them visually distinct from the genuine call/put instrument colors above.
const TONE_TO_HEX = {
  bullish: 'var(--signal-bullish)',
  bearish: 'var(--signal-bearish)',
  neutral: 'var(--signal-neutral)',
}
// Source of truth: scripts/engine/gex_engine.py LOT_SIZE_MAP
const LOT_SIZE_MAP = { NIFTY: 75, BANKNIFTY: 40, FINNIFTY: 75 }
// TB-03 / §10.3 DENSITY FLOOR — the chain previously ran at 0.55rem headers
// (8.8px) and 0.65rem cells (10.4px), well under the 12px floor the audit set, on
// the single most-read surface in the product. These three values are the only
// sizes the table uses now.
const CELL_PRIMARY = '0.8rem'    // strike, LTP — the numbers you actually trade off
const CELL_SECONDARY = '0.75rem' // greeks, IV, OI-change %, OI-bar labels
const CELL_HEADER = '0.8rem'     // column headers (>= the primary cell size, per §10 tier 7)

/**
 * True below 640px. Used to drop chain columns rather than let the table scroll
 * sideways — an options chain you have to pan is not a chain: you lose the strike
 * column and the entire PUTS half (S4, live audit 2026-10-30).
 */
function useNarrowViewport(maxWidth = 640) {
  const query = `(max-width: ${maxWidth}px)`
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false
  )
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined
    const mq = window.matchMedia(query)
    const onChange = () => setNarrow(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return narrow
}

const MIN_STRIKE_WINDOW = 5
const MAX_STRIKE_WINDOW = 40
const DEFAULT_STRIKE_WINDOW = 15

function fmtOi(oi, oiMode, lotSize) {
  if (oi == null) return null
  if (oiMode === 'PER_LOT') {
    const perLot = oi / lotSize
    return perLot.toLocaleString('en-IN', { maximumFractionDigits: 1 })
  }
  return Number(oi).toLocaleString('en-IN')
}

function fmtPop(pop) {
  return pop == null ? '—' : `${Number(pop).toFixed(1)}%`
}

// Delta/theta/vega read naturally at 2dp; gamma is routinely two orders of
// magnitude smaller (e.g. 0.0028) and rounds to 0.00 at 2dp, so it gets its
// own precision.
function fmtGreek(v, decimals = 2) {
  return v == null ? '—' : Number(v).toFixed(decimals)
}

// oi_change from the backend is an absolute contract delta, not a %. The
// prior-period OI is recoverable as oi - oi_change, so % change is a real
// derived figure (matches how every retail chain, incl. the Sensibull
// reference this redesign follows, computes "OI Chg%"), not a fabrication.
function oiChgPct(row) {
  if (!row || row.oi == null || row.oi_change == null) return null
  const prior = row.oi - row.oi_change
  if (prior <= 0) return null
  return (row.oi_change / prior) * 100
}

function fmtPct(v) {
  if (v == null) return '-'
  // `(-0.4).toFixed(0)` is "-0": a negative zero, printed with a "-" sign, for a
  // rounded value of zero. Round first, then decide the sign.
  const r = Math.round(v)
  if (r === 0) return '0%'
  return `${r > 0 ? '+' : ''}${r.toFixed(0)}%`
}

// The shared analyticsApi service only exposes fetchChainAnalytics(symbol) with no
// query-param support, so the expiry-scoped variants are fetched locally here using
// the same auth/error conventions as services/analyticsApi.js's internal _req helper.
async function fetchChainAnalyticsByExpiry(symbol, expiry) {
  const url = `${API.ANALYTICS_CHAIN(symbol)}?expiry=${encodeURIComponent(expiry)}`
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json', ...getAuthHeaders() } })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `GET ${url} failed: ${res.status}`)
  return json
}

async function fetchAvailableExpiries(symbol) {
  const data = await fetchChainAnalyticsByExpiry(symbol, 'list')
  return data.available_expiries || []
}

function fmtRelativeTime(isoString) {
  if (!isoString) return null
  const then = new Date(isoString).getTime()
  if (Number.isNaN(then)) return null
  const diffMs = Date.now() - then
  const diffMin = Math.floor(diffMs / 60000)
  if (diffMin < 1) return 'just now'
  if (diffMin === 1) return '1 min ago'
  if (diffMin < 60) return `${diffMin} min ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr === 1) return '1 hr ago'
  return `${diffHr} hrs ago`
}

// The "wall" visualization: a horizontal bar sized relative to the max OI
// visible in the current strike window, anchored at the edge nearest the
// Strike column so call and put bars visually converge toward ATM — the
// same in-row pattern Sensibull's option chain uses, adapted to this
// platform's existing teal(calls)/orange(puts) color convention (kept for
// consistency with every other analytics page built this session, rather
// than copying Sensibull's red/green literally).
function OiBarCell({ row, oiMode, lotSize, maxOi, side, align, bg, narrow }) {
  if (!row) return <td style={{ padding: '0.35rem 0.45rem', background: bg }} />
  // On a phone the bar is ~56px wide, so a lakh-grouped absolute OI ("55,63,740")
  // would be clipped by the bar's own overflow:hidden. Round to L/Cr instead —
  // the same convention the charts already use for axis ticks.
  const compactOi = (v) => {
    if (v == null) return null
    const n = Number(v)
    if (!Number.isFinite(n)) return null
    if (Math.abs(n) >= 1e7) return (n / 1e7).toFixed(2) + 'Cr'
    if (Math.abs(n) >= 1e5) return (n / 1e5).toFixed(1) + 'L'
    return Math.round(n).toLocaleString('en-IN')
  }
  const label = narrow ? compactOi(row.oi) : fmtOi(row.oi, oiMode, lotSize)
  const pct = maxOi > 0 && row.oi != null ? Math.min(100, (row.oi / maxOi) * 100) : 0
  const color = side === 'CE' ? CALL_COLOR : PUT_COLOR
  const anchor = align === 'right' ? 'right' : 'left'
  const gradientDir = anchor === 'right' ? 'to left' : 'to right'
  return (
    <td style={{ padding: '0.2rem 0.45rem', background: bg }}>
      {/* A faint full-width track gives the eye a fixed 0-100% reference frame;
          without it, a low-OI bar and an empty cell look identical. The fill
          itself uses a stronger near-edge gradient (fading toward the open
          end) plus a solid, full-opacity border at the exact fill boundary —
          the prior flat 15%-opacity fill with a 47%-opacity border was too
          close to the panel's own background to read at a glance. */}
      <div style={{
        position: 'relative', height: '21px', minWidth: '76px',
        background: 'rgba(255,255,255,0.04)', borderRadius: '3px', overflow: 'hidden',
      }}>
        {pct > 0 && (
          <div style={{
            position: 'absolute', top: 0, bottom: 0, [anchor]: 0,
            width: `${pct}%`, minWidth: '3px',
            background: `linear-gradient(${gradientDir}, ${color}5c, ${color}24)`,
            borderRight: anchor === 'right' ? `2px solid ${color}` : 'none',
            borderLeft: anchor === 'left' ? `2px solid ${color}` : 'none',
          }} />
        )}
        <span style={{
          position: 'absolute', top: 0, [anchor]: '4px', lineHeight: '21px',
          fontFamily: 'var(--font-mono)', fontSize: CELL_SECONDARY, fontWeight: 600,
          fontVariantNumeric: 'tabular-nums',
          color: 'var(--text-primary-alt)', textShadow: '0 1px 2px rgba(0,0,0,0.85)',
        }}>
          {label ?? '—'}
        </span>
      </div>
    </td>
  )
}

function PctChangeCell({ row, align, bg }) {
  const pct = oiChgPct(row)
  // A change that rounds to zero is not a direction: -0.4% rendered as "▼ -0%"
  // — a movement arrow attached to a number that shows no movement, plus a
  // negative zero (found live 2026-10-30).
  const rounded = pct == null ? null : Math.round(pct)
  const flat = rounded === 0
  // Instrument hues are tuned for fills and bars; at 12px on the 16% ITM wash
  // the put hue measured 4.03:1, under the 4.5:1 floor. The *-text tokens are
  // the same hues lifted for small text only.
  const color = pct == null || flat
    ? 'var(--text-muted)'
    : pct > 0
      ? 'var(--instrument-call-text)'
      : 'var(--instrument-put-text)'
  return (
    <td style={{
      fontFamily: 'var(--font-mono)', fontSize: CELL_SECONDARY, textAlign: align, padding: '0.4rem 0.55rem',
      fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
      color, fontWeight: pct != null && !flat && Math.abs(pct) >= 50 ? 700 : 400, background: bg,
    }}>
      {/* RS-05: colour alone cannot carry direction — the arrow means the same
          thing in greyscale, for a colour-blind trader, and in a screenshot. */}
      {pct == null ? '—' : flat ? '0%' : `${pct > 0 ? '▲' : '▼'} ${fmtPct(pct)}`}
    </td>
  )
}

function Row({ ce, pe, strike, isAtm, spot, oiMode, lotSize, viewMode, showAllColumns, narrow, onStrikeClick, maxCallOi, maxPutOi }) {
  const greeksMode = viewMode === 'GREEKS'
  // On a phone the chain keeps only strike + OI + LTP per side: five columns the
  // mirrored CE/PE read still works with. Everything else is dropped, not
  // scrolled — panning hid the strike and the whole PUTS half (S4).
  const wide = showAllColumns && !narrow
  // ITM-side shading (Sensibull-style: the whole ITM half of the chain reads
  // visually "heavier" than OTM at a glance) -- calls are ITM below spot,
  // puts are ITM above spot. Uses this platform's own teal/orange instrument
  // colors rather than Sensibull's literal red/green, consistent with the
  // rest of this page (OiBarCell/PctChangeCell already made that call).
  const ceItm = strike < spot
  const peItm = strike > spot
  // Bumped from the initial 0.055 -- confirmed via user feedback against a
  // real live chain that the wash was too subtle to read at a glance next
  // to the panel's own dark background. 0.16 keeps the ATM gold highlight
  // and OI-bar gradients clearly dominant while making the ITM/OTM split
  // legible without a screenshot zoom.
  const ceBg = isAtm ? undefined : ceItm ? 'rgba(79,209,197,0.16)' : undefined
  const peBg = isAtm ? undefined : peItm ? 'rgba(221,107,32,0.16)' : undefined
  return (
    <tr style={isAtm ? { background: 'rgba(201,180,115,0.08)' } : undefined}>
      {wide && <Cell v={ce} field="bid" align="right" bg={ceBg} />}
      {wide && <Cell v={ce} field="ask" align="right" bg={ceBg} />}
      {wide && <Cell v={ce} field="volume" fmt align="right" bg={ceBg} />}
      {!narrow && <PctChangeCell row={ce} align="right" bg={ceBg} />}
      <OiBarCell row={ce} oiMode={oiMode} lotSize={lotSize} maxOi={maxCallOi} side="CE" align="right" bg={ceBg} narrow={narrow} />
      {!narrow && <Cell v={ce} field="oi_buildup" render={v => v && v !== 'NEUTRAL' ? <span style={{ color: TONE_TO_HEX[buildupTone(v)], fontSize: 'var(--type-micro)' }}>●</span> : null} align="right" bg={ceBg} />}
      {!narrow && <Cell v={ce} field="iv" suffix="%" bg={ceBg} />}
      {!narrow && (greeksMode ? (
        <>
          <Cell v={ce} field="delta" render={fmtGreek} bg={ceBg} />
          <Cell v={ce} field="gamma" render={v => fmtGreek(v, 4)} bg={ceBg} />
          <Cell v={ce} field="theta" render={fmtGreek} bg={ceBg} />
          <Cell v={ce} field="vega" render={fmtGreek} bg={ceBg} />
          <Cell v={ce} field="pop" render={fmtPop} bg={ceBg} />
        </>
      ) : (
        <Cell v={ce} field="time_value" bg={ceBg} />
      ))}
      {wide && <Cell v={ce} field="intrinsic_value" align="right" bg={ceBg} />}
      {wide && (
        <Cell v={ce} field="moneyness" render={v => v ? <span style={{ color: moneynessColor(v) }}>{v}</span> : null} align="right" bg={ceBg} />
      )}
      <Cell v={ce} field="ltp" bold render={v => (v == null ? '—' : Number(v).toFixed(2))} bg={ceBg} />
      <td
        onClick={() => onStrikeClick(strike)}
        title="Click to open in Strategy Builder"
        style={{
          fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 700, textAlign: 'center',
          fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
          color: isAtm ? 'var(--color-warning)' : 'var(--text-primary-alt)', padding: '0.4rem 0.55rem', borderLeft: '1px solid var(--color-border)', borderRight: '1px solid var(--color-border)',
          background: isAtm ? 'rgba(201,180,115,0.1)' : 'transparent',
          cursor: 'pointer',
        }}
        onMouseEnter={e => { e.currentTarget.style.background = 'rgba(74,127,179,0.12)' }}
        onMouseLeave={e => { e.currentTarget.style.background = isAtm ? 'rgba(201,180,115,0.1)' : 'transparent' }}
      >{strike}</td>
      <Cell v={pe} field="ltp" bold align="left" render={v => (v == null ? '—' : Number(v).toFixed(2))} bg={peBg} />
      {wide && (
        <Cell v={pe} field="moneyness" render={v => v ? <span style={{ color: moneynessColor(v) }}>{v}</span> : null} align="left" bg={peBg} />
      )}
      {wide && <Cell v={pe} field="intrinsic_value" align="left" bg={peBg} />}
      {!narrow && (greeksMode ? (
        <>
          <Cell v={pe} field="pop" render={fmtPop} align="left" bg={peBg} />
          <Cell v={pe} field="vega" render={fmtGreek} align="left" bg={peBg} />
          <Cell v={pe} field="theta" render={fmtGreek} align="left" bg={peBg} />
          <Cell v={pe} field="gamma" render={v => fmtGreek(v, 4)} align="left" bg={peBg} />
          <Cell v={pe} field="delta" render={fmtGreek} align="left" bg={peBg} />
        </>
      ) : (
        <Cell v={pe} field="time_value" align="left" bg={peBg} />
      ))}
      {!narrow && <Cell v={pe} field="iv" suffix="%" align="left" bg={peBg} />}
      {!narrow && <Cell v={pe} field="oi_buildup" render={v => v && v !== 'NEUTRAL' ? <span style={{ color: TONE_TO_HEX[buildupTone(v)], fontSize: 'var(--type-micro)' }}>●</span> : null} align="left" bg={peBg} />}
      <OiBarCell row={pe} oiMode={oiMode} lotSize={lotSize} maxOi={maxPutOi} side="PE" align="left" bg={peBg} narrow={narrow} />
      {!narrow && <PctChangeCell row={pe} align="left" bg={peBg} />}
      {wide && <Cell v={pe} field="volume" fmt align="left" bg={peBg} />}
      {wide && <Cell v={pe} field="bid" align="left" bg={peBg} />}
      {wide && <Cell v={pe} field="ask" align="left" bg={peBg} />}
    </tr>
  )
}

function Cell({ v, field, fmt, suffix = '', bold, align = 'right', render, bg }) {
  if (!v) return <td style={{ padding: '0.4rem 0.55rem', background: bg }} />
  const val = v[field]
  const display = render ? render(val) : fmt ? Number(val).toLocaleString('en-IN') : (val == null ? '—' : `${val}${suffix}`)
  return (
    <td style={{
      fontFamily: 'var(--font-mono)',
      fontSize: bold ? CELL_PRIMARY : CELL_SECONDARY,
      fontVariantNumeric: 'tabular-nums',
      textAlign: align,
      padding: '0.4rem 0.55rem',
      color: field === 'moneyness' ? moneynessColor(val) : 'var(--text-primary-alt)',
      fontWeight: bold ? 700 : 400,
      background: bg,
      whiteSpace: 'nowrap',
    }}>
      {display}
    </td>
  )
}

function ToggleButton({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      style={{
        fontSize: 'var(--type-label)', padding: '0 0.7rem', borderRadius: '6px', cursor: 'pointer', minHeight: 32,
        fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.04em',
        background: active ? 'rgba(74,127,179,0.18)' : 'rgba(255,255,255,0.04)',
        border: active ? '1px solid rgba(74,127,179,0.4)' : '1px solid var(--color-border)',
        color: active ? 'var(--color-accent-blue)' : '#94A3B8',
      }}
    >
      {children}
    </button>
  )
}

export default function ChainAnalyticsSection() {
  const symbol = useMarketStore(s => s.symbol)
  const chain = useAnalyticsStore(s => s.chainAnalytics)
  const setChainAnalytics = useAnalyticsStore(s => s.setChainAnalytics)
  const setError = useAnalyticsStore(s => s.setError)
  const navigate = useNavigate()

  const [strikeWindow, setStrikeWindow] = useState(DEFAULT_STRIKE_WINDOW)
  const [oiMode, setOiMode] = useState('ABSOLUTE') // 'ABSOLUTE' | 'PER_LOT'
  const [viewMode, setViewMode] = useState('LTP') // 'LTP' | 'GREEKS'
  const [showAllColumns, setShowAllColumns] = useState(false)
  // A 10-column chain cannot fit a 390px phone. Column *presence* is decided in
  // JS rather than by CSS `display:none`, because the CALLS/PUTS band headers use
  // colSpan={ceHeaders.length} and hiding cells in CSS would desync the span
  // (S4, live audit 2026-10-30).
  const narrow = useNarrowViewport()
  const [availableExpiries, setAvailableExpiries] = useState([])
  const [selectedExpiry, setSelectedExpiry] = useState(null) // null = near-month/default (live)
  const [ivRank, setIvRank] = useState(null)

  // Reset expiry selection whenever the symbol changes — a cached expiry from one
  // symbol has no meaning for another.
  useEffect(() => {
    setSelectedExpiry(null)
    setAvailableExpiries([])
  }, [symbol])

  useEffect(() => {
    let cancelled = false
    fetchAvailableExpiries(symbol)
      .then(list => { if (!cancelled) setAvailableExpiries(list) })
      .catch(() => { /* expiry selector is supplementary — default chain still works */ })
    return () => { cancelled = true }
  }, [symbol])

  // IVP (IV Percentile) is a whole-chain/ATM-level metric already computed
  // by the iv-rank endpoint (a separate concern from this page's per-strike
  // chain data) — fetched here purely for the header badge, same pattern as
  // GammaExposureSection reusing OI Heatmap's spot field.
  useEffect(() => {
    let cancelled = false
    fetchIvRank(symbol)
      .then(data => { if (!cancelled) setIvRank(data) })
      .catch(() => { if (!cancelled) setIvRank(null) })
    const stopPolling = pollWhileVisible(() => {
      fetchIvRank(symbol).then(data => { if (!cancelled) setIvRank(data) }).catch(() => {})
    }, 15000)
    return () => { cancelled = true; stopPolling() }
  }, [symbol])

  const refresh = useCallback(async () => {
    try {
      const data = selectedExpiry
        ? await fetchChainAnalyticsByExpiry(symbol, selectedExpiry)
        : await fetchChainAnalytics(symbol)
      setChainAnalytics(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, selectedExpiry, setChainAnalytics, setError])

  useEffect(() => {
    refresh()
    // 2026-11-03: was 20 s. Prices now arrive over SSE (patchChainLtp), so this
    // poll only refreshes the derived fields (Greeks, IV, moneyness) — 5 s is
    // plenty and keeps the table honest without 4× the 58 KB payload.
    const stop = pollWhileVisible(refresh, 5000)
    return stop
  }, [refresh])

  const handleStrikeClick = useCallback((strike) => {
    navigate(`/analytics/strategy-builder?strike=${strike}&symbol=${symbol}&spot=${chain?.spot ?? ''}`, {
      state: { strike, symbol, spot: chain?.spot ?? null },
    })
  }, [navigate, symbol, chain])

  if (!chain) return <LoadingSkeleton label={`Option Chain — ${symbol}`} />

  const lotSize = LOT_SIZE_MAP[symbol] || 75

  const byStrike = new Map()
  for (const r of chain.rows || []) {
    if (!byStrike.has(r.strike)) byStrike.set(r.strike, {})
    byStrike.get(r.strike)[r.option_type] = r
  }
  const strikes = [...byStrike.keys()].sort((a, b) => a - b)
  const atmStrike = strikes.reduce((closest, s) => Math.abs(s - chain.spot) < Math.abs(closest - chain.spot) ? s : closest, strikes[0])
  // Show a user-adjustable window around ATM rather than the full chain
  const idx = strikes.indexOf(atmStrike)
  const windowed = strikes.slice(Math.max(0, idx - strikeWindow), idx + strikeWindow + 1)

  // Wall bars are scaled relative to the max OI within the VISIBLE window
  // (not the full chain) so the bars stay visually meaningful whether the
  // user is looking at +-5 strikes or +-40 — matches how the reference UI's
  // bars always span the row height regardless of window size.
  const maxCallOi = Math.max(1, ...windowed.map(s => byStrike.get(s)?.CE?.oi || 0))
  const maxPutOi = Math.max(1, ...windowed.map(s => byStrike.get(s)?.PE?.oi || 0))

  // "At a glance" read for the visible strike window — same PCR-skew logic
  // KeyLevelsSection uses to tone put-wall (support/bullish) vs call-wall
  // (resistance/bearish), applied here to the whole window rather than one strike.
  const windowCallOi = windowed.reduce((sum, s) => sum + (byStrike.get(s)?.CE?.oi || 0), 0)
  const windowPutOi = windowed.reduce((sum, s) => sum + (byStrike.get(s)?.PE?.oi || 0), 0)
  const windowPcr = windowCallOi > 0 ? windowPutOi / windowCallOi : null
  const chainInsight = windowPcr != null
    ? windowPcr > 1.15
      ? { text: `Put OI outweighs Call OI ${windowPcr.toFixed(2)}:1 across the visible strikes — a put-heavy chain, typically read as support building below spot.`, tone: 'bullish' }
      : windowPcr < 0.87
        ? { text: `Call OI outweighs Put OI ${(1 / windowPcr).toFixed(2)}:1 across the visible strikes — a call-heavy chain, typically read as resistance building above spot.`, tone: 'bearish' }
        : { text: `Call and Put OI are roughly balanced (PCR ${windowPcr.toFixed(2)}) across the visible strikes — no strong directional lean from OI positioning alone.`, tone: 'neutral' }
    : null

  const sf = chain.synthetic_futures

  // Greeks View swaps the single Time Value column for the full per-contract
  // Greek set (delta/gamma/theta/vega + POP), ordered outward-from-strike so
  // both sides stay mirror-symmetric around the Strike column like every
  // other column pair on this table.
  const ceMidHeaders = viewMode === 'GREEKS' ? ['Delta', 'Gamma', 'Theta', 'Vega', 'POP'] : ['Time Val']
  const peMidHeaders = viewMode === 'GREEKS' ? ['POP', 'Vega', 'Theta', 'Gamma', 'Delta'] : ['Time Val']

  const ceHeaders = narrow
    ? ['OI', 'LTP']
    : showAllColumns
      ? ['Bid', 'Ask', 'Vol', 'OI Chg%', 'OI', '', 'IV', ...ceMidHeaders, 'Intrinsic', 'M\'ness', 'LTP']
      : ['OI Chg%', 'OI', '', 'IV', ...ceMidHeaders, 'LTP']
  const peHeaders = narrow
    ? ['LTP', 'OI']
    : showAllColumns
      ? ['LTP', 'M\'ness', 'Intrinsic', ...peMidHeaders, 'IV', '', 'OI', 'OI Chg%', 'Vol', 'Bid', 'Ask']
      : ['LTP', ...peMidHeaders, 'IV', '', 'OI', 'OI Chg%']

  const freshnessNote = chain.chain_freshness === 'cached_30min'
    ? `Updated ${fmtRelativeTime(chain.chain_fetched_at) || 'recently'} — this expiry refreshes every ~30 min`
    : (chain.chain_freshness && chain.chain_freshness !== 'LIVE'
        ? `Chain state: ${chain.chain_freshness} — showing the last successful fetch`
        : null)

  return (
    <div className="glass-panel panel panel--compact" style={{overflowX: 'auto'}}>
      {/* Tier 1 — identity + market context, Bloomberg-terminal-style single
          info bar: symbol/spot, expiry, synthetic futures, IVP, per-lot. */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
        gap: '0.6rem', paddingBottom: '0.6rem', marginBottom: '0.6rem', borderBottom: '1px solid rgba(255,255,255,0.06)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.4rem' }}>
            <span style={{ fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0', fontFamily: 'var(--font-mono)' }}>{symbol}</span>
            <span style={{ fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>{chain.spot}</span>
          </div>

          {/* S4: the expiry chips are nowrap pills in a non-wrapping row, so on a
              phone they ran 40px past the panel and got clipped ("SYNTH-E…").
              Let the row wrap instead of cropping the last expiries. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', flexWrap: 'wrap', rowGap: '0.3rem' }}>
            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Expiry</span>
            <button
              onClick={() => setSelectedExpiry(null)}
              style={{
                fontSize: 'var(--type-label)', padding: '0.3rem 0.7rem', borderRadius: '999px', minHeight: 32, cursor: 'pointer', whiteSpace: 'nowrap',
                fontFamily: 'var(--font-mono)', letterSpacing: '0.02em',
                background: !selectedExpiry ? 'rgba(74,127,179,0.18)' : 'rgba(255,255,255,0.04)',
                border: !selectedExpiry ? '1px solid rgba(74,127,179,0.4)' : '1px solid var(--color-border)',
                color: !selectedExpiry ? 'var(--color-accent-blue)' : '#94A3B8',
              }}
            >
              Near Month ({chain.chain_freshness || 'UNKNOWN'})
            </button>
            {availableExpiries.map(exp => (
              <button
                key={exp}
                onClick={() => setSelectedExpiry(exp)}
                style={{
                  fontSize: 'var(--type-label)', padding: '0.3rem 0.7rem', borderRadius: '999px', minHeight: 32, cursor: 'pointer', whiteSpace: 'nowrap',
                  fontFamily: 'var(--font-mono)', letterSpacing: '0.02em',
                  background: selectedExpiry === exp ? 'rgba(201,180,115,0.18)' : 'rgba(255,255,255,0.04)',
                  border: selectedExpiry === exp ? '1px solid rgba(201,180,115,0.4)' : '1px solid var(--color-border)',
                  color: selectedExpiry === exp ? 'var(--color-warning)' : '#94A3B8',
                }}
              >
                {exp}
              </button>
            ))}
          </div>

          {sf && (
            <div
              title={`Synthetic futures derived from ATM ${sf.atm_strike} straddle: CE ${sf.ce_ltp} / PE ${sf.pe_ltp}`}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.5rem',
                borderRadius: '999px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
                fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', cursor: 'help',
              }}
            >
              <span style={{ color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Synth Fut</span>
              <span style={{ color: '#E2E8F0', fontWeight: 700 }}>{sf.synthetic_price}</span>
              <span style={{ color: sf.premium_over_spot >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>
                {sf.premium_over_spot >= 0 ? '+' : ''}{sf.premium_over_spot}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>ⓘ</span>
            </div>
          )}

          {ivRank?.iv_percentile != null && (
            <div
              title={`IV Percentile: current IV is higher than ${ivRank.iv_percentile}% of the last ${ivRank.history_days ?? ''} trading days`}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.5rem',
                borderRadius: '999px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
                fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', cursor: 'help',
              }}
            >
              <span style={{ color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>IVP</span>
              <span style={{ color: ivRank.is_high ? '#DD6B20' : ivRank.is_low ? '#4FD1C5' : '#E2E8F0', fontWeight: 700 }}>
                {Math.round(ivRank.iv_percentile)}
              </span>
            </div>
          )}

          <div style={{ display: 'flex', gap: '0.25rem' }}>
            <ToggleButton active={oiMode === 'ABSOLUTE'} onClick={() => setOiMode('ABSOLUTE')}>Absolute</ToggleButton>
            <ToggleButton active={oiMode === 'PER_LOT'} onClick={() => setOiMode('PER_LOT')}>Per Lot</ToggleButton>
          </div>
        </div>

        {freshnessNote && (
          <span style={{ fontSize: 'var(--type-sm)', color: 'var(--color-warning)', fontStyle: 'italic' }}>
            {freshnessNote}
          </span>
        )}
        {/* S7: data age is stated once per page, in the page header (fed by the
            provenance bus from this very response). Repeating it here printed
            "Data as of …" and "Chain as of …" on the same screen — and both said
            "unknown time" outside market hours. */}
      </div>

      {chainInsight && <InsightBanner text={chainInsight.text} tone={chainInsight.tone} icon="⛓️" />}

      {/* Tier 2 — table controls */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>
          ● = OI Buildup &nbsp;·&nbsp; gold row = ATM &nbsp;·&nbsp; bars = OI relative to window max
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Strikes ±</span>
            <button
              onClick={() => setStrikeWindow(w => Math.max(MIN_STRIKE_WINDOW, w - 1))}
              style={{ fontSize: 'var(--type-body)', width: '28px', height: '28px', borderRadius: '6px', cursor: 'pointer', background: 'rgba(255,255,255,0.04)', border: '1px solid var(--color-border)', color: '#94A3B8' }}
            >−</button>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0', minWidth: '1.4em', textAlign: 'center' }}>{strikeWindow}</span>
            <button
              onClick={() => setStrikeWindow(w => Math.min(MAX_STRIKE_WINDOW, w + 1))}
              style={{ fontSize: 'var(--type-body)', width: '28px', height: '28px', borderRadius: '6px', cursor: 'pointer', background: 'rgba(255,255,255,0.04)', border: '1px solid var(--color-border)', color: '#94A3B8' }}
            >+</button>
          </div>

          <div style={{ display: 'flex', gap: '0.25rem' }}>
            <ToggleButton active={viewMode === 'LTP'} onClick={() => setViewMode('LTP')}>LTP View</ToggleButton>
            <ToggleButton active={viewMode === 'GREEKS'} onClick={() => setViewMode('GREEKS')}>Greeks View</ToggleButton>
          </div>

          <ToggleButton active={showAllColumns} onClick={() => setShowAllColumns(v => !v)}>
            {showAllColumns ? 'Curated Columns' : 'All Columns'}
          </ToggleButton>
        </div>
      </div>

      <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', marginBottom: '0.4rem' }}>
        POP = |delta|-based probability of finishing ITM at expiry (approximation) — not a strategy's probability of profit.
        {viewMode === 'GREEKS' && ' Delta/Gamma/Theta/Vega are per-contract, live from the AngelOne Greeks feed, refreshed each cycle.'}
      </div>

      <table
        className={narrow ? 'chain-table is-narrow' : 'chain-table'}
        style={{
          borderCollapse: 'collapse', width: '100%',
          // On a phone the column set is already cut to five (see Row), so the
          // desktop min-width would only reintroduce the sideways pan it was
          // meant to avoid.
          minWidth: narrow ? 0 : `${(showAllColumns ? 1180 : 800) + (viewMode === 'GREEKS' ? 380 : 0)}px`,
        }}
      >
        {/* TB-03 / §10.3 rule 9: the header stays visible inside the panel's own
            scroll region, so the column you are reading never loses its label. */}
        <thead style={{ position: 'sticky', top: 0, zIndex: 2, background: 'var(--color-bg-primary)' }}>
          <tr>
            <th colSpan={ceHeaders.length} style={{
              padding: '0.35rem 0.5rem', fontSize: 'var(--type-label)', fontWeight: 700, letterSpacing: '0.08em',
              textAlign: 'center', textTransform: 'uppercase', color: CALL_COLOR, background: `${CALL_COLOR}14`,
              borderTopLeftRadius: '6px',
            }}>
              Calls
            </th>
            <th style={{ background: 'transparent' }} />
            <th colSpan={peHeaders.length} style={{
              padding: '0.35rem 0.5rem', fontSize: 'var(--type-label)', fontWeight: 700, letterSpacing: '0.08em',
              textAlign: 'center', textTransform: 'uppercase', color: PUT_COLOR, background: `${PUT_COLOR}14`,
              borderTopRightRadius: '6px',
            }}>
              Puts
            </th>
          </tr>
          <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
            {ceHeaders.map((h, i) => (
              <th key={`ce-${h}-${i}`} style={{ padding: '0.3rem 0.5rem', fontSize: CELL_HEADER, fontWeight: 600, color: 'var(--instrument-call)', textAlign: 'right', textTransform: 'uppercase' }}>{h}</th>
            ))}
            <th style={{ padding: '0.3rem 0.5rem', fontSize: CELL_HEADER, fontWeight: 600, color: 'var(--text-secondary)', textAlign: 'center' }}>Strike</th>
            {peHeaders.map((h, i) => (
              <th key={`pe-${h}-${i}`} style={{ padding: '0.3rem 0.5rem', fontSize: CELL_HEADER, fontWeight: 600, color: 'var(--instrument-put)', textAlign: 'left', textTransform: 'uppercase' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {windowed.map(strike => {
            const pair = byStrike.get(strike) || {}
            return (
              <Row
                key={strike}
                strike={strike}
                ce={pair.CE}
                pe={pair.PE}
                isAtm={strike === atmStrike}
                spot={chain.spot}
                oiMode={oiMode}
                lotSize={lotSize}
                viewMode={viewMode}
                showAllColumns={showAllColumns}
                narrow={narrow}
                onStrikeClick={handleStrikeClick}
                maxCallOi={maxCallOi}
                maxPutOi={maxPutOi}
              />
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
