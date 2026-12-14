import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams, Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { listFunds } from '../api/funds'
import Layout from '../components/Layout'
import { Button, Badge, EmptyState, LoadingOverlay } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import { directionMark } from '../lib/signals'
import PerformanceReference from '../components/fund/PerformanceReference'
import { CaretRight, CaretDown, CaretUp, X, Plus, PencilSimple, ArrowUpRight, ArrowsClockwise, BookmarkSimple, MagnifyingGlass } from '../components/icons'
import { theme } from '../lib/theme'
import { formatCroresNumber, toNum } from '../lib/format'
import { tierVariant, tierShort } from '../lib/tier'
import { loadPrefs, savePrefs } from '../lib/screenerPrefs'
import { clearScreenerState, loadScreenerState, saveScreenerState } from '../lib/screenerState'
import { CAP_KEYS, SIP_KEYS, enrichFund, collapseVariants } from '../lib/screenerVariants'
import {
  listScreens,
  saveScreen,
  removeScreen,
  decodeScreenParam,
  encodeScreenSnapshot,
  screenShareUrl,
  listWatchlist,
  addToWatchlist,
  removeFromWatchlist,
} from '../lib/savedViews'

/* ── constants ──────────────────────────────────────────────── */

const PAGE_FETCH_SIZE = 3000        // backend per_page cap
const HARD_CAP = 30000              // never fetch more than this many rows
const SOURCE = 'GET /funds?lean=1 (full universe)'
const UNAVAILABLE = 'Data unavailable'

/**
 * Fetch the complete active universe (paginated, compact rows).
 *
 * Module level, and driven by TanStack Query, so the result is CACHED and shared rather than held
 * in component state and discarded on unmount. It used to be an inline `useEffect` body, which is
 * why every visit to /screener re-ran all of this: 3 sequential HTTP requests and ~6.5 s of wall
 * time, repeated every time the user navigated back.
 *
 * **The pages after the first are fetched CONCURRENTLY (PERF-07).** Page 1 reports `total`/`pages`,
 * so the remaining pages are known before any of them is sent — there is no dependency to await,
 * and running them in parallel collapses three round trips into one wall-clock wait (~1.6 s →
 * ~0.6 s measured). `Promise.all` preserves the input order, so the rows still arrive page-1-first.
 */
async function fetchUniverse() {
  const first = await listFunds({ page: 1, per_page: PAGE_FETCH_SIZE, lean: 1 })
  const firstData = first.data || {}
  const rows = Array.isArray(firstData.funds) ? [...firstData.funds] : []
  const total = typeof firstData.total === 'number' ? firstData.total : rows.length
  let dataQuality = firstData.data_quality || null

  const reportedPages = typeof firstData.pages === 'number'
    ? firstData.pages
    : Math.ceil(total / PAGE_FETCH_SIZE)
  const maxPages = Math.min(reportedPages, Math.ceil(HARD_CAP / PAGE_FETCH_SIZE))

  if (maxPages > 1) {
    const rest = await Promise.all(
      Array.from({ length: maxPages - 1 }, (_, i) => listFunds({
        page: i + 2, per_page: PAGE_FETCH_SIZE, lean: 1,
      })),
    )
    for (const r of rest) {
      const data = r.data || {}
      if (Array.isArray(data.funds)) rows.push(...data.funds)
      dataQuality = data.data_quality || dataQuality
    }
  }

  return { rows, total, dataQuality, loadedAt: new Date().toISOString() }
}

const PLAN_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'Direct', label: 'Direct' },
  { value: 'Regular', label: 'Regular' },
]

/** Left-rail section list (order shown to the user). */
const SECTION_LIST = [
  { id: 'scheme', title: 'Scheme Info' },
  { id: 'returns', title: 'Returns' },
  { id: 'risk', title: 'Risk' },
  { id: 'ratios', title: 'Ratios' },
  { id: 'composition', title: 'Portfolio Composition' },
  { id: 'formula', title: 'Custom Formula' },
]


const RANGE_FIELDS = [
  { key: 'cagr_1y', label: '1Y CAGR', group: 'returns', unit: '%', toRaw: (u) => u / 100 },
  { key: 'cagr_3y', label: '3Y CAGR', group: 'returns', unit: '%', toRaw: (u) => u / 100 },
  { key: 'cagr_5y', label: '5Y CAGR', group: 'returns', unit: '%', toRaw: (u) => u / 100 },
  { key: 'alpha_3y', label: '3Y Alpha', group: 'returns', unit: '%', toRaw: (u) => u / 100 },
  { key: 'sharpe_3y', label: '3Y Sharpe', group: 'risk', unit: '', toRaw: (u) => u },
  { key: 'sortino_3y', label: '3Y Sortino', group: 'risk', unit: '', toRaw: (u) => u },
  { key: 'information_ratio', label: 'Info Ratio', group: 'risk', unit: '', toRaw: (u) => u },
  { key: 'volatility_3y', label: '3Y Volatility', group: 'risk', unit: '%', toRaw: (u) => u / 100 },
  { key: 'max_drawdown', label: 'Max Drawdown', group: 'risk', unit: '%', toRaw: (u) => u / 100 },
  { key: 'ulcer_index', label: 'Ulcer Index', group: 'risk', unit: '', toRaw: (u) => u },
  { key: 'top10_concentration', label: 'Top-10 Conc.', group: 'composition', unit: '%', toRaw: (u) => u },
  { key: 'ter_percent', label: 'TER', group: 'ratios', unit: '%', toRaw: (u) => u },
  { key: 'aum_crores', label: 'AUM', group: 'ratios', unit: '₹Cr', toRaw: (u) => u },
  { key: 'tier_score', label: 'Tier Score', group: 'ratios', unit: '', toRaw: (u) => u },
]

const FORMULA_METRICS = [
  'tier_score', 'cagr_1y', 'cagr_3y', 'cagr_5y', 'sharpe_3y', 'sortino_3y',
  'volatility_3y', 'max_drawdown', 'alpha_3y', 'information_ratio',
  'rolling_consistency', 'ulcer_index', 'top10_concentration', 'ter_percent',
  'aum_crores', 'nav_count',
]

const COMPARATORS = {
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '==': (a, b) => a === b,
  '!=': (a, b) => a !== b,
}

/* ── column model ───────────────────────────────────────────── */

const pct = (v, d = 1) => (v == null ? null : `${(Number(v) * 100).toFixed(d)}%`)
const num = (v, d = 2) => (v == null ? null : Number(v).toFixed(d))
const rawPct = (v, d = 1) => (v == null ? null : `${Number(v).toFixed(d)}%`)
const int = (v) => (v == null ? null : Number(v).toLocaleString('en-IN'))

/**
 * Passive domestic index/ETF products are intentionally outside the active-fund
 * quality model. They are not a data failure, so the screener shows a dash
 * instead of the INSUFFICIENT_DATA label. This is display-only: the backend tier
 * enum and the recommendation/Explore exclusion are unchanged.
 */
const PASSIVE_UNTIERED_PEERS = new Set(['equity_index', 'etf_equity'])
const PASSIVE_UNTIERED_TITLE =
  'Not tiered - passive index/ETF; outside the active-fund quality ranking'
const isPassiveUntiered = (fund) => {
  const tier = fund?.tier_display || fund?.tier
  return tier === 'INSUFFICIENT_DATA' && PASSIVE_UNTIERED_PEERS.has(fund?.quality_peers)
}
const tierLabel = (fund) => (
  isPassiveUntiered(fund) ? '-' : (fund?.tier_display || fund?.tier)
)

/** Certified tier -> Badge variant (single vocabulary: lib/tier). */
const COLUMNS = [
  { key: 'rank', label: '#', align: 'right', sortable: false, derived: true, w: 44 },
  { key: 'scheme_name', label: 'Fund', align: 'left', sortable: true, always: true, unit: '' },
  { key: 'tier_score', label: 'Tier Score', align: 'right', sortable: true, dir: 'higher', fmt: (v) => num(v, 1), unit: '', w: 74 },
  { key: 'tier', label: 'Tier', align: 'left', sortable: true, dir: 'higher', unit: '', w: 70,
    sortVal: (f) => ({ Top: 4, Good: 3, Average: 2, Weak: 1, AVOID: 0 }[tierLabel(f)] ?? -1) },
  { key: 'sebi_category', label: 'Category', align: 'left', sortable: true, unit: '', w: 118,
    sortVal: (f) => f.category_label || f.sebi_category || '' },
  { key: 'plan_type', label: 'Plan', align: 'left', sortable: true, unit: '', w: 64 },
  { key: 'cagr_1y', label: '1Y CAGR', align: 'right', sortable: true, dir: 'higher', fmt: (v) => pct(v, 1), unit: '%', w: 68 },
  { key: 'cagr_3y', label: '3Y CAGR', align: 'right', sortable: true, dir: 'higher', fmt: (v) => pct(v, 1), unit: '%', w: 68 },
  { key: 'cagr_5y', label: '5Y CAGR', align: 'right', sortable: true, dir: 'higher', fmt: (v) => pct(v, 1), unit: '%', w: 68 },
  { key: 'sharpe_3y', label: 'Sharpe', align: 'right', sortable: true, dir: 'higher', fmt: (v) => num(v, 2), unit: '', w: 62 },
  { key: 'sortino_3y', label: 'Sortino', align: 'right', sortable: true, dir: 'higher', fmt: (v) => num(v, 2), unit: '', w: 62 },
  { key: 'volatility_3y', label: 'Volatility', align: 'right', sortable: true, dir: 'lower', fmt: (v) => pct(v, 1), unit: '%', w: 76 },
  { key: 'alpha_3y', label: 'Alpha', align: 'right', sortable: true, dir: 'higher', fmt: (v) => pct(v, 2), unit: '%', w: 64 },
  { key: 'information_ratio', label: 'Info Ratio', align: 'right', sortable: true, dir: 'higher', fmt: (v) => num(v, 2), unit: '', w: 72 },
  { key: 'rolling_consistency', label: 'Consistency', align: 'right', sortable: true, dir: 'higher', fmt: (v) => num(v, 2), unit: '', w: 84 },
  { key: 'ulcer_index', label: 'Ulcer', align: 'right', sortable: true, dir: 'lower', fmt: (v) => num(v, 2), unit: '', w: 62 },
  { key: 'top10_concentration', label: 'Top-10', align: 'right', sortable: true, dir: 'lower', fmt: (v) => rawPct(v, 1), unit: '%', w: 66 },
  { key: 'ter_percent', label: 'TER', align: 'right', sortable: true, dir: 'lower', fmt: (v) => rawPct(v, 2), unit: '%', w: 54 },
  { key: 'aum_crores', label: 'AUM', align: 'right', sortable: true, dir: 'higher', fmt: (v) => formatCroresNumber(v), unit: '₹ Cr', unitNote: '₹ Cr', w: 84 },
  { key: 'nav_count', label: 'NAV Pts', align: 'right', sortable: true, dir: 'higher', fmt: (v) => int(v), unit: '', w: 80 },
]

