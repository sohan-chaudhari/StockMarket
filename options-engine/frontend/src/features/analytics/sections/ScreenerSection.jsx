import React, { useCallback, useEffect, useState } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchScreener } from '../../../services/analyticsApi'
import SignalBadge from '../SignalBadge'
import DataTable from '../../../components/ui/DataTable'
import { EM_DASH, fmtGreek } from '../../../utils/format'
import LoadingSkeleton from '../LoadingSkeleton'
import { buildupTone, moneynessColor } from '../lexicon'
import { AsOf } from '../../../components/ui/Provenance'

// TB-04/TB-05: this used to be a local copy returning '-' for a missing greek while the
// shared formatter returns an em dash — three different missing-value glyphs existed
// across the app ('--', '-', '—'). It now delegates to `utils/format`, so there is one.

const BUILDUP_OPTIONS = ['', 'LONG_BUILDUP', 'SHORT_BUILDUP', 'SHORT_COVERING', 'LONG_UNWINDING']

/**
 * Human label for an OI-buildup enum. The badge and the filter used to print the
 * raw identifier ("LONG_BUILDUP") straight from the API — machine vocabulary in
 * a user-facing label (S10, live audit 2026-10-30).
 */
function buildupLabel(v) {
  if (!v) return EM_DASH
  return v.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

/**
 * A filter with a label that survives typing. These were placeholder-only, so
 * the moment you entered a number the field stopped saying what it filtered
 * (P6, live audit 2026-10-30) — and a placeholder is not an accessible name.
 */
function LabelledInput({ label, width, title, ...props }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <span style={{
        fontSize: 'var(--type-micro)', color: 'var(--text-muted)',
        textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap',
      }}>{label}</span>
      <input {...props} title={title} placeholder="Any" style={{ ...inputStyle, ...(width ? { width } : null) }} />
    </label>
  )
}

// Presets are client-side only (localStorage) — there's no backend table for
// screener filter sets, and a per-browser saved-filter convenience doesn't
// need one. Same lightweight window.prompt/confirm interaction style already
// used by WatchlistSection's create/delete flows, so this doesn't introduce
// a new modal pattern just for this page.
const PRESETS_KEY = 'leverage_screener_presets'

function loadPresets() {
  try {
    const raw = localStorage.getItem(PRESETS_KEY)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function savePresets(presets) {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets))
  } catch {
    // localStorage unavailable (private browsing quota, etc.) — presets just
    // won't persist across reloads; the current session's filters still work.
  }
}

