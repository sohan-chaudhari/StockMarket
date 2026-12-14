import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ConfirmModal from '../../../components/ui/ConfirmModal'
import { useLocation, useSearchParams } from 'react-router-dom'
import { ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip, Area, Bar, Line, Legend, ReferenceLine } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import {
  fetchStrategyTemplates, previewStrategy, saveStrategy,
  fetchSavedStrategies, deleteStrategy, fetchChainAnalytics,
} from '../../../services/analyticsApi'
import { getAuthHeaders } from '../../../services/authApi'
import AnalyticsMetric from '../AnalyticsMetric'
import RadialGauge from '../RadialGauge'
import InsightBanner from '../InsightBanner'
import { groupByStrike } from '../greekUtils'
import { MetricGrid } from '../../../components/ui/Metric'

// One-sentence risk/reward synthesis for the CURRENT strategy preview,
// placed directly above the payoff chart. Purely additive/derived from
// fields the preview object already carries (see Analysis card above for
// the same fields already rendered individually). Renders nothing until a
// preview exists.
function StrategyInsightBanner({ preview }) {
  if (!preview) return null
  const parts = []
  let tone = 'neutral'
  let icon

  if (preview.probability_of_profit != null) {
    parts.push(`${preview.probability_of_profit}% probability of profit at expiry`)
  }

  if (preview.max_loss_unlimited) {
    parts.push('risk is UNDEFINED/UNLIMITED')
    tone = 'bearish'; icon = '⚠️'
  } else if (preview.max_profit_unlimited && preview.max_loss != null) {
    parts.push(`upside uncapped, downside capped at ₹${preview.max_loss} loss`)
    tone = tone === 'neutral' ? 'bullish' : tone
    icon = icon || '📈'
  } else if (preview.max_profit != null && preview.max_loss != null) {
    parts.push(`capped at ₹${preview.max_profit} profit / ₹${preview.max_loss} loss`)
    if (!icon) {
      tone = preview.probability_of_profit >= 50 ? 'bullish' : 'neutral'
      icon = '🎯'
    }
  }

  if (!parts.length) return null
  const text = parts.join(' — ') + '.'
  return <InsightBanner text={text} tone={tone} icon={icon} />
}

