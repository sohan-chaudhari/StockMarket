import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listFunds } from '../api/funds'
import { MagnifyingGlass, X } from './icons'
import { theme } from '../lib/theme'

/**
 * FundCombobox — accessible, deduplicated fund picker (ARIA combobox pattern).
 *
 * Always asks the backend for `one_per_fund=1`, so AMFI plan/option variants
 * (Growth / IDCW / unclaimed…) collapse to a single representative row per
 * (fund, plan) — no duplicate-looking results. Results are grouped by canonical
 * category and each row shows its plan + option so nothing is ambiguous.
 */

const PLAN_PARAM = { Direct: 'Direct', Regular: 'Regular' }
const MIN_CHARS = 2

function optionBadge(optionType) {
  if (!optionType) return null
  const s = String(optionType)
  if (/growth/i.test(s)) return { label: 'Growth', tone: 'pos' }
  if (/idcw|dividend|payout|reinvest/i.test(s)) return { label: 'IDCW', tone: 'warn' }
  if (/unclaimed/i.test(s)) return { label: 'Unclaimed', tone: 'muted' }
  return { label: s.slice(0, 12), tone: 'muted' }
}

const TONE = {
  pos: { bg: theme.positive.bgSoft, color: theme.positive.base },
  warn: { bg: theme.warning.bgSoft, color: theme.warning.base },
  muted: { bg: 'rgba(148,163,184,0.1)', color: theme.text.muted },
}

/** Defensive dedupe by (name, plan): prefer the Growth / canonical row. The
 * backend already collapses variants (`one_per_fund=1`), but this guarantees a
 * fund can never appear twice even if that contract regresses. */
function dedupeByFundPlan(funds) {
  const best = new Map()
  const rank = (f) => (/growth/i.test(f?.option_type || '') ? 2 : 0) + (f?.canonical_plan ? 1 : 0)
  for (const f of funds) {
    const key = `${String(f?.scheme_name || '').trim().toLowerCase()}::${f?.plan_type || f?.is_direct || ''}`
    const cur = best.get(key)
    if (!cur || rank(f) > rank(cur)) best.set(key, f)
  }
  return [...best.values()]
}

function Highlight({ text, query }) {
  const t = String(text || '')
  const q = query.trim()
  if (!q) return t
  const i = t.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return t
  return (
    <>
      {t.slice(0, i)}
      <mark className="rounded-[3px] bg-[rgba(123,168,208,0.22)] px-0.5 text-[#AEC0D8]">{t.slice(i, i + q.length)}</mark>
      {t.slice(i + q.length)}
    </>
  )
}

