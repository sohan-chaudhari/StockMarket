import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getRecommendationBuckets, getRecommendationUniverseMeta, queryRecommendations,
} from '../../../api/recommendations'
import userMessage from '../../../lib/apiError'
import BucketStrip from './BucketStrip'
import QueryControls from './QueryControls'
import QueryResult from './QueryResult'

const BASE_VALUE = {
  risk_profile: 80,
  dna: {
    primary_goal: 'RETIREMENT',
    investment_horizon_years: 20,
    equity_comfort: 80,
    liquidity_need: 'LOW',
    risk_score: 80,
    market_volatility_reaction: 'STAY',
  },
  filters: {
    amcs: [], sub_sleeves: [], min_cagr_3y: '', min_tier_score: '',
    min_sharpe: '', max_ter: '',
  },
  n_funds: 6,
}

/** Start from the investor's own DNA when it is available; otherwise a visibly
 * generic default. A screen must not silently pretend to be personal. */
function defaultFor(initialDna) {
  const dna = { ...BASE_VALUE.dna, ...(initialDna || {}) }
  // 0 is not a valid investor risk score; it was the source of the empty
  // "risk 0" default run that overwrote successful Explore results.
  const rawRisk = Number(dna.risk_score)
  const risk = Number.isFinite(rawRisk) && rawRisk > 0
    ? rawRisk
    : BASE_VALUE.risk_profile
  return {
    ...BASE_VALUE,
    risk_profile: risk,
    dna: { ...dna, risk_score: risk },
    filters: { ...BASE_VALUE.filters },
  }
}

function cleanSpec(value) {
  const filters = {}
  for (const [k, v] of Object.entries(value.filters || {})) {
    if (Array.isArray(v) ? v.length : v !== '' && v !== null && v !== undefined) {
      filters[k] = v
    }
  }
  return { ...value, filters }
}