// Local fetch helper for the new portfolio-greeks endpoint — mirrors the
// `_req` pattern in analyticsApi.js. Not added to that shared module per
// this agent's scope restriction (StrategyBuilderSection.jsx / StrategyWizardSection.jsx only);
// see final report for the exact snippet to paste into analyticsApi.js + api.js.
async function fetchPortfolioGreeks() {
  const res = await fetch('/api/analytics/portfolio-greeks', {
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `GET /api/analytics/portfolio-greeks failed: ${res.status}`)
  return json
}

const EMPTY_LEG = { side: 'BUY', option_type: 'CE', strike: '', quantity: 1, premium: '' }

// Source of truth: scripts/engine/watchlist_engine.py STRIKE_STEP
const STRIKE_STEP = { NIFTY: 50, BANKNIFTY: 100, FINNIFTY: 50 }

export default function StrategyBuilderSection() {
  const symbol = useMarketStore(s => s.symbol)
  const setSymbol = useMarketStore(s => s.setSymbol)
  const templates = useAnalyticsStore(s => s.strategyTemplates)
  const setStrategyTemplates = useAnalyticsStore(s => s.setStrategyTemplates)
  // P7: template filter (see the Templates panel).
  const [templateQuery, setTemplateQuery] = useState('')
  const filteredTemplates = useMemo(() => {
    const q = templateQuery.trim().toLowerCase()
    if (!q) return templates
    return templates.filter((t) =>
      String(t.name || '').toLowerCase().includes(q) ||
      String(t.description || '').toLowerCase().includes(q)
    )
  }, [templates, templateQuery])
  const saved = useAnalyticsStore(s => s.savedStrategies)
  const setSavedStrategies = useAnalyticsStore(s => s.setSavedStrategies)
  const preview = useAnalyticsStore(s => s.strategyPreview)
  const setStrategyPreview = useAnalyticsStore(s => s.setStrategyPreview)
  const setError = useAnalyticsStore(s => s.setError)

  // Deep-link prefill: Option Chain's "click a strike" flow
  // (ChainAnalyticsSection.handleStrikeClick) navigates here with
  // `?strike=...` and mirrors the same value in router state — read
  // whichever is present so the leg below can be seeded from it.
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const incomingStrikeRaw = location.state?.strike ?? searchParams.get('strike')
  const incomingStrike = incomingStrikeRaw != null && incomingStrikeRaw !== '' && !Number.isNaN(Number(incomingStrikeRaw))
    ? Number(incomingStrikeRaw)
    : null
  const prefillAttempted = useRef(false)

  // Wizard-to-Builder import: carries full legs + name via location.state
  // when the user clicks "Go to Builder" from the Strategy Wizard, or when
  // reopening a saved draft (DraftsSection.handleReopen).
  const wizardImport = location.state?.wizardImport
  const wizardName = location.state?.wizardName
  const wizardSymbol = location.state?.symbol
  const wizardImportAttempted = useRef(false)

  const [legs, setLegs] = useState([{ ...EMPTY_LEG }])
  const [busy, setBusy] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [justSaved, setJustSaved] = useState(false)
  const [deleteModal, setDeleteModal] = useState(null) // { id, name }

  // Portfolio Greeks — portfolio-wide view across all open paper positions
  // (separate from `preview.greeks`, which is this one strategy's Greeks).
  const [portfolioGreeks, setPortfolioGreeks] = useState(null)
  const [portfolioGreeksBusy, setPortfolioGreeksBusy] = useState(false)
  const [portfolioGreeksError, setPortfolioGreeksError] = useState(null)

  // OI overlay on the payoff graph
  const [showOiOverlay, setShowOiOverlay] = useState(false)
  const [chainData, setChainData] = useState(null)

  // "What-if" theoretical payoff — target-DTE / IV-shock sliders re-fetch a
  // second, lightweight preview (legs unchanged) and overlay its
  // theoretical_payoff_curve on the same chart as the at-expiry curve.
  const [targetDte, setTargetDte] = useState(null)
  const [ivShockPct, setIvShockPct] = useState(0)
  const [theoreticalCurve, setTheoreticalCurve] = useState(null)
  const [theoreticalBusy, setTheoreticalBusy] = useState(false)

  // Multiplier applied via the leg-controls toolbar (Shift / Width / Hedge / Multiplier)
  const [legMultiplier, setLegMultiplier] = useState(1)

  const loadTemplates = useCallback(async () => {
    try {
      const data = await fetchStrategyTemplates()
      setStrategyTemplates(data.templates || [])
    } catch (e) {
      setError(e.message)
    }
  }, [setStrategyTemplates, setError])

  const loadSaved = useCallback(async () => {
    try {
      const data = await fetchSavedStrategies(symbol)
      setSavedStrategies(data.strategies || [])
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setSavedStrategies, setError])

  const loadPortfolioGreeks = useCallback(async () => {
    setPortfolioGreeksBusy(true)
    try {
      const data = await fetchPortfolioGreeks()
      setPortfolioGreeks(data)
      setPortfolioGreeksError(null)
    } catch (e) {
      setPortfolioGreeksError(e.message)
    } finally {
      setPortfolioGreeksBusy(false)
    }
  }, [])

  useEffect(() => { loadTemplates() }, [loadTemplates])
  useEffect(() => { loadSaved() }, [loadSaved])
  useEffect(() => { loadPortfolioGreeks() }, [loadPortfolioGreeks])

  // Fetch chain data (for strike OI, and for real per-strike premium/IV
  // lookups used by the Shift/Width leg controls) whenever the symbol
  // changes. Previously this only fetched when the OI overlay toggle was
  // on; it's now also the live-lookup source for Shift/Width, so it's
  // needed unconditionally rather than gated behind that toggle.
  useEffect(() => {
    if (!symbol) return
    let cancelled = false
    fetchChainAnalytics(symbol)
      .then(data => { if (!cancelled) setChainData(data) })
      .catch(e => { if (!cancelled) setError(e.message) })
    return () => { cancelled = true }
  }, [symbol, setError])

  // Auto-fill placeholder — actual auto-fill effect is placed after
  // canLookupChain / lookupChainQuote definitions below (§leg-controls).

  // Seed the Target DTE slider from the strategy's own days_to_expiry once a
  // preview is available (backend default: "right now, no time has passed").
  // Only seed on symbol/expiry change, not on every preview re-fetch, so the
  // user's in-progress slider drag isn't stomped by their own edits.
  useEffect(() => {
    if (preview?.days_to_expiry != null) {
      setTargetDte(prev => (prev == null ? preview.days_to_expiry : prev))
    }
  }, [preview?.days_to_expiry])

  // Debounced re-fetch of the theoretical ("on target date") curve whenever
  // the Target DTE / IV shock sliders move, so dragging doesn't spam the
  // preview endpoint. Uses the CURRENT strategy's legs (from `preview`,
  // falling back to the in-progress custom leg editor) — this is a
  // secondary, lightweight call that only updates the overlay curve; it
  // deliberately does not touch `preview` itself so Greeks/POP/etc. stay put.
  useEffect(() => {
    if (!preview || (targetDte == null && ivShockPct === 0)) { setTheoreticalCurve(null); return }
    let cancelled = false
    const handle = setTimeout(async () => {
      setTheoreticalBusy(true)
      try {
        const sourceLegs = (preview.legs || legs).map(l => ({
          ...l, strike: Number(l.strike), premium: Number(l.premium), quantity: Number(l.quantity),
        }))
        const params = { symbol, legs: sourceLegs, iv_shock_pct: Number(ivShockPct) }
        if (targetDte != null) params.target_dte = Number(targetDte)
        const result = await previewStrategy(params)
        if (!cancelled) {
          setTheoreticalCurve(result.theoretical_payoff_curve || null)
          setError(null)
        }
      } catch (e) {
        if (!cancelled) setError(e.message)
      } finally {
        if (!cancelled) setTheoreticalBusy(false)
      }
    }, 350)
    return () => { cancelled = true; clearTimeout(handle) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetDte, ivShockPct, preview, symbol])

  const useTemplate = async (name) => {
    setBusy(true)
    try {
      const result = await previewStrategy({ symbol, template_name: name })
      setStrategyPreview(result)
      setLegs(result.legs.map(l => ({ ...l })))
      setSaveName(name)
      setError(null)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const previewCustomLegs = async () => {
    setBusy(true)
    try {
      const cleanLegs = legs.map(l => ({ ...l, strike: Number(l.strike), premium: Number(l.premium), quantity: Number(l.quantity) }))
      const result = await previewStrategy({ symbol, legs: cleanLegs })
      setStrategyPreview(result)
      setError(null)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const doSave = async () => {
    if (!preview) return
    setBusy(true)
    try {
      await saveStrategy({ symbol, legs: preview.legs, name: saveName || `${symbol} Strategy` })
      await loadSaved()
      setError(null)
      setJustSaved(true)
      setTimeout(() => setJustSaved(false), 2000)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const doDelete = async (id, name) => {
    try {
      await deleteStrategy(id)
      await loadSaved()
    } catch (e) {
      setError(e.message)
    }
  }

  const updateLeg = (i, field, value) => {
    setLegs(prev => prev.map((l, idx) => idx === i ? { ...l, [field]: value } : l))
  }
  const addLeg = () => setLegs(prev => [...prev, { ...EMPTY_LEG }])
  const removeLeg = (i) => setLegs(prev => prev.filter((_, idx) => idx !== i))

  // ---- Leg controls: Shift / Width / Hedge / Multiplier ----------------
  // These operate on the CURRENT legs array client-side, then re-trigger the
  // same preview fetch previewCustomLegs() already uses (same endpoint, same
  // response handling) so the payoff chart/metrics update identically to a
  // manual leg edit.

  const strikeStep = STRIKE_STEP[symbol] || 50

  // Real per-strike premium/IV lookup against the live chain (already
  // fetched for the OI overlay / now fetched unconditionally above). Shift
  // and Width both need this: moving a leg to a strike we don't have a real
  // quote for would otherwise mean either fabricating a premium (silently
  // corrupts the payoff math) or reusing the old strike's premium (equally
  // wrong) — so both controls hard-require a live match here.
  const lookupChainQuote = (strike, optionType) => {
    const row = (chainData?.rows || []).find(r => r.strike === strike && r.option_type === optionType)
    return row ? { premium: row.ltp, iv: row.iv } : null
  }

  const applyLegsAndPreview = async (newLegs) => {
    setLegs(newLegs)
    setBusy(true)
    try {
      const cleanLegs = newLegs.map(l => ({ ...l, strike: Number(l.strike), premium: Number(l.premium), quantity: Number(l.quantity) }))
      const result = await previewStrategy({ symbol, legs: cleanLegs })
      setStrategyPreview(result)
      setError(null)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const canLookupChain = !!(chainData?.rows?.length)

  // Consume the Option Chain strike deep-link (see `incomingStrike` above):
  // once live chain data is loaded, seed a single leg at that strike with a
  // real premium/IV (never fabricated — same rule as Shift/Width/Hedge
  // below) and preview it immediately. Runs at most once per mount via the
  // ref guard, so it doesn't stomp on the user's own leg edits afterward.
  useEffect(() => {
    if (prefillAttempted.current) return
    if (incomingStrike == null) return
    if (!canLookupChain) return
    prefillAttempted.current = true
    const quote = lookupChainQuote(incomingStrike, 'CE')
    if (!quote) {
      setError(`No live quote for ${symbol} ${incomingStrike} CE — couldn't prefill leg from Option Chain.`)
      return
    }
    applyLegsAndPreview([{ ...EMPTY_LEG, strike: incomingStrike, premium: quote.premium, iv: quote.iv }])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingStrike, canLookupChain])

  // Wizard-to-Builder import: loads the recommended legs from the Strategy
  // Wizard and fetches a full preview (payoff curve, Greeks, POP). Pre-sets
  // the auto-fill ref so the wizard's chain-sourced premiums are preserved
  // (the auto-fill effect sees matching keys and bails out). Runs at most
  // once per mount via the ref guard.
  // Sync the dashboard's active symbol to the imported draft/recommendation
  // BEFORE pricing its legs. Previously this was skipped entirely: a saved
  // BANKNIFTY draft reopened while NIFTY was active got its legs silently
  // re-priced as NIFTY contracts, since applyLegsAndPreview always priced
  // against whatever symbol happened to already be selected.
  useEffect(() => {
    if (wizardSymbol && wizardSymbol !== symbol) {
      setSymbol(wizardSymbol)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizardSymbol])

  useEffect(() => {
    if (wizardImportAttempted.current) return
    if (!wizardImport) return
    // Wait for the symbol switch above to actually land -- applyLegsAndPreview
    // closes over `symbol`, so importing on the same render as setSymbol()
    // would still price against the stale value (state updates aren't
    // synchronous). This effect re-runs once `symbol` catches up.
    if (wizardSymbol && wizardSymbol !== symbol) return
    wizardImportAttempted.current = true

    const importLegs = Array.isArray(wizardImport) ? wizardImport : JSON.parse(wizardImport)
    autoFillKeysRef.current = importLegs.map(l => `${l.strike}|${l.option_type}`).join('~')

    setLegs(importLegs)
    setSaveName(wizardName || '')
    setTargetDte(null)
    setIvShockPct(0)
    applyLegsAndPreview(importLegs)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizardImport, symbol])

  // Auto-fill premium/IV from chain data when a leg's strike+type changes.
  // Uses a ref-keyed guard so it runs once per unique strike/type combo and
  // doesn't loop when setLegs fires below. Always overwrites from chain data
  // so changing a strike re-fills the correct premium for the new strike.
  const autoFillKeysRef = useRef('')
  useEffect(() => {
    if (!canLookupChain) return
    const currentKeys = legs.map(l => `${l.strike}|${l.option_type}`).join('~')
    if (currentKeys === autoFillKeysRef.current) return
    autoFillKeysRef.current = currentKeys
    setLegs(prev => prev.map(leg => {
      const strike = Number(leg.strike)
      if (isNaN(strike) || strike <= 0) return leg
      const quote = lookupChainQuote(strike, leg.option_type)
      if (quote) return { ...leg, premium: String(quote.premium), iv: quote.iv }
      return leg
    }))
  }, [legs, canLookupChain]) // eslint-disable-line react-hooks/exhaustive-deps

  // Shift every leg's strike by `dir` strike-steps, preserving relative
  // spacing between legs. Requires chain data to be loaded and a real quote
  // to exist at every leg's new strike — if any leg's shifted strike has no
  // live quote, the whole shift is aborted (no partial/fabricated update).
  const shiftLegs = (dir) => {
    if (!canLookupChain) {
      setError('Live chain data not loaded yet — cannot look up real premiums for shifted strikes.')
      return
    }
    const delta = dir * strikeStep
    const shifted = []
    for (const l of legs) {
      const newStrike = Number(l.strike) + delta
      const quote = lookupChainQuote(newStrike, l.option_type)
      if (!quote) {
        setError(`No live quote for ${symbol} ${newStrike} ${l.option_type} — shift aborted (won't fabricate a premium).`)
        return
      }
      shifted.push({ ...l, strike: newStrike, premium: quote.premium, iv: quote.iv })
    }
    applyLegsAndPreview(shifted)
  }

  // Widen/narrow the spread by moving each leg away from (or toward) the
  // group's average strike by one strike-step, per side of the average.
  // Only meaningful for 2+ legs.
  const widenLegs = (dir) => {
    if (legs.length < 2) return
    if (!canLookupChain) {
      setError('Live chain data not loaded yet — cannot look up real premiums for widened strikes.')
      return
    }
    const avg = legs.reduce((s, l) => s + Number(l.strike), 0) / legs.length
    const widened = []
    for (const l of legs) {
      const sign = Number(l.strike) >= avg ? 1 : -1
      const newStrike = Number(l.strike) + sign * dir * strikeStep
      const quote = lookupChainQuote(newStrike, l.option_type)
      if (!quote) {
        setError(`No live quote for ${symbol} ${newStrike} ${l.option_type} — width change aborted (won't fabricate a premium).`)
        return
      }
      widened.push({ ...l, strike: newStrike, premium: quote.premium, iv: quote.iv })
    }
    applyLegsAndPreview(widened)
  }

  // Add one protective hedge leg further OTM than the position's net-short
  // exposure: if net short calls, add a long call further OTM; if net short
  // puts, add a long put further OTM; if neither (already net long, or flat),
  // default to hedging calls since that's the more common naked-short case.
  const addHedge = () => {
    if (!canLookupChain) {
      setError('Live chain data not loaded yet — cannot look up a real premium for the hedge leg.')
      return
    }
    const netCallQty = legs.filter(l => l.option_type === 'CE').reduce((s, l) => s + (l.side === 'SELL' ? -1 : 1) * Number(l.quantity || 0), 0)
    const netPutQty = legs.filter(l => l.option_type === 'PE').reduce((s, l) => s + (l.side === 'SELL' ? -1 : 1) * Number(l.quantity || 0), 0)
    const hedgeType = netPutQty < 0 && netPutQty <= netCallQty ? 'PE' : 'CE'
    const sameTypeStrikes = legs.filter(l => l.option_type === hedgeType).map(l => Number(l.strike))
    const farStrike = sameTypeStrikes.length
      ? (hedgeType === 'CE' ? Math.max(...sameTypeStrikes) + strikeStep * 2 : Math.min(...sameTypeStrikes) - strikeStep * 2)
      : null
    if (farStrike == null) {
      setError('Add a leg first — hedge needs an existing strike to offset from.')
      return
    }
    const quote = lookupChainQuote(farStrike, hedgeType)
    if (!quote) {
      setError(`No live quote for ${symbol} ${farStrike} ${hedgeType} — hedge aborted (won't fabricate a premium).`)
      return
    }
    const hedgeLeg = { side: 'BUY', option_type: hedgeType, strike: farStrike, quantity: 1, premium: quote.premium, iv: quote.iv }
    applyLegsAndPreview([...legs, hedgeLeg])
  }

  // Scale every leg's quantity by `mult` relative to the quantities recorded
  // the last time the multiplier was 1x, so repeated clicks (1x -> 2x -> 3x)
  // scale from a stable base rather than compounding.
  const applyMultiplier = (mult) => {
    const ratio = mult / legMultiplier
    const scaled = legs.map(l => ({ ...l, quantity: Math.max(1, Math.round(Number(l.quantity || 1) * ratio)) }))
    setLegMultiplier(mult)
    applyLegsAndPreview(scaled)
  }

  return (
    <>
    <ConfirmModal
      open={!!deleteModal}
      title="Delete Strategy"
      message={`Delete saved strategy "${deleteModal?.name || 'Untitled Strategy'}"?`}
      detail="This action cannot be undone."
      confirmLabel="Delete"
      confirmDanger
      onConfirm={() => { const { id, name } = deleteModal; setDeleteModal(null); doDelete(id, name) }}
      onCancel={() => setDeleteModal(null)}
    />
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Strategy Templates — {symbol}
        </div>
        {/* P7: twenty equal-weight pills wrapping across three rows is a wall, not
            a menu. A name filter makes them findable instead of scannable
            (live audit 2026-10-30). Deliberately not grouped by an invented
            taxonomy — the template list comes from the API and we do not know
            which bucket each one belongs in. */}
        <input
          aria-label="Filter strategy templates"
          placeholder={`Filter ${templates.length || ''} templates…`.replace('  ', ' ')}
          value={templateQuery}
          onChange={(e) => setTemplateQuery(e.target.value)}
          style={{ ...inputStyle, width: '100%', marginBottom: '0.5rem' }}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
          {filteredTemplates.map(t => (
            <button key={t.name} onClick={() => useTemplate(t.name)} disabled={busy}
              title={t.description}
              style={{
                fontSize: 'var(--type-label)', padding: '0.35rem 0.6rem', borderRadius: '6px',
                background: 'rgba(74,127,179,0.08)', border: '1px solid rgba(74,127,179,0.25)',
                color: 'var(--color-accent-blue)', cursor: busy ? 'default' : 'pointer', fontFamily: 'var(--font-mono)',
              }}>
              {t.name}
            </button>
          ))}
          {templates.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>Loading templates…</div>}
          {templates.length > 0 && filteredTemplates.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>
              No template matches “{templateQuery}”.
            </div>
          )}
        </div>
      </div>

      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Legs
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          {legs.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: LEG_GRID, gap: '0.4rem', fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', alignItems: 'center' }}>
              <span>Side</span>
              <span>Type</span>
              <span>Strike</span>
              <span>Qty</span>
              <span>Premium (auto)</span>
              <span aria-hidden="true" />
            </div>
          )}
          {legs.map((leg, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: LEG_GRID, gap: '0.4rem', alignItems: 'center' }}>
              <select aria-label="Strategy builder option"  value={leg.side} onChange={e => updateLeg(i, 'side', e.target.value)} style={{ ...selectStyle, width: '100%' }}>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </select>
              <select aria-label="Strategy builder option"  value={leg.option_type} onChange={e => updateLeg(i, 'option_type', e.target.value)} style={{ ...selectStyle, width: '100%' }}>
                <option value="CE">CE</option>
                <option value="PE">PE</option>
              </select>
              <input aria-label="Strike"  placeholder="Strike" value={leg.strike} onChange={e => updateLeg(i, 'strike', e.target.value)} style={{ ...inputStyle, width: '100%' }} />
              <input aria-label="Qty (lots)"  placeholder="Lots" value={leg.quantity} onChange={e => updateLeg(i, 'quantity', e.target.value)} style={{ ...inputStyle, width: '100%' }} />
              <input aria-label="Premium" 
                placeholder="Premium" value={leg.premium} onChange={e => updateLeg(i, 'premium', e.target.value)}
                title="Auto-filled from the live chain when strike/type change — edit to override"
                style={{ ...inputStyle, width: '100%', borderColor: 'rgba(74,127,179,0.25)' }}
              />
              <button onClick={() => removeLeg(i)} aria-label={`Remove leg ${i + 1}`} style={{ ...smallBtnStyle, color: 'var(--signal-bearish)', padding: '0.3rem' }}>✕</button>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.6rem' }}>
          <button onClick={addLeg} style={smallBtnStyle}>+ Add Leg</button>
          <button onClick={previewCustomLegs} disabled={busy} style={{ ...smallBtnStyle, background: 'rgba(74,127,179,0.15)', color: 'var(--color-accent-blue)' }}>
            Preview
          </button>
        </div>

        <div style={{ marginTop: '0.75rem', paddingTop: '0.6rem', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>
            Leg Controls
          </div>
          {!canLookupChain && (
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--color-warning)', marginBottom: '0.4rem' }}>
              Live chain data still loading — Shift / Width / Hedge need it to look up real premiums and stay disabled until it's ready.
            </div>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8' }}>Shift</span>
              <button onClick={() => shiftLegs(-1)} disabled={busy || !canLookupChain} style={smallBtnStyle} title={`Move all strikes down by ${strikeStep}`}>−{strikeStep}</button>
              <button onClick={() => shiftLegs(1)} disabled={busy || !canLookupChain} style={smallBtnStyle} title={`Move all strikes up by ${strikeStep}`}>+{strikeStep}</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8' }}>Width</span>
              <button onClick={() => widenLegs(-1)} disabled={busy || !canLookupChain || legs.length < 2} style={smallBtnStyle} title="Narrow spread by one strike-step">Narrow</button>
              <button onClick={() => widenLegs(1)} disabled={busy || !canLookupChain || legs.length < 2} style={smallBtnStyle} title="Widen spread by one strike-step">Widen</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              <button onClick={addHedge} disabled={busy || !canLookupChain} style={smallBtnStyle} title="Add a protective leg further OTM">+ Add Hedge</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8' }}>Multiplier</span>
              {[1, 2, 3].map(m => (
                <button key={m} onClick={() => applyMultiplier(m)} disabled={busy}
                  style={{ ...smallBtnStyle, ...(legMultiplier === m ? { background: 'rgba(74,127,179,0.15)', color: 'var(--color-accent-blue)' } : {}) }}>
                  {m}x
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="glass-panel panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            Portfolio Greeks — all open paper positions
          </div>
          <button onClick={loadPortfolioGreeks} disabled={portfolioGreeksBusy} style={smallBtnStyle}>
            {portfolioGreeksBusy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '0.6rem' }}>
          Aggregated across your currently open paper trading positions (across all symbols) — distinct from
          "This Strategy's Greeks" below, which reflects only the strategy currently being built.
        </div>

        {portfolioGreeksError && (
          <div style={{ color: 'var(--color-negative)', fontSize: 'var(--type-label)', marginBottom: '0.5rem' }}>{portfolioGreeksError}</div>
        )}

        {!portfolioGreeksError && portfolioGreeksBusy && !portfolioGreeks && (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>Loading portfolio Greeks…</div>
        )}

        {!portfolioGreeksError && portfolioGreeks && (portfolioGreeks.positions || []).length === 0 && (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>
            No open positions — portfolio Greeks will appear here once you have paper trades open.
          </div>
        )}

        {!portfolioGreeksError && portfolioGreeks && (portfolioGreeks.positions || []).length > 0 && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem', marginBottom: '0.75rem', maxWidth: '480px' }}>
              <AnalyticsMetric label="Delta" value={portfolioGreeks.aggregate?.delta} />
              <AnalyticsMetric label="Gamma" value={portfolioGreeks.aggregate?.gamma} />
              <AnalyticsMetric
                label="Theta" value={portfolioGreeks.aggregate?.theta}
                color={portfolioGreeks.aggregate?.theta >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
              />
              <AnalyticsMetric label="Vega" value={portfolioGreeks.aggregate?.vega} />
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--type-sm)', fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr style={{ color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={thStyle}>Symbol</th>
                  <th style={thStyle}>Strike</th>
                  <th style={thStyle}>Type</th>
                  <th style={thStyle}>Lots</th>
                  <th style={thStyle}>Delta</th>
                </tr>
              </thead>
              <tbody>
                {portfolioGreeks.positions.map((p, i) => (
                  <tr key={i} style={{ color: p.found === false ? 'var(--text-muted)' : '#E2E8F0', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                    <td style={tdStyle}>{p.symbol}</td>
                    <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)' }}>{p.strike}</td>
                    <td style={tdStyle}>{p.option_type}</td>
                    <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)' }}>{p.lots}</td>
                    <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)' }}>{p.found === false ? 'n/a' : p.delta}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>

      {preview && (
        <div className="glass-panel panel panel--compact">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Analysis
            </div>
            {saveName && (
              <div style={{
                fontSize: 'var(--type-label)', color: 'var(--color-accent-blue)', fontFamily: 'var(--font-mono)', fontWeight: 600,
                background: 'rgba(74,127,179,0.08)', border: '1px solid rgba(74,127,179,0.2)',
                borderRadius: '4px', padding: '0.2rem 0.6rem',
              }}>
                {saveName}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <RadialGauge value={preview.probability_of_profit} label="Probability of Profit" />
            <MetricGrid min={150} style={{ flex: 1, minWidth: '340px' }}>
              <AnalyticsMetric label="Max Profit" value={preview.max_profit_unlimited ? 'UNLIMITED' : preview.max_profit} color="var(--signal-bullish)" />
              <AnalyticsMetric label="Max Loss" value={preview.max_loss_unlimited ? 'UNLIMITED' : preview.max_loss} color="var(--signal-bearish)" />
              <AnalyticsMetric label="Breakevens" value={(preview.breakevens || []).join(', ') || '--'} />
              <AnalyticsMetric label="Net Premium" value={preview.net_premium} />
              <AnalyticsMetric label="Margin (est.)" value={preview.margin_required_estimate} />
            </MetricGrid>
          </div>

          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>
            This Strategy's Greeks
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem', marginBottom: '0.75rem', maxWidth: '480px' }}>
            <AnalyticsMetric label="Delta" value={preview.greeks?.delta} />
            <AnalyticsMetric label="Gamma" value={preview.greeks?.gamma} />
            <AnalyticsMetric
              label="Theta" value={preview.greeks?.theta}
              color={preview.greeks?.theta >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
            />
            <AnalyticsMetric label="Vega" value={preview.greeks?.vega} />
          </div>

          <div style={{ marginBottom: '0.75rem', padding: '0.6rem', borderRadius: '6px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--color-border)' }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              See what this position would be worth before expiry, and how an IV move would affect it — the dashed line below shows the "On Target Date" repriced payoff alongside the solid "At Expiry" curve.
            </div>
            <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', minWidth: '95px' }}>Target DTE: {targetDte ?? preview.days_to_expiry}</span>
                <input
                  type="range" min={0} max={Math.max(preview.days_to_expiry, 1)} step={1}
                  value={targetDte ?? preview.days_to_expiry}
                  onChange={e => setTargetDte(Number(e.target.value))}
                  style={{ width: '160px' }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', minWidth: '95px' }}>IV Shock: {ivShockPct > 0 ? '+' : ''}{ivShockPct}pp</span>
                <input
                  type="range" min={-10} max={10} step={0.5}
                  value={ivShockPct}
                  onChange={e => setIvShockPct(Number(e.target.value))}
                  style={{ width: '160px' }}
                />
              </div>
              {theoreticalBusy && <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>Recalculating…</span>}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.3rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: 'var(--type-micro)', color: '#94A3B8', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showOiOverlay}
                onChange={e => setShowOiOverlay(e.target.checked)}
              />
              Show OI overlay
            </label>
          </div>

          <div style={{ marginBottom: '0.6rem' }}>
            <StrategyInsightBanner preview={preview} />
          </div>

          {(() => {
            const pnls = (preview.payoff_curve || []).map(p => p.pnl)
            const mx = Math.max(...pnls, 0)
            const mn = Math.min(...pnls, 0)
            const off = mx === mn ? 0.5 : mx / (mx - mn)

            // Linear interpolation: estimate P&L at any price from the
            // payoff curve's discrete grid, so standalone OI rows get a
            // continuous pnl value and the Area chart has no gaps.
            const interpolatePnl = (price, curve) => {
              if (!curve || curve.length === 0) return null
              if (price <= curve[0].price) return curve[0].pnl
              if (price >= curve[curve.length - 1].price) return curve[curve.length - 1].pnl
              for (let i = 0; i < curve.length - 1; i++) {
                if (price >= curve[i].price && price <= curve[i + 1].price) {
                  const t = (price - curve[i].price) / (curve[i + 1].price - curve[i].price)
                  return curve[i].pnl + t * (curve[i + 1].pnl - curve[i].pnl)
                }
              }
              return null
            }

            // Price range of the payoff curve — used both to clamp the X-axis
            // domain and to filter OI strikes so the chart doesn't zoom out
            // to cover the entire chain (which would crush the curve).
            const curvePrices = (preview.payoff_curve || []).map(p => p.price)
            const curveMin = curvePrices.length > 0 ? Math.min(...curvePrices) : 0
            const curveMax = curvePrices.length > 0 ? Math.max(...curvePrices) : 0

            // Filter OI strikes to the payoff-curve price range and group by
            // strike (merging CE + PE OI per strike). These bars sit exactly
            // at strike prices (24500, 24550…) which rarely align with curve
            // prices (np.linspace values like 24583.33). We merge OI into a
            // curve entry when the rounded curve price happens to match a
            // strike (avoids duplicate x values in Recharts), and append
            // non-matching strikes as standalone rows otherwise.
            const strikeOi = showOiOverlay
              ? (groupByStrike(chainData?.rows, 'oi') || []).filter(s => s.strike >= curveMin && s.strike <= curveMax)
              : []
            const maxOi = strikeOi.reduce((m, s) => Math.max(m, s.call || 0, s.put || 0), 0)

            const theoByPrice = new Map((theoreticalCurve || []).map(p => [Math.round(p.price * 100), p.pnl]))

            // Map of curve entries keyed by rounded price so OI bars that
            // happen to land on a curve point merge in (no dupe x values).
            const curveMap = new Map()
            for (const p of (preview.payoff_curve || [])) {
              const entry = { price: p.price, pnl: p.pnl, theoretical_pnl: theoByPrice.get(Math.round(p.price * 100)) }
              curveMap.set(Math.round(p.price), entry)
            }

            // Merge OI into matching curve entries, then add non-matching
            // strikes as new rows with interpolated P&L so the Area chart
            // stays continuous (no gaps at strike positions).
            if (showOiOverlay) {
              for (const s of strikeOi) {
                const rounded = Math.round(s.strike)
                const match = curveMap.get(rounded)
                if (match) {
                  match.call_oi = s.call
                  match.put_oi = -(s.put || 0)
                } else {
                  curveMap.set(rounded, {
                    price: s.strike,
                    pnl: interpolatePnl(s.strike, preview.payoff_curve),
                    call_oi: s.call, put_oi: -(s.put || 0),
                    theoretical_pnl: theoByPrice.get(Math.round(s.strike * 100)),
                  })
                }
              }
            }
            const chartData = [...curveMap.values()].sort((a, b) => a.price - b.price)

            return (
              <ResponsiveContainer width="100%" height={showOiOverlay ? 300 : 240}>
                <ComposedChart data={chartData}>
                  <defs>
                    <linearGradient id="pnlFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset={off} stopColor="var(--signal-bullish)" stopOpacity={0.25} />
                      <stop offset={off} stopColor="var(--signal-bearish)" stopOpacity={0.25} />
                    </linearGradient>
                    <linearGradient id="pnlStroke" x1="0" y1="0" x2="0" y2="1">
                      <stop offset={off} stopColor="var(--signal-bullish)" />
                      <stop offset={off} stopColor="var(--signal-bearish)" />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                  {/* numeric axis clamped to the payoff-curve range so OI bars
                      don't zoom the chart out to cover the full chain. */}
                  <XAxis dataKey="price" type="number" domain={[curveMin, curveMax]} tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => Math.round(v)} />
                  <YAxis yAxisId="pnl" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                  {showOiOverlay && (
                    <YAxis yAxisId="oi" orientation="right" domain={[-maxOi * 1.1 || -1, maxOi * 1.1 || 1]} tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => Math.abs(v) >= 1e5 ? `${(Math.abs(v) / 1e5).toFixed(1)}L` : Math.abs(v)} />
                  )}
                  <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)' }} labelFormatter={v => `Price ${Math.round(v)}`}
                    formatter={(value, name) => {
                      if (name === 'call_oi') return [value, 'Call OI']
                      if (name === 'put_oi') return [Math.abs(value), 'Put OI']
                      if (name === 'pnl') return [value, 'P&L (At Expiry)']
                      if (name === 'theoretical_pnl') return [value, 'P&L (On Target Date)']
                      return [value, name]
                    }} />
                  <Legend wrapperStyle={{ fontSize: 'var(--type-micro)' }} formatter={name => name === 'pnl' ? 'At Expiry' : name === 'theoretical_pnl' ? 'On Target Date' : name} />
                  <ReferenceLine yAxisId="pnl" y={0} stroke="#64748B" />
                  <ReferenceLine yAxisId="pnl" x={preview.spot} stroke="#E2E8F0" strokeDasharray="3 3" label={{ value: 'Spot', fontSize: 'var(--type-micro)', fill: '#E2E8F0' }} />
                  {(preview.breakevens || []).map(be => (
                    <ReferenceLine key={be} yAxisId="pnl" x={be} stroke="var(--color-warning)" strokeDasharray="4 2" label={{ value: `BE ${be}`, fontSize: 'var(--type-micro)', fill: 'var(--color-warning)', position: 'insideBottomRight' }} />
                  ))}
                  <Area yAxisId="pnl" type="monotone" dataKey="pnl" name="pnl" stroke="url(#pnlStroke)" strokeWidth={2} fill="url(#pnlFill)" />
                  {showOiOverlay && <Bar yAxisId="oi" dataKey="call_oi" fill="var(--instrument-call)" fillOpacity={0.75} stroke="var(--instrument-call)" strokeOpacity={0.9} barSize={8} />}
                  {showOiOverlay && <Bar yAxisId="oi" dataKey="put_oi" fill="var(--instrument-put)" fillOpacity={0.75} stroke="var(--instrument-put)" strokeOpacity={0.9} barSize={8} />}
                  {theoreticalCurve && (
                    <Line yAxisId="pnl" type="monotone" dataKey="theoretical_pnl" name="theoretical_pnl" stroke="#9F7AEA" strokeWidth={2} strokeDasharray="5 3" dot={false} connectNulls />
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            )
          })()}
          {showOiOverlay && !chainData && (
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '0.3rem' }}>Loading OI data…</div>
          )}

          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.6rem', alignItems: 'center' }}>
            <input aria-label="Strategy name"  placeholder="Strategy name" value={saveName} onChange={e => setSaveName(e.target.value)} style={inputStyle} />
            <button onClick={doSave} disabled={busy} style={{ ...smallBtnStyle, background: justSaved ? 'rgba(74,127,179,0.3)' : 'rgba(74,127,179,0.15)', color: 'var(--color-accent-blue)' }}>
              {justSaved ? '✓ Saved' : 'Save Strategy'}
            </button>
          </div>
        </div>
      )}

      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Saved Strategies — {symbol}
        </div>
        {saved.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>None saved yet.</div>}
        {saved.map(s => (
          <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.3rem 0', fontSize: 'var(--type-label)' }}>
            <span style={{ color: '#E2E8F0' }}>{s.name}</span>
            <button onClick={() => setDeleteModal({ id: s.id, name: s.name })} style={{ ...smallBtnStyle, color: 'var(--color-negative)' }}>Delete</button>
          </div>
        ))}
      </div>
    </div>
    </>
  )
}

const selectStyle = {
  fontSize: 'var(--type-label)', padding: '0.3rem', borderRadius: '4px',
  background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', color: '#E2E8F0',
}
const inputStyle = {
  fontSize: 'var(--type-label)', padding: '0.3rem 0.4rem', borderRadius: '4px', width: '90px',
  background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', color: '#E2E8F0',
}
const smallBtnStyle = {
  fontSize: 'var(--type-label)', padding: '0.35rem 0.6rem', borderRadius: '6px',
  background: 'rgba(255,255,255,0.04)', border: '1px solid var(--color-border)',
  color: '#94A3B8', cursor: 'pointer', fontFamily: 'var(--font-mono)',
}
// P8: header and leg rows share one column template, so the labels sit directly
// above the inputs they name. They previously drifted because the header used
// fixed widths while the row used flex + a 90px input width.
const LEG_GRID = '64px 58px minmax(0, 1fr) 64px minmax(0, 1fr) 32px'
const thStyle = {
  padding: '0.3rem 0.5rem', fontSize: 'var(--type-label)', letterSpacing: '0.06em', textTransform: 'uppercase',
}
const tdStyle = {
  padding: '0.3rem 0.5rem',
}