export default function FundCombobox({
  onAdd,
  alreadyAdded = [],
  planFilter = 'Direct',
  categoryKey = '',
  maxReached = false,
  placeholder = 'Search funds by name or AMC…',
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef(null)
  const wrapRef = useRef(null)
  const listboxId = useId()

  const added = useMemo(() => new Set(alreadyAdded.map(String)), [alreadyAdded])

  // Debounced, CACHED fetch — one canonical row per (fund, plan).
  //
  // The 250 ms debounce is kept (it stops a request per keystroke); what changed is that the RESULT
  // is now a cached query keyed on (query, plan, category) rather than `useState`. Backspacing and
  // retyping a prefix, or switching plan and switching back, is served from cache instead of
  // re-hitting the API. The fund list is rebuilt nightly, so a 5-minute staleTime is honest.
  const [debouncedQ, setDebouncedQ] = useState('')

  useEffect(() => {
    const term = q.trim()
    if (term.length < MIN_CHARS || maxReached) {
      setDebouncedQ('')
      return undefined
    }
    const timer = setTimeout(() => setDebouncedQ(term), 250)
    return () => clearTimeout(timer)
  }, [q, maxReached])

  const searchQuery = useQuery({
    queryKey: ['fund-combobox', debouncedQ, planFilter, categoryKey],
    enabled: debouncedQ.length >= MIN_CHARS && !maxReached,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const params = { search: debouncedQ, per_page: 12, one_per_fund: 1 }
      if (PLAN_PARAM[planFilter]) params.plan_type = PLAN_PARAM[planFilter]
      if (categoryKey) params.categories = categoryKey
      const r = await listFunds(params)
      return {
        rows: dedupeByFundPlan(r?.data?.funds ?? []),
        total: r?.data?.total ?? null,
      }
    },
  })

  const results = useMemo(() => searchQuery.data?.rows ?? [], [searchQuery.data])
  const total = searchQuery.data?.total ?? null
  const loading = searchQuery.isFetching

  // A new result set resets the highlighted row, as the old fetch did on success.
  useEffect(() => { setActive(0) }, [searchQuery.data])

  // Close on outside click.
  useEffect(() => {
    function onDoc(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const selectable = useMemo(
    () => results.map((f) => !added.has(String(f.scheme_code))),
    [results, added],
  )

  const move = useCallback((dir) => {
    if (!results.length) return
    setActive((prev) => {
      let next = prev
      for (let i = 0; i < results.length; i += 1) {
        next = (next + dir + results.length) % results.length
        if (selectable[next]) return next
      }
      return prev
    })
  }, [results, selectable])

  function choose(index) {
    const fund = results[index]
    if (!fund || added.has(String(fund.scheme_code))) return
    onAdd(fund)
    setQ('')
    setDebouncedQ('')
    setOpen(false)
    inputRef.current?.focus()
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); move(1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); move(-1) }
    else if (e.key === 'Enter') { if (open && results[active]) { e.preventDefault(); choose(active) } }
    else if (e.key === 'Escape') { setOpen(false) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0) }
    else if (e.key === 'End') { e.preventDefault(); setActive(results.length - 1) }
  }

  // Group rows by canonical category for display (options stay a flat list).
  const grouped = useMemo(() => {
    const groups = []
    const index = new Map()
    results.forEach((f, i) => {
      const key = f.category_label || f.sebi_category || 'Other'
      if (!index.has(key)) { index.set(key, groups.length); groups.push({ key, items: [] }) }
      groups[index.get(key)].items.push({ fund: f, i })
    })
    return groups
  }, [results])

  const showPanel = open && q.trim().length >= MIN_CHARS && !maxReached
  const activeId = showPanel && results[active] ? `${listboxId}-opt-${active}` : undefined

  return (
    <div className="relative" ref={wrapRef}>
      <div className="relative">
        {!maxReached && (
          <MagnifyingGlass
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
            style={{ color: '#94A3B8' }}
          />
        )}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          aria-label="Search funds to compare"
          className={`input-glass w-full pr-9 ${maxReached ? 'cursor-not-allowed opacity-60' : 'pl-9'}`}
          placeholder={maxReached ? 'Maximum funds selected' : placeholder}
          value={q}
          disabled={maxReached}
          onChange={(e) => { setQ(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {q && !maxReached && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => { setQ(''); setQ(''); inputRef.current?.focus() }}
            className="absolute right-2 top-1/2 z-10 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded p-1 text-[#8A9CB5] hover:text-[#94A3B8]"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {showPanel && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Fund search results"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-[380px] overflow-y-auto overflow-x-hidden rounded-lg border border-[rgba(148,163,184,0.12)] bg-[#131313] shadow-[0_12px_40px_rgba(0,0,0,0.5)]"
        >
          {loading && !results.length && (
            <div className="px-3 py-2.5 text-[0.75rem] text-[#8A9CB5]">Searching…</div>
          )}
          {!loading && !results.length && (
            <div className="px-3 py-2.5 text-[0.75rem] text-[#8A9CB5]">
              No funds match “{q.trim()}”.
            </div>
          )}
          {grouped.map((group) => (
            <div key={group.key}>
              <div className="sticky top-0 z-10 bg-[#131313]/95 px-3 py-1 text-[0.65rem] font-semibold uppercase tracking-wide text-[#8A9CB5] backdrop-blur">
                {group.key}
              </div>
              {group.items.map(({ fund, i }) => {
                const code = String(fund.scheme_code)
                const isAdded = added.has(code)
                const badge = optionBadge(fund.option_type)
                const tone = badge ? TONE[badge.tone] : null
                return (
                  <div
                    key={code}
                    id={`${listboxId}-opt-${i}`}
                    role="option"
                    aria-selected={i === active}
                    aria-disabled={isAdded}
                    onMouseEnter={() => !isAdded && setActive(i)}
                    onMouseDown={(e) => { e.preventDefault(); choose(i) }}
                    className={`flex cursor-pointer items-center gap-2 border-b border-[rgba(255,255,255,0.03)] px-3 py-2 text-left last:border-b-0 ${
                      isAdded ? 'cursor-not-allowed opacity-40' : i === active ? 'bg-[rgba(74,127,179,0.12)]' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[0.8rem] font-medium text-[#E5E7EB]">
                        <Highlight text={fund.scheme_name} query={q} />
                      </div>
                      <div className="mt-0.5 truncate text-[0.7rem] text-[#8A9CB5]">
                        {fund.amc_short_name || fund.amc_name || '—'}
                        {fund.plan_type ? ` · ${fund.plan_type}` : ''}
                        {isAdded ? ' · already added' : ''}
                      </div>
                    </div>
                    {badge && (
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 text-[0.6rem] font-semibold"
                        style={{ background: tone.bg, color: tone.color }}
                      >
                        {badge.label}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          {total != null && results.length > 0 && (
            <div className="border-t border-[rgba(148,163,184,0.08)] px-3 py-1.5 text-[0.65rem] text-[#8A9CB5]">
              Showing {results.length} of {total} match{total === 1 ? '' : 'es'} · one row per fund &amp; plan
            </div>
          )}
        </div>
      )}
    </div>
  )
}
