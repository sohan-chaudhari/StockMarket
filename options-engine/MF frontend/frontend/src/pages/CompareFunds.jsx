import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { PushPin, PushPinSlash, Star, Columns, Check } from '../components/icons'
import {
  compareFunds, getRollingReturns, getCategories, getPeerAnalysis, getCompareSeries,
  getPortfolioOverlap,
} from '../api/funds'
import Layout from '../components/Layout'
import FundCombobox from '../components/FundCombobox'
import CompareHero from '../components/compare/CompareHero'
import CompareVerdict from '../components/compare/CompareVerdict'
import ReturnsBars from '../components/compare/ReturnsBars'
import PercentileStrip from '../components/compare/PercentileStrip'
import RiskReturnMap from '../components/compare/RiskReturnMap'
import OverallRankingBars from '../components/compare/OverallRankingBars'
import GroupScoreBars from '../components/compare/GroupScoreBars'
import SectionNav from '../components/compare/SectionNav'
import GrowthCompareChart from '../components/compare/GrowthCompareChart'
import UnderwaterChart from '../components/compare/UnderwaterChart'
import CalendarYearHeatmap from '../components/compare/CalendarYearHeatmap'
import OverlapMatrix from '../components/compare/OverlapMatrix'
import CostImpactPanel from '../components/compare/CostImpactPanel'
import { Panel, Button, EmptyState, Badge, Skeleton } from '../components/ui'
import MetricHelp from '../components/analytics/MetricHelp'
import userMessage from '../lib/apiError'
import { ConsistencyHeatmap } from '../components/viz'
import { theme } from '../lib/theme'
import { fundColor, colorMap } from '../lib/compareColors'
import { buildPeerByCode } from '../lib/comparePercentiles'
import { setCompareContext, clearCompareContext } from '../lib/compareContext'
import { fmtMetric } from '../lib/compareMetrics'
import {
  listWatchlist, addToWatchlist, removeFromWatchlist, isInWatchlist,
} from '../lib/savedViews'

const MAX_FUNDS = 5

// Collapse the raw SEBI category list to canonical keys (several raw names map
// to one key), summing the per-(name, plan) counts so the label matches the
// collapsed universe the selector searches.
function groupCategories(raw) {
  const map = new Map()
  for (const c of raw) {
    const key = c.key || c.name
    if (!map.has(key)) map.set(key, { key, label: c.label || c.name, count: 0 })
    map.get(key).count += c.fund_count ?? 0
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label))
}

// Direction-aware quartile colouring driven by the universe percentile snapshot
// (0–100, higher = better). Q1 is best.
const QUARTILE_BG = {
  1: theme.positive.bgSoft,
  2: theme.accent.bgSoft,
  3: theme.warning.bgSoft,
  4: theme.negative.bgSoft,
}
const QUARTILE_TEXT = {
  1: theme.positive.base,
  2: theme.accent.light,
  3: theme.warning.base,
  4: theme.negative.base,
}
const QUARTILE_LABEL = { 1: 'Q1 (top)', 2: 'Q2', 3: 'Q3', 4: 'Q4 (bottom)' }

function quartileOfPercentile(pct) {
  if (pct == null || !Number.isFinite(pct)) return null
  if (pct >= 75) return 1
  if (pct >= 50) return 2
  if (pct >= 25) return 3
  return 4
}