const DEFAULT_VISIBLE = [
  'rank', 'scheme_name', 'tier_score', 'tier', 'cagr_3y',
  'sharpe_3y', 'ter_percent', 'aum_crores',
]

const DEFAULT_SORT = { key: 'tier_score', dir: 'desc' }

const LEAD_W = { expand: 34, select: 38, rank: 44 }

/* ── pre-built screens ──────────────────────────────────────── */

const range = (min, max) => {
  const r = {}
  if (min !== undefined) r.min = String(min)
  if (max !== undefined) r.max = String(max)
  return r
}

const PRESETS = [
  {
    id: 'low_cost_compounders',
    name: 'Low-cost compounders',
    note: 'Direct plans, TER ≤ 1%, 3Y CAGR ≥ 12%, NAV history ≥ 500 pts',
    build: () => ({
      filters: {
        planType: 'Direct',
        minNavCount: '500',
        ranges: { ter_percent: range(undefined, 1), cagr_3y: range(12) },
      },
      sort: { key: 'cagr_3y', dir: 'desc' },
    }),
  },
  {
    id: 'downside_protected',
    name: 'Downside-protected equity',
    note: 'Equity, max drawdown no worse than −20%, Sharpe ≥ 0.5',
    build: () => ({
      filters: {
        planType: 'Direct',
        ranges: { max_drawdown: range(-20), sharpe_3y: range(0.5) },
      },
      sort: { key: 'sharpe_3y', dir: 'desc' },
    }),
  },
  {
    id: 'high_sharpe',
    name: 'High-Sharpe leaders',
    note: '3Y Sharpe ≥ 1.0 with a meaningful NAV history',
    build: () => ({
      filters: { minNavCount: '500', ranges: { sharpe_3y: range(1) } },
      sort: { key: 'sharpe_3y', dir: 'desc' },
    }),
  },
  {
    id: 'debt_stability',
    name: 'Debt stability',
    note: 'Debt categories, volatility ≤ 5%, Ulcer ≤ 2',
    build: (ctx) => ({
      filters: {
        categories: ctx.categories.filter((c) => /debt/i.test(c)),
        ranges: { volatility_3y: range(undefined, 5), ulcer_index: range(undefined, 2) },
      },
      sort: { key: 'sharpe_3y', dir: 'desc' },
    }),
  },
  {
    id: 'concentration_risk',
    name: 'Concentration risk',
    note: 'Top-10 holdings ≥ 50% of the portfolio',
    build: () => ({
      filters: { ranges: { top10_concentration: range(50) } },
      sort: { key: 'top10_concentration', dir: 'desc' },
    }),
  },
  {
    id: 'quality_top',
    name: 'Top tier',
    note: 'Certified Top tier (tier score ≥ 67.5) with a deep NAV history',
    build: () => ({
      filters: { minNavCount: '500', ranges: { tier_score: range(67.5) } },
      sort: { key: 'tier_score', dir: 'desc' },
    }),
  },
]

/* ── helpers ────────────────────────────────────────────────── */

const isBoundSet = (r) =>
  Boolean(r) && ((r.min !== '' && r.min != null) || (r.max !== '' && r.max != null))

function normalizeFilters(f = {}) {
  return {
    search: typeof f.search === 'string' ? f.search : '',
    planType: f.planType || '',
    categories: Array.isArray(f.categories)
      ? f.categories
      : (f.category ? [f.category] : []),
    amcs: Array.isArray(f.amcs) ? f.amcs : (f.amc ? [f.amc] : []),
    minNavCount: f.minNavCount ?? '',
    minSip: f.minSip ?? '',
    capBuckets: Array.isArray(f.capBuckets) ? f.capBuckets : [],
    ranges: f.ranges && typeof f.ranges === 'object' ? f.ranges : {},
    formula: { expr: '', op: '>', threshold: '', ...(f.formula || {}) },
  }
}

const EMPTY_FILTERS = normalizeFilters()

/* ── safe formula parsing (no eval) ─────────────────────────── */

function tokenizeFormula(src) {
  const tokens = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (/\s/.test(ch)) { i += 1; continue }
    if (/[0-9.]/.test(ch)) {
      let j = i
      while (j < src.length && /[0-9.]/.test(src[j])) j += 1
      const value = Number(src.slice(i, j))
      if (!Number.isFinite(value)) return { error: `Invalid number "${src.slice(i, j)}"` }
      tokens.push({ type: 'num', value })
      i = j
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j += 1
      tokens.push({ type: 'ident', value: src.slice(i, j) })
      i = j
      continue
    }
    if ('+-*/()'.includes(ch)) { tokens.push({ type: 'op', value: ch }); i += 1; continue }
    return { error: `Unexpected character "${ch}"` }
  }
  return { tokens }
}

function parseFormula(tokens) {
  let pos = 0
  const peek = () => tokens[pos]
  const parseExpr = () => {
    let left = parseTerm()
    while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = tokens[pos].value
      pos += 1
      left = { type: 'bin', op, left, right: parseTerm() }
    }
    return left
  }
  const parseTerm = () => {
    let left = parseFactor()
    while (peek() && peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = tokens[pos].value
      pos += 1
      left = { type: 'bin', op, left, right: parseFactor() }
    }
    return left
  }
  const parseFactor = () => {
    const t = peek()
    if (!t) throw new Error('Unexpected end of formula')
    if (t.type === 'op' && t.value === '(') {
      pos += 1
      const inner = parseExpr()
      const close = peek()
      if (!close || close.type !== 'op' || close.value !== ')') throw new Error('Missing closing parenthesis')
      pos += 1
      return inner
    }
    if (t.type === 'op' && (t.value === '-' || t.value === '+')) {
      pos += 1
      return { type: 'unary', op: t.value, operand: parseFactor() }
    }
    if (t.type === 'num') { pos += 1; return { type: 'num', value: t.value } }
    if (t.type === 'ident') {
      if (!FORMULA_METRICS.includes(t.value)) throw new Error(`Unknown metric "${t.value}"`)
      pos += 1
      return { type: 'metric', key: t.value }
    }
    throw new Error(`Unexpected token "${t.value}"`)
  }
  const ast = parseExpr()
  if (pos !== tokens.length) throw new Error('Unexpected trailing input')
  return ast
}

function collectKeys(node, acc = new Set()) {
  if (!node) return acc
  if (node.type === 'metric') acc.add(node.key)
  if (node.left) collectKeys(node.left, acc)
  if (node.right) collectKeys(node.right, acc)
  if (node.operand) collectKeys(node.operand, acc)
  return acc
}