export default function QueryExplorer({ initialDna = null, onApply = null, applying = false }) {
  const [meta, setMeta] = useState(null)
  const [buckets, setBuckets] = useState([])
  const [value, setValue] = useState(() => defaultFor(initialDna))
  const [appliedSpec, setAppliedSpec] = useState(null)
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [revealNonce, setRevealNonce] = useState(0)
  const seq = useRef(0)
  const userTouched = useRef(false)
  const lastInitialKey = useRef(null)
  const resultRef = useRef(null)
  const initialKey = useMemo(() => JSON.stringify(initialDna ?? null), [initialDna])

  // In the stacked layout the result column sits below the full filter rail.
  // With DevTools docked (or on a tablet) that rail is taller than the viewport,
  // so a valid response looks like "nothing happened". Every explicit run
  // collapses the mobile rail and brings the result into view.
  const revealResult = useCallback(() => {
    setShowFilters(false)
    setRevealNonce((n) => n + 1)
  }, [])

  useEffect(() => {
    if (!revealNonce) return
    const node = resultRef.current
    if (!node || typeof node.scrollIntoView !== 'function') return
    const stacked = typeof window.matchMedia === 'function'
      && !window.matchMedia('(min-width: 900px)').matches
    if (!stacked) return
    const raf = requestAnimationFrame(() => {
      node.scrollIntoView({ behavior: 'smooth', block: 'start' })
      node.focus?.({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  }, [revealNonce, result])

  const run = useCallback(async (spec, { reveal = false } = {}) => {
    const id = ++seq.current
    const clean = cleanSpec(spec)
    setLoading(true)
    setError('')
    try {
      const { data: raw } = await queryRecommendations(clean)
      // Axios returns the raw string when the body is not valid JSON (a bare
      // NaN in one metric used to do exactly that). Treat that as a real
      // response failure, not as an empty book with risk 0.
      let data = raw
      if (typeof raw === 'string') {
        try {
          data = JSON.parse(raw)
        } catch {
          if (id === seq.current) {
            setError('The screen response was not valid JSON. Please run it again.')
            if (reveal) revealResult()
          }
          return
        }
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)
          || !Array.isArray(data.funds)) {
        if (id === seq.current) {
          setError('The screen returned an unexpected response. Please run it again.')
          if (reveal) revealResult()
        }
        return
      }
      if (id === seq.current) {
        // A stale/default response with a different risk score must never
        // overwrite the screen the user just ran. The observed failure was a
        // risk-0 response replacing a valid risk-78/90 book.
        const requestedRisk = Number(clean.risk_profile)
        const responseRisk = Number(data.risk_profile)
        if (Number.isFinite(requestedRisk) && Number.isFinite(responseRisk)
            && requestedRisk !== responseRisk) {
          return
        }
        setResult(data)
        setAppliedSpec(clean)
        if (reveal) revealResult()
      }
    } catch (err) {
      if (id === seq.current) {
        setError(userMessage(err, 'The screen could not run. Try again.'))
        if (reveal) revealResult()
      }
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, [revealResult])

  useEffect(() => {
    let cancelled = false
    Promise.all([
      getRecommendationUniverseMeta().then((r) => r.data).catch(() => null),
      getRecommendationBuckets().then((r) => r.data).catch(() => null),
    ]).then(([m, b]) => {
      if (cancelled) return
      if (m) setMeta(m)
      if (b?.buckets) setBuckets(b.buckets)
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    // The parent may re-render with a new object identity for the same DNA.
    // Never let that silently overwrite a screen the user has edited; run the
    // investor default only once per actual DNA payload.
    if (userTouched.current) return
    if (lastInitialKey.current === initialKey) return
    lastInitialKey.current = initialKey
    run(defaultFor(initialDna))
  }, [run, initialKey, initialDna])

  const activeRisk = useMemo(() => Number(value.risk_profile), [value.risk_profile])
  const dirty = Boolean(appliedSpec)
    && JSON.stringify(cleanSpec(value)) !== JSON.stringify(appliedSpec)
  // Below the two-column breakpoint the rail and the book stack. Once a book
  // exists it must come first; otherwise the filter rail (which can be taller
  // than the viewport) pushes the response completely out of sight.
  const railFirst = showFilters || !result

  const reset = () => {
    userTouched.current = false
    lastInitialKey.current = initialKey
    const next = defaultFor(initialDna)
    setValue(next)
    run(next, { reveal: true })
  }

  const onSelectBucket = (b) => {
    userTouched.current = true
    const spec = {
      risk_profile: b.risk,
      dna: b.dna,
      // Keep the constraints the investor has already chosen; a bucket changes
      // the DNA/risk, not their AMC or metric filters.
      filters: { ...value.filters },
      n_funds: value.n_funds,
    }
    setValue(spec)
    run(spec, { reveal: true })
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 min-[900px]:hidden">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            aria-expanded={showFilters}
            aria-controls="explore-filters"
            className="rounded-lg border px-3 py-1.5 text-[0.75rem] font-semibold"
            style={{ borderColor: 'rgba(148,163,184,0.18)', color: '#CBD2DC' }}
          >
            {showFilters ? 'Hide filters' : 'Filters & DNA'}
          </button>
          {result?.funds?.length ? (
            <button
              type="button"
              onClick={revealResult}
              aria-controls="explore-results"
              className="rounded-lg border border-[rgba(74,127,179,0.35)] bg-[rgba(74,127,179,0.16)] px-3 py-1.5 text-[0.75rem] font-semibold text-[#7BA8D0]"
            >
              View {result.funds.length} result{result.funds.length === 1 ? '' : 's'}
            </button>
          ) : null}
        </div>
        <span className="text-[0.7rem]" style={{ color: '#8A9CB5' }}>
          Results update when you run the screen
        </span>
      </div>
      <div className="grid grid-cols-1 items-start gap-4 min-[900px]:grid-cols-[330px_minmax(0,1fr)]">
      <aside id="explore-filters" className={`${showFilters ? 'flex' : 'hidden'} ${railFirst ? 'order-1' : 'order-2'} flex-col gap-3 min-[900px]:order-none min-[900px]:sticky min-[900px]:flex`} style={{ top: 'calc(var(--nav-height, 70px) + 1rem)' }}>
        <QueryControls
          meta={meta}
          value={value}
          onChange={(next) => { userTouched.current = true; setValue(next) }}
          onRun={() => { userTouched.current = true; run(value, { reveal: true }) }}
          onReset={reset}
          loading={loading}
        />
        <BucketStrip buckets={buckets} onSelect={onSelectBucket} activeRisk={activeRisk} />
      </aside>
      <div
        ref={resultRef}
        id="explore-results"
        role="region"
        tabIndex={-1}
        aria-label="Screen results"
        className={`${railFirst ? 'order-2' : 'order-1'} min-w-0 scroll-mt-24 outline-none min-[900px]:order-none`}
      >
        {dirty && (
          <div className="mb-2 rounded-lg border border-[rgba(201,180,115,0.28)] bg-[rgba(201,180,115,0.06)] px-3 py-2 text-[0.7rem] leading-relaxed text-[#C9B473]">
            Inputs changed — the result below is from the previous screen. Run the screen to update it.
          </div>
        )}
        {result ? (
          <p className="sr-only" role="status">
            Screen returned {result.funds?.length ?? 0} funds from{' '}
            {result.n_matched ?? 0} matches.
          </p>
        ) : null}
        <QueryResult result={result} loading={loading && !result} error={error} />
        {onApply && result?.funds?.length ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[rgba(74,127,179,0.22)] bg-[rgba(74,127,179,0.06)] px-3 py-2.5">
            <div className="text-[0.7rem] leading-relaxed" style={{ color: '#94A3B8' }}>
              This screen is not your plan. Building the plan runs the full optimiser, holdings/PRS
              guardrails and construction caps, and may select different funds.
            </div>
            <button
              type="button"
              onClick={() => onApply(cleanSpec(value))}
              disabled={applying}
              className="rounded-lg border border-[rgba(74,127,179,0.35)] bg-[rgba(74,127,179,0.16)] px-3 py-1.5 text-[0.75rem] font-semibold text-[#7BA8D0] disabled:opacity-50"
            >
              {applying ? 'Building plan…' : 'Build my plan from this universe'}
            </button>
          </div>
        ) : null}
      </div>
      </div>
    </div>
  )
}