export default function ScreenerSection() {
  const symbol = useMarketStore(s => s.symbol)
  const results = useAnalyticsStore(s => s.screenerResults)
  const setScreenerResults = useAnalyticsStore(s => s.setScreenerResults)
  const setError = useAnalyticsStore(s => s.setError)

  const [filters, setFilters] = useState({
    option_type: '', buildup: '', moneyness: '', min_iv: '', max_iv: '',
    min_oi_change: '', sort_by: 'oi_change', order: 'desc',
    min_iv_percentile: '', max_pain_deviation_pct: '', min_volume_ratio: '',
  })
  const [presets, setPresets] = useState(loadPresets)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchScreener(symbol, filters)
      setScreenerResults(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, JSON.stringify(filters), setScreenerResults, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes underlying chain data every ~120s
    // (fetch_historical_all job) — 20s polling gives headroom without 24x
    // oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  const setFilter = (k, v) => setFilters(prev => ({ ...prev, [k]: v }))

  const handleSavePreset = () => {
    const name = window.prompt('Name this filter preset:')
    if (!name || !name.trim()) return
    const next = [...presets.filter(p => p.name !== name.trim()), { name: name.trim(), filters }]
    setPresets(next)
    savePresets(next)
  }

  const handleLoadPreset = (preset) => setFilters(preset.filters)

  const handleDeletePreset = (name) => {
    const next = presets.filter(p => p.name !== name)
    setPresets(next)
    savePresets(next)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Options Screener
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <select aria-label="Option type filter" value={filters.option_type} onChange={e => setFilter('option_type', e.target.value)} style={selectStyle}>
            <option value="" style={optionStyle}>CE + PE</option>
            <option value="CE" style={optionStyle}>CE only</option>
            <option value="PE" style={optionStyle}>PE only</option>
          </select>
          <select aria-label="OI buildup filter" value={filters.buildup} onChange={e => setFilter('buildup', e.target.value)} style={selectStyle}>
            {BUILDUP_OPTIONS.map(b => <option key={b} value={b} style={optionStyle}>{b ? buildupLabel(b) : 'Any Buildup'}</option>)}
          </select>
          <select aria-label="Moneyness filter" value={filters.moneyness} onChange={e => setFilter('moneyness', e.target.value)} style={selectStyle}>
            <option value="" style={optionStyle}>Any Moneyness</option>
            <option value="ITM" style={optionStyle}>ITM</option>
            <option value="ATM" style={optionStyle}>ATM</option>
            <option value="OTM" style={optionStyle}>OTM</option>
          </select>
          <LabelledInput label="Min IV" type="number" value={filters.min_iv} onChange={e => setFilter('min_iv', e.target.value)} width="84px" />
          <LabelledInput label="Max IV" type="number" value={filters.max_iv} onChange={e => setFilter('max_iv', e.target.value)} width="84px" />
          <LabelledInput label="Min OI chg" type="number" value={filters.min_oi_change} onChange={e => setFilter('min_oi_change', e.target.value)} width="104px" />
          <select aria-label="Sort by" value={filters.sort_by} onChange={e => setFilter('sort_by', e.target.value)} style={selectStyle}>
            <option value="oi_change" style={optionStyle}>Sort: OI Change</option>
            <option value="oi" style={optionStyle}>Sort: OI</option>
            <option value="iv" style={optionStyle}>Sort: IV</option>
            <option value="volume" style={optionStyle}>Sort: Volume</option>
          </select>
          <button
            onClick={() => setFilter('order', filters.order === 'desc' ? 'asc' : 'desc')}
            title={filters.order === 'desc' ? 'Sorting high to low — click for low to high' : 'Sorting low to high — click for high to low'}
            style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.55rem', borderRadius: '4px', cursor: 'pointer',
              fontFamily: 'var(--font-mono)', background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border)', color: '#E2E8F0',
            }}
          >
            {filters.order === 'desc' ? '↓ High–Low' : '↑ Low–High'}
          </button>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.5rem' }}>
          <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Advanced</span>
          <LabelledInput
            label="Min IV %ile"
            title="Keep only strikes whose IV ranks in the top N% of the current chain snapshot"
            type="number" width="104px"
            value={filters.min_iv_percentile} onChange={e => setFilter('min_iv_percentile', e.target.value)}
          />
          <LabelledInput
            label="Max pain dev %"
            title="Keep only strikes within this % (of spot) of the live max pain strike"
            type="number" width="120px"
            value={filters.max_pain_deviation_pct} onChange={e => setFilter('max_pain_deviation_pct', e.target.value)}
          />
          <LabelledInput
            label="Min vol ratio"
            title="Keep only strikes whose volume is at least this many times the chain's average volume (a volume-breakout scan)"
            type="number" width="112px"
            value={filters.min_volume_ratio} onChange={e => setFilter('min_volume_ratio', e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.6rem', paddingTop: '0.5rem', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Presets</span>
          <button
            onClick={handleSavePreset}
            style={{
              fontSize: 'var(--type-micro)', padding: '0.25rem 0.55rem', borderRadius: '5px', cursor: 'pointer',
              fontFamily: 'var(--font-mono)', background: 'rgba(74,127,179,0.15)',
              border: '1px solid rgba(74,127,179,0.4)', color: 'var(--color-accent-blue)',
            }}
          >
            + Save Current
          </button>
          {presets.map(p => (
            <div key={p.name} style={{
              display: 'flex', alignItems: 'center', gap: '0.3rem',
              fontSize: 'var(--type-micro)', padding: '0.25rem 0.5rem', borderRadius: '5px',
              fontFamily: 'var(--font-mono)', background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--color-border)', color: '#94A3B8',
            }}>
              <span onClick={() => handleLoadPreset(p)} style={{ cursor: 'pointer' }}>{p.name}</span>
              <span onClick={() => handleDeletePreset(p.name)} title="Delete preset" style={{ cursor: 'pointer', color: 'var(--color-negative)' }}>✕</span>
            </div>
          ))}
          {presets.length === 0 && (
            <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>No saved presets yet — tune filters above, then save.</span>
          )}
        </div>
      </div>

      {!results ? <LoadingSkeleton /> : (
        <div className="glass-panel panel panel--compact" style={{overflowX: 'auto'}}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            {results.count} match{results.count === 1 ? '' : 'es'} (spot {results.spot})
            <AsOf provenance={results.provenance} label="As of" style={{ marginLeft: '0.6rem' }} />
          </div>
          <DataTable
            caption={`Options screener results for ${symbol}`}
            columns={[
              {
                key: 'strike',
                label: 'Strike',
                align: 'left',
                fmt: (v, row) => `${v} ${row.option_type}`,
                color: () => 'var(--text-primary-alt)',
              },
              { key: 'moneyness', label: "M'ness", color: (v) => moneynessColor(v) },
              { key: 'ltp', label: 'LTP', fmt: (v) => fmtGreek(v) },
              { key: 'iv', label: 'IV', unit: '%', fmt: (v) => fmtGreek(v) },
              { key: 'delta', label: 'Delta', fmt: (v) => fmtGreek(v), color: () => 'var(--text-secondary)' },
              { key: 'theta', label: 'Theta', fmt: (v) => fmtGreek(v), color: () => 'var(--text-secondary)' },
              { key: 'vega', label: 'Vega', fmt: (v) => fmtGreek(v), color: () => 'var(--text-secondary)' },
              {
                key: 'oi_change',
                label: 'OI Chg',
                fmt: (v) => (v == null ? EM_DASH : `${v >= 0 ? '+' : ''}${Number(v).toLocaleString('en-IN')}`),
                color: (v) => (v >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'),
              },
              { key: 'oi', label: 'OI', fmt: (v) => (v == null ? EM_DASH : Number(v).toLocaleString('en-IN')) },
              {
                key: 'oi_buildup',
                label: 'Buildup',
                sortable: false,
                fmt: (v) => <SignalBadge text={buildupLabel(v)} tone={buildupTone(v)} />,
                color: () => 'inherit',
              },
            ]}
            rows={results.results || []}
            defaultSortKey="oi"
            minWidth="900px"
            unavailableReason={results.provenance?.missing_reason}
            emptyTitle="No strikes match these filters"
            emptyReason="Widen a range, clear a filter, or try the other option type."
          />
        </div>
      )}
    </div>
  )
}

const selectStyle = {
  height: 32, fontSize: 'var(--type-sm)', padding: '0 0.6rem', borderRadius: '6px',
  background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', color: '#E2E8F0',
}
const inputStyle = { ...selectStyle, width: '96px' }
// Explicit option colors -- without them, native <option> elements render
// with default light-OS styling regardless of the dark <select> shell
// around them (same bug already fixed in MultiStraddleSection.jsx).
const optionStyle = { background: 'var(--color-bg-primary)', color: '#E2E8F0' }