function verifyFormula(expr) {
  if (!expr || !expr.trim()) return { ok: false, error: 'Enter a formula to verify.' }
  const { tokens, error } = tokenizeFormula(expr)
  if (error) return { ok: false, error }
  if (!tokens.length) return { ok: false, error: 'Enter a formula to verify.' }
  try {
    const ast = parseFormula(tokens)
    const keys = [...collectKeys(ast)]
    if (!keys.length) return { ok: false, error: 'Reference at least one metric.' }
    return { ok: true, ast, keys }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}

function evalFormula(node, values) {
  switch (node.type) {
    case 'num':
      return node.value
    case 'metric':
      return toNum(values[node.key])
    case 'unary': {
      const v = evalFormula(node.operand, values)
      return v == null ? null : (node.op === '-' ? -v : v)
    }
    case 'bin': {
      const a = evalFormula(node.left, values)
      if (a == null) return null
      const b = evalFormula(node.right, values)
      if (b == null) return null
      if (node.op === '+') return a + b
      if (node.op === '-') return a - b
      if (node.op === '*') return a * b
      if (node.op === '/') return b === 0 ? null : a / b
      return null
    }
    default:
      return null
  }
}

function matchesFilters(fund, filters, formulaAst, formulaApplied) {
  const search = filters.search.trim().toLowerCase()
  if (search && !String(fund.scheme_name || '').toLowerCase().includes(search)) return false

  if (filters.planType && fund._plan !== filters.planType) return false

  if (filters.categories.length) {
    if (!filters.categories.includes(fund.category_key) && !filters.categories.includes(fund.sebi_category)) return false
  }

  if (filters.amcs.length) {
    const amc = String(fund.amc_short_name || fund.amc_name || '').toLowerCase()
    if (!filters.amcs.some((a) => amc === String(a).toLowerCase())) return false
  }

  const minNav = toNum(filters.minNavCount)
  if (minNav != null && !(toNum(fund.nav_count) != null && Number(fund.nav_count) >= minNav)) return false

  const maxSip = toNum(filters.minSip)
  if (maxSip != null) {
    const sip = toNum(fund._sip)
    if (sip == null || sip > maxSip) return false
  }

  if (filters.capBuckets.length) {
    if (!filters.capBuckets.includes(fund._cap)) return false
  }

  for (const field of RANGE_FIELDS) {
    const r = filters.ranges[field.key]
    if (!isBoundSet(r)) continue
    const raw = toNum(fund[field.key])
    if (raw == null) return false
    const min = r.min === '' || r.min == null ? null : field.toRaw(Number(r.min))
    const max = r.max === '' || r.max == null ? null : field.toRaw(Number(r.max))
    if (min != null && !Number.isNaN(min) && raw < min) return false
    if (max != null && !Number.isNaN(max) && raw > max) return false
  }

  if (formulaApplied && formulaAst) {
    const val = evalFormula(formulaAst, fund)
    const threshold = Number(filters.formula.threshold)
    if (val == null || !Number.isFinite(val) || !Number.isFinite(threshold)) return false
    const cmp = COMPARATORS[filters.formula.op]
    if (!cmp || !cmp(val, threshold)) return false
  }

  return true
}

/** Raw (machine-readable) cell for CSV fidelity — numbers stay numbers. */
function cellRaw(col, fund, rank) {
  if (col.key === 'rank') return rank ?? ''
  if (col.key === 'scheme_name') return fund.scheme_name ?? ''
  if (col.key === 'sebi_category') return fund.category_label ?? fund.sebi_category ?? ''
  if (col.key === 'plan_type') return fund._plan ?? ''
  const v = fund[col.key]
  return v == null ? '' : v
}

function csvEscape(value) {
  const s = value == null ? '' : String(value)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function downloadCsv(filename, content) {
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/* ── small presentational pieces ────────────────────────────── */

function NullCell() {
  return (
    <span className="text-[#8A9CB5]" title={UNAVAILABLE} aria-label={UNAVAILABLE}>
      —
    </span>
  )
}

function FilterGroup({ id, title, count, open, onToggle, children }) {
  const panelId = `filter-group-${id}`
  return (
    <div className="border-b border-[rgba(255,255,255,0.06)] last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-center gap-2 py-3 text-left"
      >
        <span className="flex-1 text-[0.9rem] font-semibold text-[#E5E7EB]">
          {title}
          {count > 0 && <span className="ml-1.5 font-normal text-[#7BA8D0]">({count})</span>}
        </span>
        <span className="shrink-0 text-[#8A9CB5]" aria-hidden="true">{open ? <CaretUp size={14} /> : <CaretDown size={14} />}</span>
      </button>
      {open && <div id={panelId} className="pb-4 pt-1">{children}</div>}
    </div>
  )
}

/** Number input that only commits to the filter state after a short pause. */
function DebouncedNumberInput({ value, onCommit, delay = 300, ...rest }) {
  const [local, setLocal] = useState(value ?? '')
  const committed = useRef(value ?? '')
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  useEffect(() => {
    if (String(value ?? '') !== String(committed.current ?? '')) {
      setLocal(value ?? '')
      committed.current = value ?? ''
    }
  }, [value])
  useEffect(() => {
    const t = setTimeout(() => {
      if (String(local) !== String(committed.current ?? '')) {
        committed.current = local
        commitRef.current(local)
      }
    }, delay)
    return () => clearTimeout(t)
  }, [local, delay])
  return <input type="number" value={local} onChange={(e) => setLocal(e.target.value)} {...rest} />
}

function RangeInput({ field, value, onChange, disabled, unavailableReason }) {
  return (
    <div>
      <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">
        {field.label}{field.unit ? ` (${field.unit})` : ''}
      </label>
      <div className="grid grid-cols-2 gap-2">
        <DebouncedNumberInput
          className="input-glass"
          placeholder="min"
          aria-label={`${field.label} minimum`}
          value={value?.min ?? ''}
          disabled={disabled}
          onCommit={(v) => onChange('min', v)}
        />
        <DebouncedNumberInput
          className="input-glass"
          placeholder="max"
          aria-label={`${field.label} maximum`}
          value={value?.max ?? ''}
          disabled={disabled}
          onCommit={(v) => onChange('max', v)}
        />
      </div>
      {disabled && unavailableReason && (
        <p className="mt-1 text-[0.6rem] text-[#8A9CB5]">{unavailableReason}</p>
      )}
    </div>
  )
}

function CheckList({ options, selected, onToggle, searchable = false, emptyLabel = 'No options' }) {
  const [q, setQ] = useState('')
  const shown = searchable && q
    ? options.filter((o) => String(o.label ?? o.value).toLowerCase().includes(q.toLowerCase()))
    : options

  if (!options.length) {
    return <p className="text-[0.7rem] text-[#8A9CB5]">{emptyLabel}</p>
  }

  return (
    <div>
      {searchable && (
        <input
          type="text"
          className="input-glass mb-2"
          placeholder="Filter…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      <div className="max-h-44 space-y-0.5 overflow-y-auto pr-1">
        {shown.map((opt) => {
          const active = selected.includes(opt.value)
          return (
            <label
              key={opt.value}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[0.8rem] text-[#CBD2DC] transition-colors hover:bg-[rgba(255,255,255,0.04)]"
            >
              <input
                type="checkbox"
                checked={active}
                onChange={() => onToggle(opt.value)}
                className="h-3.5 w-3.5 accent-[#4A7FB3]"
              />
              <span className="truncate">{opt.label ?? opt.value}</span>
              <span className="ml-auto shrink-0 font-mono text-[0.7rem] text-[#8A9CB5]">{opt.count}</span>
            </label>
          )
        })}
        {shown.length === 0 && <p className="text-[0.75rem] text-[#8A9CB5]">No matches</p>}
      </div>
    </div>
  )
}

/** Search input with an inset icon and a clear affordance (icon never overlaps text). */
function SearchField({ value, onChange, placeholder, ariaLabel, className = '', inputRef }) {
  return (
    <div className={`relative ${className}`}>
      <MagnifyingGlass
        size={16}
        weight="bold"
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8A9CB5]"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        type="search"
        className="input-glass input-glass--search"
        placeholder={placeholder}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-[#8A9CB5] transition-colors hover:text-[#CBD2DC]"
        >
          <X size={13} />
        </button>
      ) : null}
    </div>
  )
}

function MetricStat({ label, value }) {
  const unavailable = value == null || value === ''
  return (
    <div className="rounded-lg border border-[rgba(255,255,255,0.06)] px-3 py-2">
      <div className="label-xs">{label}</div>
      <div className="val-md mt-0.5">
        {unavailable ? <span className="text-[#8A9CB5]">{UNAVAILABLE}</span> : value}
      </div>
    </div>
  )
}

function ColumnsMenu({ columns, visibleKeys, onToggle, open, setOpen }) {
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, setOpen])
  return (
    <div className="relative" ref={ref}>
      <Button
        variant="ghost"
        size="sm"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Columns
      </Button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 max-h-[60vh] w-56 overflow-y-auto rounded-lg border border-[rgba(148,163,184,0.12)] bg-[#131313] p-2 shadow-[0_8px_32px_rgba(0,0,0,0.5)]"
        >
          {columns.map((col) => (
            <label
              key={col.key}
              className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[0.75rem] text-[#CBD2DC] hover:bg-[rgba(255,255,255,0.03)]"
            >
              <input
                type="checkbox"
                className="accent-[#4A7FB3]"
                checked={visibleKeys.has(col.key)}
                disabled={col.always}
                onChange={() => onToggle(col.key)}
              />
              {col.label}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function Toast({ toast }) {
  if (!toast) return null
  const tones = {
    info: 'border-[rgba(74,127,179,0.3)] bg-[rgba(74,127,179,0.12)] text-[#7BA8D0]',
    success: 'border-[rgba(92,214,138,0.3)] bg-[rgba(92,214,138,0.12)] text-[#7FE0A6]',
    warn: 'border-[rgba(201,180,115,0.3)] bg-[rgba(201,180,115,0.12)] text-[#DACB96]',
  }
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-[120] -translate-x-1/2" role="status" aria-live="polite">
      <div className={`rounded-lg border px-4 py-2 text-[0.8rem] shadow-[0_10px_30px_rgba(0,0,0,0.45)] ${tones[toast.tone] || tones.info}`}>
        {toast.msg}
      </div>
    </div>
  )
}

/* ── page ───────────────────────────────────────────────────── */

export default function Screener() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()

  const prefsRef = useRef(loadPrefs() || {})
  const shellRef = useRef(null)
  const filterSearchRef = useRef(null)
  const [shellH, setShellH] = useState(null)

  /* ── The fund universe, CACHED ────────────────────────────────────────────────
     This used to be plain component state filled by a `useEffect`, which meant every single
     navigation to /screener re-fetched the ENTIRE universe: 3 sequential HTTP requests, ~6.5 s of
     wall time, thrown away on unmount and repeated on every visit. TanStack Query was already
     configured with a staleTime but this path bypassed it completely.

     The universe is rebuilt by the nightly NAV/tier ingestion, so it does not change while someone
     is using the app. A long staleTime is correct here, not a compromise: it makes returning to the
     page instant, and `refetch()` is still available via the refresh button. */
  const universeQuery = useQuery({
    queryKey: ['screener-universe'],
    queryFn: fetchUniverse,
    staleTime: 30 * 60 * 1000,     // the universe changes at most once a day
    gcTime: 60 * 60 * 1000,        // kept an hour, so back/forward navigation is instant
  })

  const funds = useMemo(
    () => (universeQuery.data?.rows ?? []).map(enrichFund),
    [universeQuery.data],
  )
  const universeTotal = universeQuery.data?.total ?? 0
  const truncated = universeQuery.data
    ? universeQuery.data.rows.length < universeQuery.data.total
    : false
  const dataQuality = universeQuery.data?.dataQuality ?? null
  const loadedAt = universeQuery.data?.loadedAt ?? null
  const loading = universeQuery.isLoading
  const refreshing = universeQuery.isFetching
  const error = universeQuery.error
    ? userMessage(universeQuery.error, 'Failed to load the fund universe.')
    : ''
  const loadUniverse = useCallback(() => { universeQuery.refetch() }, [universeQuery.refetch])

  // Keep the page exactly one viewport tall on desktop so ONLY the results card
  // scrolls (never the whole page). Measured, so it is independent of chrome sizes.
  useLayoutEffect(() => {
    const measure = () => {
      const el = shellRef.current
      if (
        !el ||
        typeof window === 'undefined' ||
        typeof window.matchMedia !== 'function' ||
        !window.matchMedia('(min-width: 1024px)').matches
      ) {
        setShellH(null)
        return
      }
      const rect = el.getBoundingClientRect()
      const footer = document.querySelector('footer')
      const footerTop = footer ? footer.getBoundingClientRect().top : window.innerHeight
      const parent = el.parentElement
      const padBottom = parent ? (parseFloat(getComputedStyle(parent).paddingBottom) || 0) : 0
      const avail = footerTop - rect.top - padBottom - 2
      setShellH(Math.max(420, Math.round(avail)))
    }
    measure()
    const id = window.setTimeout(measure, 60)
    window.addEventListener('resize', measure)
    return () => { window.clearTimeout(id); window.removeEventListener('resize', measure) }
  }, [loading])

  // Work state — filters, search, sort — restored from the last visit if it is still fresh.
  //
  // Read once into a ref, like `prefsRef`, so the initialisers below see a stable value and the
  // restore cannot change mid-render.
  //
  // UX-010: a `?f=` snapshot in the URL wins over the stored state. The URL is the shareable,
  // back/forward-safe source; localStorage remains the "resume where I left off" convenience.
  const urlWorkRef = useRef(null)
  if (urlWorkRef.current === null) {
    urlWorkRef.current = decodeScreenParam(searchParams.get('f')) || null
  }
  const workRef = useRef(urlWorkRef.current || loadScreenerState() || {})

  const [filters, setFilters] = useState(() => workRef.current.filters ?? EMPTY_FILTERS)
  const [searchInput, setSearchInput] = useState(() => workRef.current.searchInput ?? '')
  const [filterQuery, setFilterQuery] = useState(() => workRef.current.filterQuery ?? '')
  const [sortKey, setSortKey] = useState(() => workRef.current.sortKey ?? DEFAULT_SORT.key)
  const [sortDir, setSortDir] = useState(() => workRef.current.sortDir ?? DEFAULT_SORT.dir)
  const [page, setPage] = useState(() => workRef.current.page ?? 1)
  const [pageSize, setPageSize] = useState(prefsRef.current.pageSize || 50)
  const [expanded, setExpanded] = useState(null)
  const [selected, setSelected] = useState(() => new Map())
  const [compareNote, setCompareNote] = useState('')
  const [visibleKeys, setVisibleKeys] = useState(() => {
    const saved = prefsRef.current.visibleKeys
    const base = Array.isArray(saved) && saved.length ? saved : DEFAULT_VISIBLE
    return new Set([...base, 'scheme_name', 'tier_score', 'tier'].filter((k) => k !== 'max_drawdown'))
  })
  const [onePerFund, setOnePerFund] = useState(prefsRef.current.onePerFund !== false)
  const [colsOpen, setColsOpen] = useState(false)
  const [showFilters, setShowFilters] = useState(false)
  const [openSections, setOpenSections] = useState(() => new Set())
  const [activePresetId, setActivePresetId] = useState(null)
  const [noteOpen, setNoteOpen] = useState(false)

  const [formulaAst, setFormulaAst] = useState(null)
  const [formulaKeys, setFormulaKeys] = useState([])
  const [formulaError, setFormulaError] = useState('')
  const [formulaOk, setFormulaOk] = useState(false)
  const [formulaApplied, setFormulaApplied] = useState(false)

  const [savedScreens, setSavedScreens] = useState([])
  const [screenName, setScreenName] = useState('')
  const [screenNote, setScreenNote] = useState('')
  const [activeScreenId, setActiveScreenId] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [toast, setToast] = useState(null)
  const [watchCodes, setWatchCodes] = useState(
    () => new Set(listWatchlist().map((f) => String(f.scheme_code))),
  )

  const notify = useCallback((msg, tone = 'info') => setToast({ msg, tone }), [])

  /* The universe fetch itself now lives in `fetchUniverse` (module level, above) and is driven by
     `universeQuery`. There is deliberately NO `useEffect` here: the old one re-fetched the entire
     universe on every mount, which is what made navigating back to this page take seconds. */

  /* derived option lists (no extra network calls), ranked by frequency */
  const toRanked = (values) => {
    const counts = new Map()
    for (const v of values) {
      if (!v) continue
      counts.set(v, (counts.get(v) || 0) + 1)
    }
    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  }
  const categoryOptions = useMemo(() => {
    const counts = new Map()
    const labels = new Map()
    for (const f of funds) {
      const key = f.category_key || f.sebi_category
      if (!key) continue
      counts.set(key, (counts.get(key) || 0) + 1)
      if (!labels.has(key)) labels.set(key, f.category_label || f.sebi_category || key)
    }
    return [...counts.entries()]
      .map(([value, count]) => ({ value, label: labels.get(value) || value, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  }, [funds])
  const categoryLabels = useMemo(() => {
    const m = new Map()
    for (const f of funds) {
      const key = f.category_key || f.sebi_category
      if (key && !m.has(key)) m.set(key, f.category_label || f.sebi_category || key)
    }
    return m
  }, [funds])
  const amcOptions = useMemo(() => toRanked(funds.map((f) => f.amc_short_name || f.amc_name)), [funds])
  const capKey = useMemo(
    () => CAP_KEYS.find((k) => funds.some((f) => f[k] != null && f[k] !== '')) || null,
    [funds],
  )
  const capOptions = useMemo(
    () => (capKey ? toRanked(funds.map((f) => f[capKey])) : []),
    [funds, capKey],
  )
  const sipAvailable = useMemo(
    () => SIP_KEYS.some((k) => funds.some((f) => f[k] != null && f[k] !== '')),
    [funds],
  )

  const merge = useCallback((patch) => {
    setFilters((prev) => ({ ...prev, ...patch }))
    setDirty(true)
    setActivePresetId(null)
  }, [])
  const update = merge

  /* keep the search box in sync when filters are restored, shared or reset */
  useEffect(() => {
    setSearchInput((prev) => (prev === filters.search ? prev : filters.search))
  }, [filters.search])

  /* debounce the search term */
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((prev) => {
        if (prev.search === searchInput) return prev
        setActivePresetId(null)
        return { ...prev, search: searchInput }
      })
    }, 250)
    return () => clearTimeout(t)
  }, [searchInput])

  const setRange = useCallback((key, bound, value) => {
    setFilters((prev) => {
      const current = prev.ranges[key] || { min: '', max: '' }
      return { ...prev, ranges: { ...prev.ranges, [key]: { ...current, [bound]: value } } }
    })
    setDirty(true)
    setActivePresetId(null)
  }, [])

  const clearRange = useCallback((key) => {
    setFilters((prev) => {
      const next = { ...prev.ranges }
      delete next[key]
      return { ...prev, ranges: next }
    })
    setDirty(true)
    setActivePresetId(null)
  }, [])

  const setFormula = useCallback((patch) => {
    setFilters((prev) => ({ ...prev, formula: { ...prev.formula, ...patch } }))
    setFormulaAst(null)
    setFormulaKeys([])
    setFormulaOk(false)
    setFormulaError('')
    setFormulaApplied(false)
    setDirty(true)
    setActivePresetId(null)
  }, [])

  function clearFormula() {
    setFilters((prev) => ({ ...prev, formula: { expr: '', op: '>', threshold: '' } }))
    setFormulaAst(null)
    setFormulaKeys([])
    setFormulaOk(false)
    setFormulaError('')
    setFormulaApplied(false)
  }

  function handleVerifyFormula() {
    const parsed = verifyFormula(filters.formula.expr)
    if (parsed.ok) {
      setFormulaAst(parsed.ast)
      setFormulaKeys(parsed.keys)
      setFormulaOk(true)
      setFormulaError('')
    } else {
      setFormulaAst(null)
      setFormulaKeys([])
      setFormulaOk(false)
      setFormulaError(parsed.error)
    }
  }

  function handleApplyFormula() {
    const parsed = verifyFormula(filters.formula.expr)
    if (!parsed.ok) {
      setFormulaAst(null)
      setFormulaOk(false)
      setFormulaError(parsed.error)
      return
    }
    setFormulaAst(parsed.ast)
    setFormulaKeys(parsed.keys)
    setFormulaOk(true)
    setFormulaError('')
    setFormulaApplied(true)
    notify('Formula applied to the result set', 'success')
  }

  function insertMetric(metric) {
    const expr = filters.formula.expr
    const next = expr && !/\s$/.test(expr) ? `${expr} ${metric}` : `${expr}${metric}`
    setFormula({ expr: next })
  }

  /* restore a shared / saved screen */
  useEffect(() => {
    const screens = listScreens()
    setSavedScreens(screens)
    const shared = decodeScreenParam(searchParams.get('s'))
    const byId = searchParams.get('screen')
    const initial = shared || (byId ? screens.find((s) => s.id === byId) : null)
    if (!initial) return
    const nextFilters = normalizeFilters(initial.filters)
    setFilters(nextFilters)
    const s = initial.sort || {}
    if (s.key) setSortKey(s.key)
    if (s.dir) setSortDir(s.dir)
    if (byId && !shared) setActiveScreenId(byId)
    if (nextFilters.formula?.expr) {
      const parsed = verifyFormula(nextFilters.formula.expr)
      if (parsed.ok) {
        setFormulaAst(parsed.ast)
        setFormulaKeys(parsed.keys)
        setFormulaOk(true)
        setFormulaApplied(true)
      }
    }
  }, [searchParams])

  /* UX-010: keep the URL in step with the filters, so a screener view is shareable and survives
     back/forward. `replace` — a filter change is not a navigation. A named or shared screen
     (`?screen=` / `?s=`) owns the URL, so we never overwrite it. The equality check is what stops
     the effect from looping on its own write. */
  useEffect(() => {
    if (searchParams.get('screen')) return
    const encoded = encodeScreenSnapshot({ filters, sort: { key: sortKey, dir: sortDir } })
    if (!encoded) return
    if (searchParams.get('f') === encoded) return
    setSearchParams({ f: encoded }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, sortKey, sortDir])

  /* reset to page 1 whenever the result set changes.
     UX-019: the first run is skipped. This effect used to fire on mount and unconditionally
     `setPage(1)`, which overwrote the page that had just been restored from the persisted screener
     state — so the stored page number was never actually honoured, and the compare selection was
     wiped on every mount. It still resets when the result set genuinely changes. */
  const resetSkipRef = useRef(true)
  useEffect(() => {
    if (resetSkipRef.current) {
      resetSkipRef.current = false
      return
    }
    setPage(1)
    setSelected(new Map())
    setCompareNote('')
  }, [filters, sortKey, sortDir, pageSize, onePerFund])

  /* persist UI prefs */
  useEffect(() => {
    savePrefs({ visibleKeys: [...visibleKeys], pageSize, onePerFund })
  }, [visibleKeys, pageSize, onePerFund])

  /* persist work state — filters, search, sort — with a TTL (see lib/screenerState.js).
   *
   * Deliberately separate from the prefs effect above: preferences have no expiry, work state does.
   * Debounced, because a search box fires on every keystroke and writing to localStorage that often
   * is a synchronous main-thread cost for a value nobody reads until the page is left. */
  useEffect(() => {
    const id = window.setTimeout(() => {
      saveScreenerState({ filters, searchInput, filterQuery, sortKey, sortDir, page })
    }, 400)
    return () => window.clearTimeout(id)
  }, [filters, searchInput, filterQuery, sortKey, sortDir, page])

  const deferredFilters = useDeferredValue(filters)

  const baseFiltered = useMemo(
    () => funds.filter((f) => matchesFilters(f, deferredFilters, formulaAst, formulaApplied)),
    [funds, deferredFilters, formulaAst, formulaApplied],
  )

  const filtered = useMemo(
    () => (onePerFund ? collapseVariants(baseFiltered) : baseFiltered),
    [baseFiltered, onePerFund],
  )

  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    const col = COLUMNS.find((c) => c.key === sortKey)
    const get = (f) => (col?.sortVal ? col.sortVal(f) : sortKey === 'plan_type' ? f._plan : f[sortKey])
    return [...filtered].sort((a, b) => {
      const av = get(a)
      const bv = get(b)
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'string' || typeof bv === 'string') {
        return String(av).localeCompare(String(bv)) * dir
      }
      return (av - bv) * dir
    })
  }, [filtered, sortKey, sortDir])

  const quartiles = useMemo(() => {
    const out = {}
    for (const col of COLUMNS) {
      if (!col.dir) continue
      const vals = filtered
        .map((f) => toNum(f[col.key]))
        .filter((v) => v != null)
        .sort((a, b) => a - b)
      if (vals.length < 4) continue
      const at = (p) => vals[Math.floor((vals.length - 1) * p)]
      out[col.key] = { q1: at(0.25), q3: at(0.75) }
    }
    return out
  }, [filtered])

  const visibleCols = useMemo(
    () => COLUMNS.filter((c) => c.always || visibleKeys.has(c.key)),
    [visibleKeys],
  )
  const rankVisible = visibleKeys.has('rank')

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const pageRows = useMemo(
    () => sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [sorted, currentPage, pageSize],
  )
  const rowRank = (index) => (currentPage - 1) * pageSize + index + 1
  const rangeStart = sorted.length === 0 ? 0 : (currentPage - 1) * pageSize + 1
  const rangeEnd = Math.min(currentPage * pageSize, sorted.length)

  const groupCount = useCallback(
    (group) => {
      let n = 0
      for (const field of RANGE_FIELDS) {
        if (field.group === group && isBoundSet(filters.ranges[field.key])) n += 1
      }
      if (group === 'scheme') {
        if (filters.search.trim()) n += 1
        if (filters.planType) n += 1
        n += filters.categories.length
        n += filters.amcs.length
        if (filters.minNavCount) n += 1
        if (filters.minSip) n += 1
      }
      if (group === 'composition') n += filters.capBuckets.length
      return n
    },
    [filters],
  )

  const chips = useMemo(() => {
    const out = []
    if (filters.search.trim()) {
      out.push({ id: 'search', label: `Search: ${filters.search.trim()}`, clear: () => update({ search: '' }) })
    }
    if (filters.planType) {
      out.push({ id: 'plan', label: `Plan: ${filters.planType}`, clear: () => update({ planType: '' }) })
    }
    filters.categories.forEach((c) => {
      out.push({
        id: `cat:${c}`,
        label: `Category: ${categoryLabels.get(c) || c}`,
        clear: () => update({ categories: filters.categories.filter((x) => x !== c) }),
      })
    })
    filters.amcs.forEach((a) => {
      out.push({
        id: `amc:${a}`,
        label: `AMC: ${a}`,
        clear: () => update({ amcs: filters.amcs.filter((x) => x !== a) }),
      })
    })
    if (filters.minNavCount) {
      out.push({ id: 'nav', label: `NAV pts ≥ ${filters.minNavCount}`, clear: () => update({ minNavCount: '' }) })
    }
    if (filters.minSip) {
      out.push({ id: 'sip', label: `Min SIP ≤ ₹${filters.minSip}`, clear: () => update({ minSip: '' }) })
    }
    filters.capBuckets.forEach((c) => {
      out.push({
        id: `cap:${c}`,
        label: `Cap: ${c}`,
        clear: () => update({ capBuckets: filters.capBuckets.filter((x) => x !== c) }),
      })
    })
    for (const field of RANGE_FIELDS) {
      const r = filters.ranges[field.key]
      if (!isBoundSet(r)) continue
      const lo = r.min === '' || r.min == null ? '–' : r.min
      const hi = r.max === '' || r.max == null ? '–' : r.max
      out.push({
        id: `range:${field.key}`,
        label: `${field.label}: ${lo}–${hi}${field.unit}`,
        clear: () => clearRange(field.key),
      })
    }
    if (formulaApplied && filters.formula.expr.trim()) {
      out.push({
        id: 'formula',
        label: `Formula: ${filters.formula.expr} ${filters.formula.op} ${filters.formula.threshold}`,
        clear: clearFormula,
      })
    }
    return out
  }, [filters, formulaApplied, update, clearRange, categoryLabels])

  function resetAll() {
    setFilters(EMPTY_FILTERS)
    setFilterQuery('')
    clearFormula()
    setSortKey(DEFAULT_SORT.key)
    setSortDir(DEFAULT_SORT.dir)
    setActiveScreenId(null)
    setActivePresetId(null)
    setDirty(false)
    // Drop the saved work state too. Otherwise the reset is undone by the next visit: the page
    // would restore the filters the user just cleared, which is the most confusing possible
    // outcome of pressing "reset".
    clearScreenerState()
  }

  function applyPreset(preset) {
    if (activePresetId === preset.id) {
      resetAll()
      return
    }
    applySnapshot(preset.build({ categories: categoryOptions.map((o) => o.value) }))
    setActivePresetId(preset.id)
  }

  function toggleSection(id) {
    setOpenSections((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function addFilter() {
    setOpenSections((prev) => (prev.size ? prev : new Set(['scheme'])))
    filterSearchRef.current?.focus()
  }

  function toggleSort(key) {
    const col = COLUMNS.find((c) => c.key === key)
    if (!col || !col.sortable) return
    if (key === sortKey) {
      // tri-state: desc → asc → back to the default sort (removes this sort)
      if (sortDir === 'desc') setSortDir('asc')
      else {
        setSortKey(DEFAULT_SORT.key)
        setSortDir(DEFAULT_SORT.dir)
      }
    } else {
      setSortKey(key)
      setSortDir(col.dir === 'lower' ? 'asc' : 'desc')
    }
    setDirty(true)
  }

  function shadeFor(col, value) {
    if (!col.dir || value == null) return undefined
    const stats = quartiles[col.key]
    if (!stats) return undefined
    const v = Number(value)
    // UX-025: each band carries a glyph (`mark`) as well as a colour, because the colour was the
    // only carrier of the meaning and the explanation lived in a hover-only title.
    if (col.dir === 'higher') {
      // Returns-like metrics: colour follows the SIGN. A positive value is never
      // red and a negative value is never green, so the tint cannot be mistaken
      // for a loss/profit the number does not show.
      if (v >= stats.q3 && v > 0) return { color: theme.positive.light, title: 'Top quartile', mark: directionMark('top') }
      if (v <= stats.q1 && v < 0) return { color: theme.negative.light, title: 'Bottom quartile', mark: directionMark('bottom') }
      return undefined
    }
    // Lower-is-better (volatility, TER, top-10): the top quartile is the low end
    // and the bottom quartile is the high end; both are magnitudes, not returns.
    if (v <= stats.q1) return { color: theme.positive.light, title: 'Top quartile', mark: directionMark('top') }
    if (v >= stats.q3) return { color: theme.negative.light, title: 'Bottom quartile', mark: directionMark('bottom') }
    return undefined
  }

  function toggleWatch(fund, event) {
    if (event) event.stopPropagation()
    const code = fund?.scheme_code
    if (code == null) return
    const isIn = watchCodes.has(String(code))
    if (isIn) removeFromWatchlist(code)
    else addToWatchlist(fund)
    setWatchCodes(new Set(listWatchlist().map((f) => String(f.scheme_code))))
    notify(isIn ? 'Removed from watchlist' : 'Added to watchlist', isIn ? 'warn' : 'success')
  }

  function toggleSelect(fund) {
    const key = String(fund.scheme_code)
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(key)) {
        next.delete(key)
        setCompareNote('')
      } else if (next.size >= 5) {
        setCompareNote('Comparison supports up to 5 funds.')
        return prev
      } else {
        next.set(key, fund)
        setCompareNote('')
      }
      return next
    })
  }

  function toggleSelectPage() {
    const codes = pageRows.map((f) => String(f.scheme_code))
    setSelected((prev) => {
      const next = new Map(prev)
      const allSelected = codes.length > 0 && codes.every((c) => next.has(c))
      if (allSelected) codes.forEach((c) => next.delete(c))
      else {
        for (const f of pageRows) {
          if (next.size >= 5) break
          next.set(String(f.scheme_code), f)
        }
      }
      return next
    })
  }

  function runCompare() {
    const codes = [...selected.keys()]
    if (codes.length < 2) return
    navigate(`/compare?codes=${codes.join(',')}`)
  }

  function exportCsv() {
    const header = visibleCols.map((c) => csvEscape(c.unit ? `${c.label} (${c.unit})` : c.label)).join(',')
    const provenance = `# generated_at=${loadedAt || new Date().toISOString()}; source=${SOURCE}; rows=${sorted.length}; raw values (CAGR/volatility as decimals, TER/AUM in native units)`
    const rows = sorted.map((f, i) => visibleCols.map((c) => csvEscape(cellRaw(c, f, i + 1))).join(','))
    const content = [provenance, header, ...rows].join('\n')
    const stamp = (loadedAt || new Date().toISOString()).slice(0, 10)
    downloadCsv(`leverage-screener-${stamp}.csv`, content)
    notify(`Exported ${sorted.length} rows (raw values)`, 'success')
  }

  function handleSaveScreen() {
    const name = screenName.trim() || `Screen · ${new Date().toLocaleDateString('en-IN')}`
    const created = saveScreen({
      name,
      note: screenNote,
      filters,
      sort: { key: sortKey, dir: sortDir },
    })
    if (created) {
      setSavedScreens(listScreens())
      setScreenName('')
      setScreenNote('')
      setActiveScreenId(created.id)
      setDirty(false)
      notify('Screen saved', 'success')
    } else {
      notify('Could not save the screen', 'warn')
    }
  }

  function applySnapshot(snapshot, screenId = null) {
    const next = normalizeFilters(snapshot?.filters)
    setFilters(next)
    setActivePresetId(null)
    const s = snapshot?.sort || {}
    if (s.key) setSortKey(s.key)
    if (s.dir) setSortDir(s.dir)
    setFormulaAst(null)
    setFormulaKeys([])
    setFormulaOk(false)
    setFormulaError('')
    setFormulaApplied(false)
    if (next.formula?.expr && next.formula.expr.trim()) {
      const parsed = verifyFormula(next.formula.expr)
      if (parsed.ok) {
        setFormulaAst(parsed.ast)
        setFormulaKeys(parsed.keys)
        setFormulaOk(true)
        setFormulaApplied(true)
      }
    }
    setActiveScreenId(screenId)
    setDirty(false)
  }

  function handleRemoveScreen(id) {
    removeScreen(id)
    setSavedScreens(listScreens())
    if (activeScreenId === id) setActiveScreenId(null)
    notify('Screen removed', 'warn')
  }

  function copyShareLink(id) {
    const url = screenShareUrl(id)
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(
        () => notify('Share link copied', 'success'),
        () => notify('Could not copy link', 'warn'),
      )
    } else {
      notify('Clipboard unavailable', 'warn')
    }
  }

  const allOnPageSelected =
    pageRows.length > 0 && pageRows.every((f) => selected.has(String(f.scheme_code)))

  const generatedLabel = loadedAt ? new Date(loadedAt).toLocaleString('en-IN') : '—'
  const completeness = dataQuality?.completeness

  /* which range fields to show given the quick-find query */
  const fieldsFor = (group) => RANGE_FIELDS.filter(
    (f) => f.group === group && (!filterQuery.trim()
      || `${f.label} ${f.key}`.toLowerCase().includes(filterQuery.trim().toLowerCase())),
  )

  const sectionCount = (id) => (id === 'formula' ? (formulaApplied ? 1 : 0) : groupCount(id))

  /* body of one left-rail section card */
  const renderSection = (id) => {
    if (id === 'scheme') {
      return (
        <div className="grid grid-cols-1 gap-3">
          <div>
            <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">Plan</label>
            <div className="flex gap-2">
              {PLAN_OPTIONS.map((opt) => (
                <Button
                  key={opt.value || 'all'}
                  variant={filters.planType === opt.value ? 'primary' : 'ghost'}
                  size="sm"
                  className="flex-1"
                  onClick={() => update({ planType: opt.value })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">Category</label>
            <CheckList
              options={categoryOptions}
              selected={filters.categories}
              searchable
              emptyLabel="No categories in universe"
              onToggle={(c) =>
                update({
                  categories: filters.categories.includes(c)
                    ? filters.categories.filter((x) => x !== c)
                    : [...filters.categories, c],
                })
              }
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">AMC</label>
            <CheckList
              options={amcOptions}
              selected={filters.amcs}
              searchable
              emptyLabel="No AMCs in universe"
              onToggle={(a) =>
                update({
                  amcs: filters.amcs.includes(a)
                    ? filters.amcs.filter((x) => x !== a)
                    : [...filters.amcs, a],
                })
              }
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">Min age (NAV points)</label>
            <DebouncedNumberInput
              className="input-glass"
              placeholder="e.g. 500"
              value={filters.minNavCount}
              onCommit={(v) => update({ minNavCount: v })}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">Minimum SIP (₹, max allowed)</label>
            <DebouncedNumberInput
              className="input-glass"
              placeholder="e.g. 1000"
              value={filters.minSip}
              disabled={!sipAvailable}
              onCommit={(v) => update({ minSip: v })}
            />
            {!sipAvailable && (
              <p className="mt-1 text-[0.6rem] text-[#8A9CB5]">
                {UNAVAILABLE} — minimum SIP is not provided by the current feed.
              </p>
            )}
          </div>
        </div>
      )
    }
    if (id === 'returns' || id === 'risk' || id === 'ratios') {
      const fields = fieldsFor(id)
      if (!fields.length) return <p className="text-[0.7rem] text-[#8A9CB5]">No matching filters.</p>
      return (
        <div className="grid grid-cols-1 gap-3">
          {fields.map((field) => (
            <RangeInput
              key={field.key}
              field={field}
              value={filters.ranges[field.key]}
              onChange={(bound, value) => setRange(field.key, bound, value)}
            />
          ))}
        </div>
      )
    }
    if (id === 'composition') {
      return (
        <div className="grid grid-cols-1 gap-3">
          <RangeInput
            field={RANGE_FIELDS.find((f) => f.key === 'top10_concentration')}
            value={filters.ranges.top10_concentration}
            onChange={(bound, value) => setRange('top10_concentration', bound, value)}
          />
          <div>
            <label className="mb-1.5 block text-[0.8rem] font-medium text-[#CBD2DC]">Market-cap bucket</label>
            {capKey ? (
              <CheckList
                options={capOptions}
                selected={filters.capBuckets}
                onToggle={(c) =>
                  update({
                    capBuckets: filters.capBuckets.includes(c)
                      ? filters.capBuckets.filter((x) => x !== c)
                      : [...filters.capBuckets, c],
                  })
                }
              />
            ) : (
              <p className="text-[0.7rem] text-[#8A9CB5]">
                {UNAVAILABLE} — no cap-bucket field is present in the feed.
              </p>
            )}
          </div>
        </div>
      )
    }
    if (id === 'formula') {
      return (
        <div className="space-y-3">
          <p className="text-[0.7rem] text-[#8A9CB5]">
            Compose a metric expression with + − × ÷ (1–3 metrics), verify it against the
            whitelist, then apply it as an extra predicate. No arbitrary code is executed.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {FORMULA_METRICS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => insertMetric(m)}
                className="rounded border border-[rgba(255,255,255,0.08)] px-2 py-0.5 font-mono text-[0.65rem] text-[#7BA8D0] transition-colors hover:bg-[rgba(74,127,179,0.12)]"
              >
                {m}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-2">
            <input
              type="text"
              className="input-glass font-mono"
              placeholder="e.g. sharpe_3y * cagr_3y"
              value={filters.formula.expr}
              onChange={(e) => setFormula({ expr: e.target.value })}
            />
            <div className="flex gap-2">
              <select
                className="input-glass cursor-pointer"
                aria-label="Formula comparator"
                value={filters.formula.op}
                onChange={(e) => setFormula({ op: e.target.value })}
              >
                {Object.keys(COMPARATORS).map((op) => (
                  <option key={op} value={op}>{op}</option>
                ))}
              </select>
              <DebouncedNumberInput
                className="input-glass"
                placeholder="threshold"
                aria-label="Formula threshold"
                value={filters.formula.threshold}
                onCommit={(v) => setFormula({ threshold: v })}
              />
              <Button variant="ghost" size="sm" onClick={handleVerifyFormula}>Verify</Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              size="sm"
              onClick={handleApplyFormula}
              disabled={!filters.formula.expr.trim()}
            >
              Apply formula
            </Button>
            {formulaApplied && (
              <Button variant="subtle" size="sm" onClick={clearFormula}>Clear</Button>
            )}
            {formulaOk && (
              <span className="text-[0.7rem] text-[#5CD68A]">Verified · {formulaKeys.join(', ')}</span>
            )}
            {formulaError && <span className="text-[0.7rem] text-[#E89191]">{formulaError}</span>}
            {formulaApplied && <Badge variant="blue">Active</Badge>}
          </div>
        </div>
      )
    }
    return null
  }

  if (loading && funds.length === 0) {
    return <PageSkeleton label="Loading fund universe…" lines={6} />
  }

  return (
    <Layout>
      <Toast toast={toast} />
      <div
        ref={shellRef}
        style={shellH ? { height: shellH } : undefined}
        className="lg:flex lg:h-full lg:flex-col lg:overflow-hidden"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">

          {/* ── Filter rail ─────────────────────────────────────── */}
          <aside
            className={`screener-rail ${showFilters ? 'flex' : 'hidden'} w-full flex-col overflow-hidden rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#111111] lg:flex lg:h-full lg:w-[280px] lg:shrink-0`}
          >
            <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
              <span className="truncate text-[0.85rem] font-semibold text-[#E5E7EB]">
                {chips.length ? `${chips.length} filter${chips.length > 1 ? 's' : ''} applied` : 'No filters applied'}
              </span>
              <button
                type="button"
                onClick={resetAll}
                disabled={chips.length === 0}
                className="shrink-0 rounded-lg border border-[rgba(255,255,255,0.12)] px-2.5 py-1 text-[0.75rem] font-medium text-[#CBD2DC] transition-colors hover:bg-[rgba(255,255,255,0.05)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                Reset all
              </button>
            </div>

            <div className="px-4 pb-3">
              <div className="label-md mb-2">Pre-built</div>
              <div className="grid grid-cols-2 gap-1">
                {PRESETS.map((preset) => {
                  const [big, ...rest] = preset.name.split(' ')
                  const small = rest.join(' ')
                  const active = activePresetId === preset.id
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      title={preset.note}
                      aria-pressed={active}
                      onClick={() => applyPreset(preset)}
                      className={`flex min-w-0 flex-col items-start rounded-md border px-2 py-1 text-left transition-colors ${
                        active
                          ? 'border-[rgba(255,255,255,0.22)] bg-[rgba(255,255,255,0.09)]'
                          : 'border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.02)] hover:border-[rgba(74,127,179,0.35)] hover:bg-[rgba(74,127,179,0.08)]'
                      }`}
                    >
                      <span className={`w-full truncate text-[0.7rem] font-semibold leading-tight ${active ? 'text-[#F1F5F9]' : 'text-[#E5E7EB]'}`}>{big}</span>
                      {small && <span className="w-full truncate text-[0.6rem] leading-tight text-[#8A9CB5]">{small}</span>}
                    </button>
                  )
                })}
              </div>
            </div>

            {savedScreens.length > 0 && (
              <div className="px-4 pb-3">
                <div className="label-md mb-2">Saved</div>
                <div className="flex flex-col gap-1">
                  {savedScreens.map((screen) => {
                    const isActive = screen.id === activeScreenId
                    return (
                      <div
                        key={screen.id}
                        className={`flex items-center gap-1 rounded-lg border px-2 py-1 ${isActive ? 'border-[rgba(74,127,179,0.4)] bg-[rgba(74,127,179,0.1)]' : 'border-[rgba(255,255,255,0.07)] bg-[rgba(255,255,255,0.02)]'}`}
                      >
                        <button
                          type="button"
                          onClick={() => applySnapshot(screen, screen.id)}
                          title={screen.note || undefined}
                          className={`flex-1 truncate text-left text-[0.8rem] font-medium ${isActive ? 'text-[#7BA8D0]' : 'text-[#CBD2DC]'}`}
                        >
                          {screen.name}{isActive && dirty ? ' •' : ''}
                        </button>
                        <button type="button" onClick={() => copyShareLink(screen.id)} aria-label={`Copy share link for ${screen.name}`} className="flex h-6 w-6 items-center justify-center rounded text-[#8A9CB5] hover:text-[#7BA8D0]"><ArrowUpRight size={13} /></button>
                        <button type="button" onClick={() => handleRemoveScreen(screen.id)} aria-label={`Remove ${screen.name}`} className="flex h-6 w-6 items-center justify-center rounded text-[#8A9CB5] hover:text-[#E89191]"><X size={12} /></button>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="px-4 pb-2">
              <SearchField inputRef={filterSearchRef} value={filterQuery} onChange={setFilterQuery} placeholder="Find a filter…" ariaLabel="Find a filter" />
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-4">
              {SECTION_LIST.map((s) => (
                <FilterGroup
                  key={s.id}
                  id={s.id}
                  title={s.title}
                  count={sectionCount(s.id)}
                  open={openSections.has(s.id)}
                  onToggle={() => toggleSection(s.id)}
                >
                  {renderSection(s.id)}
                </FilterGroup>
              ))}
            </div>

            <div className="border-t border-[rgba(255,255,255,0.07)] p-3">
              <button
                type="button"
                onClick={addFilter}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[rgba(74,127,179,0.16)] py-2.5 text-[0.85rem] font-semibold text-[#A9C6E2] transition-colors hover:bg-[rgba(74,127,179,0.26)]"
              >
                <Plus size={15} weight="bold" aria-hidden="true" /> Add filter
              </button>
            </div>
          </aside>

          {/* ── Results ─────────────────────────────────────────── */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#111111] lg:min-h-0">

            {/* header band */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[rgba(255,255,255,0.07)] px-5 pb-3 pt-4">
              <div className="min-w-0">
                <h1 className="m-0 text-[1.35rem] font-semibold tracking-[-0.015em] text-[#E5E7EB]">Fund Screener</h1>
                <p className="mt-0.5 truncate text-[0.8rem] text-[#94A3B8]">
                  {loading ? 'Loading the fund universe…' : (
                    <>
                      <span className="font-medium text-[#7BA8D0]">{sorted.length.toLocaleString()}</span>
                      {onePerFund ? ` funds · ${baseFiltered.length.toLocaleString()} variants` : ' matches'}
                      {` of ${universeTotal.toLocaleString()} schemes`}
                      {typeof completeness === 'number' ? ` · data ${(completeness * 100).toFixed(0)}%` : ''}
                    </>
                  )}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {noteOpen ? (
                  <input
                    type="text"
                    autoFocus
                    className="input-glass w-[240px]"
                    placeholder="Add a note for this screen…"
                    aria-label="Screen note"
                    value={screenNote}
                    onChange={(e) => setScreenNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === 'Escape') setNoteOpen(false)
                    }}
                    onBlur={() => setNoteOpen(false)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setNoteOpen(true)}
                    aria-label={screenNote ? 'Edit the screen note' : 'Add a note for this screen'}
                    title={screenNote ? 'Edit note' : 'Add a note'}
                    className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-[rgba(255,255,255,0.1)] text-[#94A3B8] transition-colors hover:bg-[rgba(255,255,255,0.05)] hover:text-[#CBD2DC]"
                  >
                    <PencilSimple size={15} />
                    {screenNote && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[#7BA8D0]" />}
                  </button>
                )}
                <Button variant="primary" size="sm" onClick={handleSaveScreen}>Save</Button>
                <Button variant="ghost" size="sm" onClick={loadUniverse} disabled={refreshing} aria-label="Refresh universe" title="Refresh universe">
                  <ArrowsClockwise size={15} />
                </Button>
              </div>
            </div>

            {/* toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-[0.85rem] text-[#94A3B8]">
                  Showing <span className="font-medium text-[#E5E7EB]">{rangeStart.toLocaleString()}</span>–<span className="font-medium text-[#E5E7EB]">{rangeEnd.toLocaleString()}</span> of <span className="font-medium text-[#E5E7EB]">{sorted.length.toLocaleString()}</span> results
                </span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[0.8rem] text-[#CBD2DC]">
                  <input type="checkbox" className="h-3.5 w-3.5 accent-[#4A7FB3]" checked={onePerFund} onChange={(e) => setOnePerFund(e.target.checked)} />
                  One row per fund
                </label>
              </div>
              <div className="flex items-center gap-2">
                <span className="hidden text-[0.75rem] text-[#8A9CB5] xl:inline">updated {generatedLabel}</span>
              {/* UX-023: a ranked list must state the period it is current to. */}
              <PerformanceReference showBenchmark={false} className="hidden xl:flex" />
                {selected.size >= 2 && (
                  <Button variant="primary" size="sm" onClick={runCompare}>Compare ({selected.size})</Button>
                )}
                <SearchField className="hidden w-[220px] sm:block" value={searchInput} onChange={setSearchInput} placeholder="Search funds by name…" ariaLabel="Search funds by name" />
                <Button variant="ghost" size="sm" className="lg:hidden" onClick={() => setShowFilters((v) => !v)}>
                  {showFilters ? 'Hide filters' : `Filters${chips.length ? ` (${chips.length})` : ''}`}
                </Button>
                <ColumnsMenu
                  columns={COLUMNS}
                  visibleKeys={visibleKeys}
                  open={colsOpen}
                  setOpen={setColsOpen}
                  onToggle={(key) =>
                    setVisibleKeys((prev) => {
                      const next = new Set(prev)
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }
                />
                <Button variant="ghost" size="sm" onClick={exportCsv} disabled={sorted.length === 0}>Export</Button>
              </div>
            </div>

            <div className="px-5 pb-2 sm:hidden">
              <SearchField value={searchInput} onChange={setSearchInput} placeholder="Search funds by name…" ariaLabel="Search funds by name" />
            </div>

            {compareNote && (
              <div className="mx-5 mb-2 rounded-lg border border-[rgba(201,180,115,0.2)] bg-[rgba(201,180,115,0.08)] px-3 py-1.5 text-[0.75rem] text-[#C9B473]">
                {compareNote}
              </div>
            )}

            {truncated && (
              <div className="mx-5 mb-2 rounded-lg border border-[rgba(201,180,115,0.3)] bg-[rgba(201,180,115,0.08)] px-3 py-1.5 text-[0.75rem] text-[#C9B473]">
                Showing the first {funds.length.toLocaleString()} of {universeTotal.toLocaleString()} schemes — narrow with filters to see the rest.
              </div>
            )}

            {/* table */}
            <div className="relative min-h-0 flex-1 lg:flex lg:flex-col">
              {refreshing && funds.length > 0 && <LoadingOverlay show label="Refreshing universe" />}

              <div className="hidden min-h-0 flex-1 overflow-auto md:block">
                <table className="matrix-table" style={{ tableLayout: 'fixed' }} aria-label="Screened fund universe">
                  <caption className="sr-only">
                    Screened mutual fund universe. Sortable columns; a faint colour marks the best and worst
                    quarter of the current result set.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" aria-label="Expand row" style={{ width: LEAD_W.expand, position: 'sticky', top: 0, left: 0, zIndex: 'var(--z-sticky-section)', background: '#111111' }} />
                      <th scope="col" style={{ width: LEAD_W.select, position: 'sticky', top: 0, left: LEAD_W.expand, zIndex: 'var(--z-sticky-section)', background: '#111111' }}>
                        <input type="checkbox" aria-label="Select all funds on this page" className="accent-[#4A7FB3]" checked={allOnPageSelected} onChange={toggleSelectPage} />
                      </th>
                      {visibleCols.map((col) => {
                        const isName = col.key === 'scheme_name'
                        const left = col.key === 'rank'
                          ? LEAD_W.expand + LEAD_W.select
                          : isName
                            ? LEAD_W.expand + LEAD_W.select + (rankVisible ? LEAD_W.rank : 0)
                            : undefined
                        const stickyLeft = col.key === 'rank' || isName
                        const active = sortKey === col.key
                        return (
                          <th
                            key={col.key}
                            scope="col"
                            aria-sort={col.sortable ? (active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}
                            tabIndex={col.sortable ? 0 : undefined}
                            onClick={() => col.sortable && toggleSort(col.key)}
                            onKeyDown={(e) => {
                              if (col.sortable && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault()
                                toggleSort(col.key)
                              }
                            }}
                            style={{
                              textAlign: col.align,
                              cursor: col.sortable ? 'pointer' : 'default',
                              whiteSpace: 'nowrap',
                              width: col.w,
                              position: 'sticky',
                              top: 0,
                              left,
                              zIndex: stickyLeft ? 30 : 10,
                              background: '#111111',
                              outline: 'none',
                            }}
                          >
                            {col.label}
                            {col.unitNote && (
                              <span className="ml-1 align-baseline text-[0.7rem] font-normal normal-case text-[#8A9CB5]">{col.unitNote}</span>
                            )}
                            {active && (
                              <span className="ml-1 text-[#7BA8D0]" aria-hidden="true">{sortDir === 'asc' ? <CaretUp size={11} /> : <CaretDown size={11} />}</span>
                            )}
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {error && (
                      <tr>
                        <td colSpan={visibleCols.length + 2}>
                          <EmptyState title="Could not load the fund universe" reason={error} />
                          <div className="flex justify-center pb-6">
                            <Button variant="primary" size="sm" onClick={loadUniverse}>Retry</Button>
                          </div>
                        </td>
                      </tr>
                    )}

                    {!error && sorted.length === 0 && (
                      <tr>
                        <td colSpan={visibleCols.length + 2}>
                          <EmptyState
                            title="No funds match the current filters"
                            reason="Relax a range, clear a chip, or reset all filters to widen the universe."
                          />
                          <div className="flex justify-center pb-6">
                            <Button variant="primary" size="sm" onClick={resetAll}>Reset all filters</Button>
                          </div>
                        </td>
                      </tr>
                    )}

                    {pageRows.map((f, i) => {
                      const code = String(f.scheme_code)
                      const isOpen = expanded === code
                      const isSelected = selected.has(code)
                      return (
                        <ResultRows
                          key={f.scheme_code}
                          fund={f}
                          rank={rowRank(i)}
                          isTop={rowRank(i) === 1}
                          isOpen={isOpen}
                          isSelected={isSelected}
                          visibleCols={visibleCols}
                          rankVisible={rankVisible}
                          shadeFor={shadeFor}
                          onToggleExpand={() => setExpanded(isOpen ? null : code)}
                          onToggleSelect={() => toggleSelect(f)}
                          onToggleWatch={(e) => toggleWatch(f, e)}
                          inWatchlist={watchCodes.has(code)}
                        />
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* mobile cards */}
              <div className="space-y-3 p-3 md:hidden">
                {error && <EmptyState title="Could not load the fund universe" reason={error} />}
                {!error && sorted.length === 0 && (
                  <>
                    <EmptyState title="No funds match" reason="Relax or reset the filters." />
                    <div className="flex justify-center"><Button variant="primary" size="sm" onClick={resetAll}>Reset all filters</Button></div>
                  </>
                )}
                {pageRows.map((f, i) => (
                  <FundCardMobile
                    key={f.scheme_code}
                    fund={f}
                    rank={rowRank(i)}
                    isSelected={selected.has(String(f.scheme_code))}
                    inWatchlist={watchCodes.has(String(f.scheme_code))}
                    onToggleSelect={() => toggleSelect(f)}
                    onToggleWatch={(e) => toggleWatch(f, e)}
                  />
                ))}
              </div>
            </div>

            {/* pagination */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(255,255,255,0.07)] px-5 py-2.5 text-[0.75rem] text-[#8A9CB5]">
              <span className="truncate">
                “{UNAVAILABLE}” (—) marks metrics not computed for a scheme · faint colour marks best/worst quarter{dataQuality?.as_of_date ? ` · as of ${dataQuality.as_of_date}` : ''}.
              </span>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1">
                  Rows
                  <select
                    className="input-glass !w-auto !py-0.5 !text-[0.75rem]"
                    aria-label="Rows per page"
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                  >
                    {[50, 100, 250, 500].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <Button variant="subtle" size="sm" disabled={currentPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Prev</Button>
                <span className="val-sm">{rangeStart.toLocaleString()}–{rangeEnd.toLocaleString()} of {sorted.length.toLocaleString()}</span>
                <Button variant="subtle" size="sm" disabled={currentPage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Selected-funds tray ── */}
      {selected.size > 0 && (
        <div className="animate-fade-in fixed inset-x-4 bottom-4 z-40 mx-auto max-w-[1080px] rounded-xl border border-[rgba(74,127,179,0.25)] bg-[#111111]/95 px-4 py-3 shadow-[0_10px_30px_rgba(0,0,0,0.5)] backdrop-blur">
          <div className="flex flex-wrap items-center gap-2">
            <span className="label-md mr-1">Selected ({selected.size}/5)</span>
            {[...selected.values()].map((f) => (
              <span
                key={f.scheme_code}
                className="inline-flex items-center gap-1 rounded-lg border border-[rgba(74,127,179,0.2)] bg-[rgba(74,127,179,0.08)] py-1 pl-2.5 pr-1 text-[0.75rem] text-[#7BA8D0]"
              >
                <span className="max-w-[220px] truncate" title={f.scheme_name}>{f.scheme_name}</span>
                <button
                  type="button"
                  onClick={() => toggleSelect(f)}
                  aria-label={`Remove ${f.scheme_name} from selection`}
                  className="flex h-6 w-6 items-center justify-center rounded hover:bg-[rgba(232,145,145,0.12)] hover:text-[#E89191]"
                >
                  <X size={13} />
                </button>
              </span>
            ))}
            <div className="ml-auto flex gap-2">
              <Button variant="subtle" size="sm" onClick={() => setSelected(new Map())}>Clear</Button>
              <Button variant="primary" size="sm" disabled={selected.size < 2} onClick={runCompare}>
                Compare {selected.size}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  )
}

/* ── result row + expandable scorecard ──────────────────────── */

const stickyCell = (left) => ({
  position: 'sticky',
  left,
  zIndex: 'var(--z-table-sticky)',
  background: '#111111',
})

function ResultRows({
  fund,
  rank,
  isTop,
  isOpen,
  isSelected,
  visibleCols,
  rankVisible,
  shadeFor,
  onToggleExpand,
  onToggleSelect,
  onToggleWatch,
  inWatchlist,
}) {
  const navigate = useNavigate()
  const nameLeft = LEAD_W.expand + LEAD_W.select + (rankVisible ? LEAD_W.rank : 0)

  return (
    <>
      <tr
        className={`cursor-pointer ${isTop ? 'bg-[rgba(74,127,179,0.06)]' : ''}`}
        onClick={onToggleExpand}
      >
        <td style={{ ...stickyCell(0), width: LEAD_W.expand }} onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label={isOpen ? `Collapse ${fund.scheme_name}` : `Expand ${fund.scheme_name}`}
            aria-expanded={isOpen}
            className="flex h-6 w-6 items-center justify-center rounded border border-[rgba(255,255,255,0.08)] text-[#8A9CB5] hover:text-[#7BA8D0]"
          >
            <span aria-hidden="true">{isOpen ? <CaretDown size={13} /> : <CaretRight size={13} />}</span>
          </button>
        </td>
        <td style={{ ...stickyCell(LEAD_W.expand) }} onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            aria-label={`Select ${fund.scheme_name}`}
            className="accent-[#4A7FB3]"
            checked={isSelected}
            onChange={onToggleSelect}
          />
        </td>
        {visibleCols.map((col) => {
          if (col.key === 'rank') {
            return (
              <td key={col.key} className="num" style={{ ...stickyCell(LEAD_W.expand + LEAD_W.select), textAlign: 'right', color: '#8A9CB5' }}>
                {rank}
              </td>
            )
          }
          if (col.key === 'scheme_name') {
            return (
              <td key={col.key} style={stickyCell(nameLeft)}>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/funds/${fund.scheme_code}`}
                      onClick={(e) => e.stopPropagation()}
                      className="block truncate font-medium text-[#E5E7EB] no-underline hover:text-[#7BA8D0]"
                    >
                      {fund.scheme_name}
                    </Link>
                    <div className="mt-0.5 truncate text-[0.7rem] text-[#8A9CB5]">
                      {fund.amc_short_name ? (
                        <Link
                          to={`/amc/${encodeURIComponent(fund.amc_short_name)}`}
                          onClick={(e) => e.stopPropagation()}
                          className="transition-colors hover:text-[#7BA8D0]"
                        >
                          {fund.amc_short_name}
                        </Link>
                      ) : (
                        '—'
                      )}
                      {fund._plan ? ` · ${fund._plan}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onToggleWatch}
                    aria-label={inWatchlist ? `Remove ${fund.scheme_name} from watchlist` : `Add ${fund.scheme_name} to watchlist`}
                    aria-pressed={inWatchlist}
                    title={inWatchlist ? 'In watchlist' : 'Add to watchlist'}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[rgba(255,255,255,0.08)] text-[#8A9CB5] transition-colors hover:border-[rgba(74,127,179,0.4)] hover:text-[#7BA8D0]"
                    style={
                      inWatchlist
                        ? { color: '#7BA8D0', borderColor: 'rgba(74,127,179,0.4)', background: 'rgba(74,127,179,0.12)' }
                        : undefined
                    }
                  >
                    <BookmarkSimple size={14} weight={inWatchlist ? 'fill' : 'regular'} aria-hidden="true" />
                  </button>
                </div>
              </td>
            )
          }
          if (col.key === 'plan_type') {
            return (
              <td key={col.key} className="overflow-hidden text-[#94A3B8]">
                {fund._plan ?? <NullCell />}
              </td>
            )
          }
          if (col.key === 'sebi_category') {
            const label = fund.category_label || fund.sebi_category
            return (
              <td key={col.key} className="truncate text-[#94A3B8]">
                {label || <NullCell />}
              </td>
            )
          }
          if (col.key === 'tier') {
            const label = tierLabel(fund)
            const passive = isPassiveUntiered(fund)
            return (
              <td
                key={col.key}
                className="overflow-hidden"
                title={passive ? PASSIVE_UNTIERED_TITLE : (label || undefined)}
              >
                {passive ? (
                  <span className="text-[#8A9CB5]" aria-label={PASSIVE_UNTIERED_TITLE}>-</span>
                ) : label ? (
                  <Badge variant={tierVariant(label)}>{tierShort(label)}</Badge>
                ) : (
                  <NullCell />
                )}
              </td>
            )
          }
          const raw = fund[col.key]
          const value = raw == null ? null : col.fmt ? col.fmt(raw) : String(raw)
          const style = shadeFor(col, raw)
          return (
            <td
              key={col.key}
              className="num"
              title={style?.title}
              aria-label={style?.title ? `${col.label ?? col.key}: ${value}, ${style.title}` : undefined}
              style={{ textAlign: 'right', ...(style ? { color: style.color } : null) }}
            >
              {value == null ? <NullCell /> : (
                <>
                  {value}
                  {style?.mark ? <span aria-hidden="true" className="ml-0.5 text-[0.6rem]">{style.mark}</span> : null}
                </>
              )}
            </td>
          )
        })}
      </tr>

      {isOpen && (
        <tr>
          <td colSpan={visibleCols.length + 2} className="bg-[rgba(255,255,255,0.015)] !py-4">
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <div className="text-center">
                  <div className="font-mono text-2xl font-bold" style={{ color: theme.accent.light }}>
                    {fund.tier_score != null ? Number(fund.tier_score).toFixed(1) : '—'}
                  </div>
                  <div className="label-xs">Tier score / 100</div>
                </div>
                <div className="min-w-[100px]">
                  <div className="label-xs">Tier</div>
                  <div className="val-sm mt-0.5">
                    {isPassiveUntiered(fund)
                      ? <span className="text-[#8A9CB5]" title={PASSIVE_UNTIERED_TITLE}>-</span>
                      : (fund.tier_display || fund.tier)
                        ? <Badge variant={tierVariant(fund.tier_display || fund.tier)}>{fund.tier_display || fund.tier}</Badge>
                        : UNAVAILABLE}
                  </div>
                </div>
                <div className="min-w-[140px]">
                  <div className="label-xs">Category</div>
                  <div className="val-sm mt-0.5">{fund.category_label || fund.sebi_category || UNAVAILABLE}</div>
                </div>
                <div className="min-w-[140px]">
                  <div className="label-xs">Plan · TER</div>
                  <div className="val-sm mt-0.5">
                    {fund._plan || UNAVAILABLE} ·{' '}
                    {fund.ter_percent != null ? `${Number(fund.ter_percent).toFixed(2)}%` : UNAVAILABLE}
                  </div>
                </div>
                <div className="min-w-[120px]">
                  <div className="label-xs">AUM (₹ Cr)</div>
                  <div className="val-sm mt-0.5">
                    {fund.aum_crores != null ? formatCroresNumber(fund.aum_crores) : UNAVAILABLE}
                  </div>
                </div>
                <div className="ml-auto flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => navigate(`/funds/${fund.scheme_code}`)}>
                    Full detail
                  </Button>
                  <Button
                    variant={isSelected ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={onToggleSelect}
                  >
                    {isSelected ? 'Selected' : 'Add to compare'}
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                <MetricStat label="1Y CAGR" value={pct(fund.cagr_1y, 1)} />
                <MetricStat label="3Y CAGR" value={pct(fund.cagr_3y, 1)} />
                <MetricStat label="5Y CAGR" value={pct(fund.cagr_5y, 1)} />
                <MetricStat label="3Y Sharpe" value={num(fund.sharpe_3y, 2)} />
                <MetricStat label="3Y Sortino" value={num(fund.sortino_3y, 2)} />
                <MetricStat label="3Y Volatility" value={pct(fund.volatility_3y, 1)} />
                <MetricStat label="Max Drawdown" value={pct(fund.max_drawdown, 1)} />
                <MetricStat label="Ulcer Index" value={num(fund.ulcer_index, 2)} />
                <MetricStat label="3Y Alpha" value={pct(fund.alpha_3y, 2)} />
                <MetricStat label="Info Ratio" value={num(fund.information_ratio, 2)} />
                <MetricStat label="Consistency" value={num(fund.rolling_consistency, 2)} />
                <MetricStat label="Top-10 Conc." value={rawPct(fund.top10_concentration, 1)} />
                <MetricStat label="TER" value={fund.ter_percent != null ? `${Number(fund.ter_percent).toFixed(2)}%` : null} />
                <MetricStat label="AUM (₹ Cr)" value={fund.aum_crores != null ? formatCroresNumber(fund.aum_crores) : null} />
                <MetricStat label="NAV Points" value={int(fund.nav_count)} />
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

/* ── mobile fund card ───────────────────────────────────────── */

function FundCardMobile({ fund, rank, isSelected, inWatchlist, onToggleSelect, onToggleWatch }) {
  return (
    <div className="rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.02)] p-3">
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          aria-label={`Select ${fund.scheme_name}`}
          className="mt-1 accent-[#4A7FB3]"
          checked={isSelected}
          onChange={onToggleSelect}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <Link to={`/funds/${fund.scheme_code}`} className="text-[0.85rem] font-medium text-[#E5E7EB] no-underline">
              {fund.scheme_name}
            </Link>
            <span className="shrink-0 font-mono text-[0.7rem] text-[#8A9CB5]">#{rank}</span>
          </div>
          <div className="mt-0.5 text-[0.7rem] text-[#8A9CB5]">
            {fund.amc_short_name || '—'}{fund._plan ? ` · ${fund._plan}` : ''}
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2">
            <div><div className="label-xs">Tier</div><div className="val-sm">{isPassiveUntiered(fund) ? <span title={PASSIVE_UNTIERED_TITLE}>-</span> : (fund.tier_display || fund.tier || '-')}</div></div>
            <div><div className="label-xs">3Y CAGR</div><div className="val-sm">{pct(fund.cagr_3y, 1) ?? '—'}</div></div>
            <div><div className="label-xs">Sharpe</div><div className="val-sm">{num(fund.sharpe_3y, 2) ?? '—'}</div></div>
            <div><div className="label-xs">Max DD</div><div className="val-sm">{pct(fund.max_drawdown, 1) ?? '—'}</div></div>
            <div><div className="label-xs">TER</div><div className="val-sm">{fund.ter_percent != null ? `${Number(fund.ter_percent).toFixed(2)}%` : '—'}</div></div>
            <div><div className="label-xs">AUM (₹ Cr)</div><div className="val-sm">{fund.aum_crores != null ? formatCroresNumber(fund.aum_crores) : '—'}</div></div>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleWatch}
          aria-label={inWatchlist ? `Remove ${fund.scheme_name} from watchlist` : `Add ${fund.scheme_name} to watchlist`}
          aria-pressed={inWatchlist}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[rgba(255,255,255,0.08)] text-[#8A9CB5]"
          style={inWatchlist ? { color: '#7BA8D0', borderColor: 'rgba(74,127,179,0.4)', background: 'rgba(74,127,179,0.12)' } : undefined}
        >
          <BookmarkSimple size={14} weight={inWatchlist ? 'fill' : 'regular'} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