function ToggleGroup({ value, options, onChange, ariaLabel }) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex overflow-hidden rounded-lg border border-[rgba(255,255,255,0.08)]"
    >
      {options.map(o => {
        const active = value === o.value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className="px-3 py-1.5 text-[0.75rem] font-medium transition-colors"
            style={{
              background: active ? theme.accent.bg : 'transparent',
              color: active ? theme.accent.light : theme.text.muted,
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function PinButton({ pinned, onClick, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
      title={pinned ? 'Unpin (keeps it at the top)' : 'Pin to the top'}
      className="shrink-0 rounded p-1.5 transition-colors hover:bg-[rgba(255,255,255,0.06)]"
      style={{ color: pinned ? theme.accent.light : theme.text.muted }}
    >
      {pinned ? <PushPin size={12} /> : <PushPinSlash size={12} />}
    </button>
  )
}

export default function CompareFunds() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const [selected, setSelected] = useState([])

  const [pinned, setPinned] = useState(() => new Set())
  const [watch, setWatch] = useState(() => new Set())
  const [hidden, setHidden] = useState(() => new Set())
  const [colsOpen, setColsOpen] = useState(false)

  const [planFilter, setPlanFilter] = useState('Direct')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [categories, setCategories] = useState([])

  useEffect(() => {
    setWatch(new Set(listWatchlist().map(f => String(f.scheme_code))))
    getCategories()
      .then(r => setCategories(groupCategories(r.data.categories ?? [])))
      .catch(() => setCategories([]))
  }, [])

  function addFund(fund) {
    setSelected(prev => {
      if (prev.length >= MAX_FUNDS) return prev
      if (prev.some(f => String(f.scheme_code) === String(fund.scheme_code))) return prev
      return [...prev, { scheme_code: fund.scheme_code, scheme_name: fund.scheme_name }]
    })
  }

  function removeFund(code) {
    // Only the selection changes. The comparison is a cached query KEYED on the selection, so
    // removing a fund invalidates and refetches it automatically - the old code had to clear six
    // separate pieces of state here by hand, and could forget one.
    setSelected(prev => prev.filter(f => String(f.scheme_code) !== String(code)))
  }

  function togglePin(code) {
    setPinned(prev => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  function toggleWatch(fund) {
    const code = String(fund.scheme_code)
    if (isInWatchlist(code)) {
      removeFromWatchlist(code)
      setWatch(prev => { const n = new Set(prev); n.delete(code); return n })
    } else {
      addToWatchlist(fund)
      setWatch(prev => new Set(prev).add(code))
    }
  }

  /* ── The comparison, CACHED and CONCURRENT ───────────────────────────────────
     This used to be `runComparison()`, a ~60-line chain of six endpoints writing into six
     `useState` values and re-run on every mount - so navigating back re-fetched everything,
     including a per-fund fan-out of peer-analysis and rolling-returns calls.

     It is now ONE cached query keyed on the selected codes, so returning to a comparison is
     instant.

     **The four stages run CONCURRENTLY.** They were previously awaited in series, on the belief
     they were dependent - they are not: the per-fund fan-out, the aligned series and the
     look-through overlap are all keyed on the scheme codes alone, which are known before any
     request is sent. Only `compareFunds` is required (the page cannot render without it); the
     rest tolerate individual failures. Running them together collapses the critical path from
     `sum(stages)` to `max(stage)` - measured at ~4.5s -> ~1s on a broad category.

     Because the key IS the selection, adding or removing a fund re-fetches automatically - which
     is why `removeFund` no longer has to clear six pieces of state by hand. */
  const selectedCodes = useMemo(() => selected.map((f) => String(f.scheme_code)), [selected])
  const compareKey = useMemo(() => [...selectedCodes].sort().join(','), [selectedCodes])

  const compareQuery = useQuery({
    queryKey: ['compare', compareKey],
    enabled: selectedCodes.length >= 2,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const codes = compareKey.split(',')

      // Kick every stage off immediately. `overlapP` carries its own `catch` so a rejected
      // overlap never becomes an unhandled rejection while `compareP` is being awaited.
      const compareP = compareFunds(codes)
      const peersP = Promise.allSettled(codes.map(c => getPeerAnalysis(c)))
      const rollingsP = Promise.allSettled(codes.map(c => getRollingReturns(c)))
      const seriesP = Promise.allSettled([
        getCompareSeries(codes, 'growth', 5),
        getCompareSeries(codes, 'drawdown', 5),
        getCompareSeries(codes, 'calendar', 5),
      ])
      const overlapP = getPortfolioOverlap({
        funds: codes.map((c) => ({ scheme_code: c, portfolio_weight: 1 / codes.length })),
      }).then(v => ({ ok: true, v })).catch(ovErr => ({ ok: false, ovErr }))

      // Only the comparison is mandatory: without it there is no page.
      const r = await compareP
      const data = r.data

      const [peers, rollings, seriesResults, overlapResult] = await Promise.all([
        peersP, rollingsP, seriesP, overlapP,
      ])

      const nextPeer = {}
      const nextRolling = {}
      codes.forEach((c, i) => {
        if (peers[i].status === 'fulfilled') {
          const d = peers[i].value.data
          const byMetric = {}
          for (const mr of (d.metric_ranks ?? [])) {
            if (mr?.metric) byMetric[mr.metric] = mr
          }
          nextPeer[c] = { ...d, byMetric }
        }
        if (rollings[i].status === 'fulfilled') nextRolling[c] = rollings[i].value.data
      })

      // One aligned series request per kind for all funds (not N per chart).
      const [g, dd, cal] = seriesResults

      // Look-through portfolio overlap (honest gap when disclosures are sparse).
      let nextOverlap = null
      let nextOverlapError = ''
      if (overlapResult.ok) {
        nextOverlap = overlapResult.v.data
      } else {
        nextOverlapError = userMessage(overlapResult.ovErr, 'Holdings overlap needs at least two funds with disclosed portfolios.')
      }

      return {
        comparison: data,
        peer: nextPeer,
        rolling: nextRolling,
        series: {
          growth: g.status === 'fulfilled' ? g.value.data : null,
          drawdown: dd.status === 'fulfilled' ? dd.value.data : null,
          calendar: cal.status === 'fulfilled' ? cal.value.data : null,
        },
        overlap: nextOverlap,
        overlapError: nextOverlapError,
      }
    },
  })

  const comparison = compareQuery.data?.comparison ?? null
  const peer = compareQuery.data?.peer ?? {}
  const rolling = compareQuery.data?.rolling ?? {}
  const series = compareQuery.data?.series ?? { growth: null, drawdown: null, calendar: null }
  const overlap = compareQuery.data?.overlap ?? null
  const overlapError = compareQuery.data?.overlapError ?? ''
  const loading = compareQuery.isFetching
  const runComparison = compareQuery.refetch
  // Derived from the query rather than held in state: there is no longer a code path that sets it.
  const error = compareQuery.error
    ? userMessage(compareQuery.error, 'Comparison failed')
    : ''

  // The server returns the canonical scheme name; reflect it back onto the selection once, rather
  // than mutating `selected` from inside the fetch as the old code did.
  useEffect(() => {
    if (!comparison) return
    setSelected((prev) => prev.map((f) => {
      const match = (comparison.funds ?? []).find(
        (x) => String(x.scheme_code) === String(f.scheme_code),
      )
      return match ? { scheme_code: match.scheme_code, scheme_name: match.scheme_name } : f
    }))
  }, [comparison])

  // ?codes=<csv> seeding (Screener bulk-compare links here).
  useEffect(() => {
    // UX-014: honour the URL every time it changes. The previous one-shot `seededRef` guard meant
    // that navigating from `/compare?codes=A,B` to `/compare?codes=C,D` — the same pathname, so no
    // remount — was **silently ignored**, and a shared comparison link did nothing.
    const csv = searchParams.get('codes')
    if (!csv) return
    const codes = [...new Set(csv.split(',').map(s => s.trim()).filter(Boolean))].slice(0, MAX_FUNDS)
    if (codes.length < 2) return
    setSelected(codes.map(c => ({ scheme_code: c, scheme_name: '' })))
    // No explicit fetch: the comparison query is keyed on the selection, so setting it is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const funds = useMemo(() => {
    const raw = comparison?.funds ?? []
    const pins = raw.filter(f => pinned.has(String(f.scheme_code)))
    const rest = raw.filter(f => !pinned.has(String(f.scheme_code)))
    return [...pins, ...rest].map((f, i) => ({ ...f, color: fundColor(i), colorIndex: i }))
  }, [comparison, pinned])

  const fundColors = useMemo(() => colorMap(funds), [funds])

  // Peer percentiles per fund/metric (cohort → engine snapshot → peer-analysis).
  const peerByCode = useMemo(() => buildPeerByCode(comparison, peer), [comparison, peer])

  // Publish "what is on screen" so the assistant (which lives above this page)
  // can answer about the current comparison, with payload-derived suggestions.
  useEffect(() => {
    if (!comparison || funds.length < 2) {
      clearCompareContext()
      return undefined
    }
    const ref = comparison.reference || {}
    const leader = funds.find((f) => String(f.scheme_code) === String(comparison.overall_winner))
    const leaderName = leader ? (leader.amc_short_name || leader.scheme_name) : null
    setCompareContext({
      schemeCodes: funds.map((f) => String(f.scheme_code)),
      names: funds.map((f) => f.amc_short_name || f.scheme_name),
      as_of: ref.as_of || null,
      questions: [
        leaderName ? `Why does ${leaderName} lead this comparison?` : 'Which fund leads this comparison?',
        'How do these compare on downside risk?',
        ref.benchmark_code
          ? `How do these compare with the ${ref.benchmark_code} benchmark?`
          : 'How do these compare on cost?',
      ],
    })
    return () => clearCompareContext()
  }, [comparison, funds])

  const metrics = useMemo(() => comparison?.metrics ?? [], [comparison])
  const visibleMetrics = metrics.filter(m => !hidden.has(m.metric_name))
  const showOverall = !hidden.has('__overall__')

  const scatterFunds = useMemo(() => {
    const ref = comparison?.reference
    const modalCodes = new Set(
      (ref?.groups || [])
        .filter((g) => g.category_key === ref?.category_key)
        .flatMap((g) => g.fund_codes || []),
    )
    const val = (code, name) => {
      const m = metrics.find(x => x.metric_name === name)
      const v = m?.values?.[code]
      return v == null ? null : v
    }
    return funds.map(f => {
      const code = f.scheme_code
      const vol = val(code, 'volatility_3y')
      const ret = val(code, 'cagr_3y')
      return {
        id: code,
        name: f.scheme_name,
        volatility: vol == null ? null : vol * 100,
        return: ret == null ? null : ret * 100,
        aum: f.aum_crores ?? null,
        tier: f.tier_display || f.tier || 'Unrated',
        color: f.color,
        // Funds outside the peer-cloud cohort get a dashed ring + a caption note.
        offCohort: modalCodes.size > 0 ? !modalCodes.has(String(code)) : false,
      }
    })
  }, [funds, metrics, comparison])

  const metricValues = useMemo(() => {
    const out = {}
    for (const m of metrics) out[m.metric_name] = m.values
    return out
  }, [metrics])

  // Category-median thresholds (in the scatter's units: % on both axes) so the
  // quadrant split is external and dynamic, not a set midpoint.
  const catMedianVol = useMemo(() => {
    const m = comparison?.reference?.category_average?.volatility_3y?.median
    return m == null ? null : m * 100
  }, [comparison])

  const catMedianRet = useMemo(() => {
    const m = comparison?.reference?.category_average?.cagr_3y?.median
    return m == null ? null : m * 100
  }, [comparison])

  const heatPeriods = useMemo(() => {
    const order = ['1Y', '3Y', '5Y']
    const seen = new Set()
    for (const code of Object.keys(rolling)) {
      for (const w of (rolling[code]?.windows ?? [])) {
        if (w?.label) seen.add(w.label)
      }
    }
    // ConsistencyHeatmap expects [{ key, label }], not bare label strings.
    return [...seen]
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map(label => ({ key: label, label }))
  }, [rolling])

  const heatFunds = useMemo(() => funds.map(f => {
    const code = String(f.scheme_code)
    const r = rolling[code]
    const values = {}
    for (const w of (r?.windows ?? [])) values[w.label] = w.pct_positive
    return {
      id: code,
      name: f.scheme_name,
      isTarget: watch.has(code),
      values,
      score: r?.overall_consistency_score ?? null,
    }
  }), [funds, rolling, watch])

  return (
    <Layout>
      <div className="mb-6">
        <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">Compare Funds</h1>
        <p className="text-[0.8rem] text-[#94A3B8] mt-1">
          Power-Select comparison of 2–{MAX_FUNDS} funds · quartile-coloured, pinnable, benchmark-aware
          {/* UX-013: the comparison's as-of date was only published to the assistant, never shown.
              A figure without its date is the thing the audit flagged most often. */}
          {comparison?.reference?.as_of ? (
            <span className="ml-1 text-[#8A9CB5]">· data as of {comparison.reference.as_of}</span>
          ) : null}
        </p>
      </div>

      {/* Fund selection — z-40 keeps the search dropdown above the sticky nav
          (which is z-30) and the later panels; the dropdown itself is z-50. */}
      <Panel
        title="Select Funds"
        subtitle={`Add 2–${MAX_FUNDS} funds to compare`}
        className="animate-fade-in relative z-40 mb-4"
      >
        <div className="mb-3 flex flex-wrap gap-2">
          {selected.map(f => {
            const code = String(f.scheme_code)
            return (
              <span
                key={code}
                className="inline-flex items-center gap-2 rounded-full border border-[rgba(74,127,179,0.2)] bg-[rgba(74,127,179,0.08)] px-3 py-1 text-[0.8rem] font-medium text-[#7BA8D0]"
              >
                {pinned.has(code) && <PushPin size={11} />}
                <span className="max-w-[180px] truncate">{f.scheme_name || `Fund ${code}`}</span>
                {watch.has(code) && <Star size={11} style={{ color: theme.warning.base }} title="Your Fund" />}
                <button
                  type="button"
                  onClick={() => removeFund(code)}
                  aria-label={`Remove ${f.scheme_name || code}`}
                  // UI-25: this was `p-0 text-base` — an ~16px glyph and therefore an undersized
                  // target, leaning on SC 2.5.8's Inline exception. A 24×24 target (h-6 w-6) meets the
                  // *size* requirement outright, which is strictly better than being excepted. The
                  // negative margins keep the chip's own height unchanged, so this is a hit-area fix
                  // and not a layout change.
                  className="-my-1 -mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border-none bg-transparent p-0 text-[0.9rem] leading-none text-[rgba(123,168,208,0.7)] transition-colors hover:bg-[rgba(255,255,255,0.06)] hover:text-[#7BA8D0]"
                >
                  ×
                </button>
              </span>
            )
          })}
          {selected.length === 0 && (
            <span className="text-[0.85rem] text-[#8A9CB5]">No funds selected yet</span>
          )}
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-3">
          <ToggleGroup
            ariaLabel="Plan type"
            value={planFilter}
            onChange={setPlanFilter}
            options={[
              { value: 'Direct', label: 'Direct' },
              { value: 'Regular', label: 'Regular' },
              { value: 'All', label: 'All plans' },
            ]}
          />
          <select
            className="input-glass cursor-pointer max-w-[280px]"
            aria-label="Filter search by category"
            value={categoryFilter}
            onChange={e => setCategoryFilter(e.target.value)}
          >
            <option value="">All categories</option>
            {categories.map(c => (
              <option key={c.key} value={c.key}>{c.label} ({c.count})</option>
            ))}
          </select>
          <span className="text-[0.75rem] text-[#8A9CB5]">
            {selected.length}/{MAX_FUNDS} selected
          </span>
        </div>

        {selected.length < MAX_FUNDS && (
          <div className="max-w-[440px]">
            <FundCombobox
              onAdd={addFund}
              alreadyAdded={selected.map(f => String(f.scheme_code))}
              planFilter={planFilter}
              categoryKey={categoryFilter}
              maxReached={selected.length >= MAX_FUNDS}
            />
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="primary" size="md" onClick={() => runComparison()} disabled={loading || selected.length < 2}>
            {loading ? 'Comparing…' : 'Compare'}
          </Button>
          {selected.length >= MAX_FUNDS && (
            <span className="text-[0.75rem] text-[#8A9CB5]">Maximum {MAX_FUNDS} funds reached</span>
          )}
          {error && <span className="text-[0.75rem] text-[#E89191]">{error}</span>}
        </div>
      </Panel>

      {/* Section navigation (sticky) once a comparison exists */}
      {comparison && funds.length > 0 && (
        <SectionNav onPrint={() => window.print()} />
      )}

      {/* UX-013: the first comparison used to leave the results area BLANK while only the button
          read "Comparing…". A skeleton shaped like the incoming panels tells the user what is
          coming and keeps the page from looking broken. */}
      {loading && !comparison && selectedCodes.length >= 2 && (
        <Panel className="animate-fade-in mb-4">
          <span className="sr-only" role="status" aria-live="polite">Comparing the selected funds…</span>
          <Skeleton lines={2} />
          <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Skeleton variant="chart" />
            <Skeleton lines={6} />
          </div>
        </Panel>
      )}

      {/* Answer-first header: who wins what + identity cards */}
      {comparison && funds.length > 0 && (
        <div id="short-answer">
          <CompareHero
            funds={funds}
            metrics={metrics}
            reference={comparison.reference}
            onOpen={(code) => navigate(`/funds/${code}`)}
          />
          <CompareVerdict schemeCodes={compareKey ? compareKey.split(',') : []} />
        </div>
      )}

      {/* Cross-sectional comparison: returns + percentile context */}
      {comparison && funds.length > 0 && (
        <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Panel id="returns" title="Trailing Returns" subtitle="Funds vs category median & benchmark · 1Y / 3Y / 5Y">
            <ReturnsBars funds={funds} reference={comparison.reference} />
          </Panel>
          <Panel id="peers" title="Risk-Adjusted vs Peers" subtitle="Universe percentile by metric · Q1 (top) is best">
            <PercentileStrip funds={funds} peerByCode={peerByCode} values={metricValues} />
          </Panel>
        </div>
      )}

      {/* Time-series comparison: growth / drawdown / calendar years */}
      {comparison && funds.length > 0 && series.growth && (
        <Panel
          id="growth" title="Growth of ₹10,000"
          subtitle="Rebased & aligned across funds · benchmark dashed"
          className="animate-fade-in mb-4"
        >
          <GrowthCompareChart
            axis={series.growth.axis}
            series={series.growth.series}
            benchmark={series.growth.benchmark}
            benchmarkCode={series.growth.benchmark_code}
            funds={funds}
          />
        </Panel>
      )}

      {comparison && funds.length > 0 && (series.drawdown || series.calendar) && (
        <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          {series.drawdown && (
            <Panel id="drawdown" title="Drawdown (Underwater)" subtitle="% below each fund's running high · deeper = worse">
              <UnderwaterChart
                axis={series.drawdown.axis}
                series={series.drawdown.series}
                benchmark={series.drawdown.benchmark}
                benchmarkCode={series.drawdown.benchmark_code}
                funds={funds}
              />
            </Panel>
          )}
          {series.calendar && (
            <Panel id="calendar" title="Calendar-Year Returns" subtitle="Discrete annual return · green positive / red negative">
              <CalendarYearHeatmap
                years={series.calendar.axis}
                series={series.calendar.series}
                benchmark={series.calendar.benchmark}
                benchmarkCode={series.calendar.benchmark_code}
                funds={funds}
              />
            </Panel>
          )}
        </div>
      )}

      {/* Cost + look-through overlap */}
      {comparison && funds.length > 0 && (
        <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Panel id="cost" title="Cost" subtitle="Expense ratio vs category median · rupee impact">
            <CostImpactPanel funds={funds} reference={comparison.reference} />
          </Panel>
          <Panel id="overlap" title="Portfolio Overlap" subtitle="Look-through shared holdings · >60% ≈ duplication">
            <OverlapMatrix result={overlap} funds={funds} error={overlapError} />
          </Panel>
        </div>
      )}

      {/* Comparison table — heatmap matrix */}
      {comparison && funds.length > 0 && (
        <Panel
          id="matrix" title="Heatmap Matrix"
          subtitle="Exact values, coloured by universe percentile quartile (Q1 best)"
          action={(
            <div className="flex items-center gap-3">
              <div className="hidden items-center gap-2 sm:flex">
                {[
                  { q: 1, label: 'Q1 (Top 25%)', color: theme.positive.base },
                  { q: 2, label: 'Q2 (25–50%)', color: theme.accent.light },
                  { q: 3, label: 'Q3 (50–75%)', color: theme.warning.base },
                  { q: 4, label: 'Q4 (Bottom 25%)', color: theme.negative.base },
                ].map(({ q, label, color }) => (
                  <span key={q} className="flex items-center gap-1 text-[0.65rem] text-[#94A3B8]">
                    <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} />
                    {label}
                  </span>
                ))}
              </div>
              <div className="relative">
                <Button size="sm" variant="ghost" onClick={() => setColsOpen(o => !o)}>
                  <Columns size={13} /> Columns ({visibleMetrics.length + (showOverall ? 1 : 0)}/{metrics.length + 1})
                </Button>
              {colsOpen && (
                <>
                  <button
                    type="button"
                    aria-label="Close column picker"
                    className="fixed inset-0 z-40 cursor-default"
                    onClick={() => setColsOpen(false)}
                  />
                  <div className="absolute right-0 top-full z-50 mt-1 w-60 overflow-hidden rounded-lg border border-[rgba(148,163,184,0.12)] bg-[#131313] p-2 shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
                    {[
                      { key: '__overall__', label: 'Overall Score' },
                      ...metrics.map(m => ({ key: m.metric_name, label: m.display_name })),
                    ].map(c => {
                      const on = !hidden.has(c.key)
                      return (
                        <button
                          key={c.key}
                          type="button"
                          onClick={() => setHidden(prev => {
                            const next = new Set(prev)
                            if (next.has(c.key)) next.delete(c.key)
                            else next.add(c.key)
                            return next
                          })}
                          className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[0.75rem] text-[#CBD2DC] hover:bg-[rgba(255,255,255,0.04)]"
                        >
                          <span>{c.label}</span>
                          {on && <Check size={13} style={{ color: theme.positive.base }} />}
                        </button>
                      )
                    })}
                  </div>
                </>
              )}
            </div>
            </div>
          )}
          bodyFlush
          className="animate-fade-in mb-4"
        >
          <div className="overflow-x-auto">
            <table className="matrix-table" aria-label="Power-Select fund comparison">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10" style={{ minWidth: '200px', background: theme.background.card }}>Fund</th>
                  {visibleMetrics.map(m => (
                    <th key={m.metric_name} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {m.display_name}
                      {/* UX-045: the matrix's ~16 metric names now carry a one-hop link to their
                          definition, so reading a metric is at most two disclosure levels deep. */}
                      <MetricHelp metricKey={m.metric_name} label={m.display_name} />
                      <span
                        className="ml-1 text-[0.6rem] font-normal"
                        style={{ color: theme.text.muted }}
                        title={m.higher_is_better ? 'Higher is better' : 'Lower is better'}
                      >
                        {m.higher_is_better ? '▲' : '▼'}
                      </span>
                    </th>
                  ))}
                  {showOverall && (
                    <th style={{ textAlign: 'right' }}>Overall</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {funds.map(f => {
                  const code = String(f.scheme_code)
                  const isPinned = pinned.has(code)
                  const isYours = watch.has(code)
                  const peerInfo = peerByCode[code]
                  return (
                    <tr key={code}>
                      <td className="sticky left-0 z-10" style={{ background: theme.background.card }}>
                        <div className="flex items-start gap-1.5">
                          <span
                            className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full"
                            style={{ background: fundColors[code] }}
                            aria-hidden="true"
                          />
                          <PinButton
                            pinned={isPinned}
                            onClick={() => togglePin(code)}
                            label={f.scheme_name}
                          />
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => navigate(`/funds/${f.scheme_code}`)}
                              className="block max-w-[220px] border-none bg-transparent p-0 text-left text-[0.8rem] font-semibold leading-snug text-[#7BA8D0] hover:text-[#AEC0D8]"
                            >
                              {f.scheme_name}
                            </button>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[0.65rem] text-[#8A9CB5]">
                              <span>{f.amc_name}</span>
                              {isYours && <Badge variant="amber" size="sm">Your Fund</Badge>}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span className="text-[0.65rem] text-[#8A9CB5]">
                                {f.category || '—'}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleWatch(f)}
                                aria-label={isYours ? 'Remove from watchlist' : 'Add to watchlist'}
                                title={isYours ? 'In your watchlist' : 'Add to watchlist'}
                                className="flex h-6 w-6 items-center justify-center rounded p-0.5 transition-colors hover:bg-[rgba(255,255,255,0.06)]"
                                style={{ color: isYours ? theme.warning.base : theme.text.muted }}
                              >
                                <Star size={11} fill={isYours ? theme.warning.base : 'none'} />
                              </button>
                            </div>
                          </div>
                        </div>
                      </td>
                      {visibleMetrics.map(m => {
                        const v = m.values?.[f.scheme_code] ?? null
                        const mr = peerInfo?.byMetric?.[m.metric_name]
                        const pct = mr?.percentile != null ? Number(mr.percentile) : null
                        const q = pct == null ? null : (mr?.quartile ?? quartileOfPercentile(pct))
                        const isWinner = m.winner != null && m.winner === f.scheme_code
                        return (
                          <td
                            key={m.metric_name}
                            className="num text-right"
                            style={q
                              ? { background: QUARTILE_BG[q], color: QUARTILE_TEXT[q], fontWeight: isWinner ? 700 : 600 }
                              : { background: 'rgba(148,163,184,0.055)', color: theme.text.secondary }}
                            title={pct != null
                              ? `${m.display_name}: ${Number(pct).toFixed(0)}th percentile · ${QUARTILE_LABEL[q]}${mr?.category_rank != null ? ` · #${mr.category_rank}/${mr.n_peers}` : ''}`
                              : `${m.display_name}: peer percentile unavailable${v == null ? ' (no value for this fund)' : ''}`}
                          >
                            {fmtMetric(m.metric_name, v)}
                            {isWinner && <span className="ml-1 text-[0.7rem]">★</span>}
                          </td>
                        )
                      })}
                      {showOverall && (
                        <td
                          className="num text-right"
                          style={{
                            color: comparison.overall_winner === f.scheme_code ? theme.positive.base : theme.text.secondary,
                            fontWeight: comparison.overall_winner === f.scheme_code ? 700 : 500,
                          }}
                        >
                          {comparison.overall_scores?.[f.scheme_code] != null
                            ? Number(comparison.overall_scores[f.scheme_code]).toFixed(1)
                            : '—'}
                          {comparison.overall_winner === f.scheme_code && <span className="ml-1 text-[0.7rem]">★</span>}
                        </td>
                      )}
                    </tr>
                  )
                })}

                {/* Reference rows — the real category average (canonical Growth
                    peers of the modal category+plan, median) and benchmark. */}
                {comparison.reference && [
                  {
                    key: 'Category average',
                    suffix: comparison.reference.n_peers ? ` (${comparison.reference.n_peers})` : '',
                    pick: (m) => comparison.reference.category_average?.[m.metric_name]?.median,
                  },
                  {
                    key: 'Benchmark',
                    suffix: comparison.reference.benchmark_code ? ` (${comparison.reference.benchmark_code})` : '',
                    pick: (m) => comparison.reference.benchmark?.[m.metric_name],
                  },
                ].map((row) => (
                  <tr key={row.key} style={{ background: 'rgba(255,255,255,0.015)' }}>
                    <td className="sticky left-0 z-10 text-[0.7rem] font-semibold uppercase tracking-wide text-[#8A9CB5]" style={{ background: theme.background.card }}>
                      {row.key}{row.suffix}
                    </td>
                    {visibleMetrics.map((m) => {
                      const v = row.pick(m)
                      return (
                        <td key={m.metric_name} className="num text-right text-[0.75rem] text-[#94A3B8]">
                          {v == null ? '—' : fmtMetric(m.metric_name, v)}
                        </td>
                      )
                    })}
                    {showOverall && <td className="num text-right text-[0.75rem] text-[#8A9CB5]">—</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-[rgba(148,163,184,0.08)] bg-[rgba(255,255,255,0.01)] px-4 py-3 text-[0.7rem] text-[#8A9CB5]">
            ★ Best value for this metric · ▲ higher is better ▼ lower is better · cell colour = universe
            percentile quartile · past performance does not guarantee future results
          </div>
        </Panel>
      )}

      {/* Grouped normalised scores — alternative read of the matrix */}
      {comparison && funds.length > 0 && (
        <Panel
          id="scores" title="Grouped Scores"
          subtitle="Normalised contribution across metric groups · alternative read"
          className="animate-fade-in mb-4"
        >
          <GroupScoreBars funds={funds} metrics={metrics} reference={comparison.reference} />
        </Panel>
      )}

      {comparison && funds.length > 0 && (
        <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Panel
            id="risk" title="Risk–Return"
            subtitle="3Y CAGR vs 3Y volatility · split at the category median"
            className="animate-fade-in"
            action={<Badge size="sm">{funds.length} funds</Badge>}
          >
            <RiskReturnMap
              funds={scatterFunds}
              cloud={comparison.reference?.peer_cloud || []}
              cohortLabel={comparison.reference?.category_label}
              nPeers={comparison.reference?.n_peers}
              mixed={Boolean(comparison.reference?.mixed_categories)}
              height={340}
              xThreshold={catMedianVol}
              yThreshold={catMedianRet}
            />
          </Panel>

          <Panel
            id="ranking" title="Overall Ranking"
            subtitle="Weighted composite score · compared funds"
            className="animate-fade-in"
          >
            <OverallRankingBars
              funds={funds}
              scores={comparison.overall_scores}
              winner={comparison.overall_winner}
            />
          </Panel>
        </div>
      )}

      {comparison && funds.length > 0 && (
        <Panel
          id="consistency" title="Consistency Heatmap"
          subtitle="Share of positive rolling windows by period · per-period quartile"
          className="animate-fade-in mb-4"
        >
          <ConsistencyHeatmap
            funds={heatFunds}
            periods={heatPeriods}
            scoreLabel="Consistency"
          />
        </Panel>
      )}

      {comparison && funds.length === 0 && (
        <Panel className="animate-fade-in">
          <EmptyState title="No comparison data" reason="The selected schemes returned no comparable metrics." />
        </Panel>
      )}
    </Layout>
  )
}

