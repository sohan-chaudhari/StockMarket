import { useMemo, useState } from 'react'
import { theme } from '../../../lib/theme'
import { Button } from '../../ui'

const EQUITY_SUBS = ['large', 'flexi', 'mid', 'small', 'index', 'value', 'focused']
const PRESETS = [['Conservative', 20], ['Moderate', 60], ['Aggressive', 100]]
const LIQUIDITY = [['LOW', 'Low'], ['MEDIUM', 'Medium'], ['HIGH', 'High']]
const INSTRUMENT_LABELS = {
  indian_equity: 'Indian equity',
  overseas_equity: 'Overseas equity',
  gold: 'Gold ETF',
  silver: 'Silver ETF',
  hybrid: 'Hybrid',
  domestic_fof: 'Domestic FoF',
  debt: 'Debt',
  arbitrage: 'Arbitrage',
  other: 'Other',
}

function Chip({ on, children, onClick, title }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className="rounded-full px-2.5 py-1 text-[0.7rem] font-medium transition-colors"
      style={{
        background: on ? theme.accent.bgSoft : 'rgba(148,163,184,0.08)',
        color: on ? theme.accent.light : theme.text.secondary,
        border: `1px solid ${on ? theme.accent.border : 'rgba(148,163,184,0.14)'}`,
      }}
    >
      {children}
    </button>
  )
}

function Field({ label, children, hint }) {
  return (
    <label className="flex flex-col gap-1 text-[0.7rem]" style={{ color: theme.text.muted }}>
      <span className="font-semibold uppercase tracking-wide">{label}</span>
      {children}
      {hint ? <span className="text-[0.65rem] leading-relaxed">{hint}</span> : null}
    </label>
  )
}

function RangeControl({ label, value, min, max, step, onChange, format, left, right, hint }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[0.7rem] font-semibold uppercase tracking-wide" style={{ color: theme.text.muted }}>{label}</span>
        <span className="num text-[0.85rem] font-semibold" style={{ color: theme.text.primary }}>
          {format ? format(value) : value}
        </span>
      </div>
      <input
        type="range"
        className="reco-range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="flex justify-between text-[0.6rem]" style={{ color: theme.text.muted }}>
        <span>{left}</span>
        <span>{right}</span>
      </div>
      {hint ? <p className="text-[0.65rem] leading-relaxed" style={{ color: theme.text.muted }}>{hint}</p> : null}
    </div>
  )
}

function Section({ title, children, open = false }) {
  const [expanded, setExpanded] = useState(open)
  return (
    <details open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}
             className="border-t pt-3"
             style={{ borderColor: 'rgba(148,163,184,0.10)' }}>
      <summary className="cursor-pointer list-none py-1 text-[0.75rem] font-semibold"
               style={{ color: theme.text.primary }}>
        {title}
        <span className="float-right text-[0.65rem]" style={{ color: theme.text.muted }}>
          {expanded ? '−' : '+'}
        </span>
      </summary>
      <div className="mt-2 flex flex-col gap-3">{children}</div>
    </details>
  )
}

export default function QueryControls({ meta, value, onChange, onRun, onReset, loading }) {
  const subs = useMemo(
    () => (meta?.sub_sleeves || []).filter((s) => EQUITY_SUBS.includes(s)),
    [meta],
  )
  const amcs = meta?.amcs || []
  const instruments = meta?.instrument_classes || []
  const setDna = (patch) => onChange({ ...value, dna: { ...value.dna, ...patch } })
  const setFilter = (patch) => onChange({ ...value, filters: { ...value.filters, ...patch } })
  const toggle = (key, item) => {
    const cur = value.filters[key] || []
    setFilter({ [key]: cur.includes(item) ? cur.filter((x) => x !== item) : [...cur, item] })
  }
  const num = (key) => value.filters[key] ?? ''
  const activeFilters = Object.values(value.filters || {}).filter(
    (v) => (Array.isArray(v) ? v.length : v !== '' && v !== null && v !== undefined),
  ).length

  return (
    <section className="rounded-xl border p-4"
             style={{ borderColor: 'rgba(148,163,184,0.14)', background: theme.background.secondary }}
             aria-label="Build an exploratory screen">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[0.85rem] font-semibold" style={{ color: theme.text.primary }}>
            Build a screen
          </div>
          <div className="text-[0.65rem]" style={{ color: theme.text.muted }}>
            {activeFilters ? `${activeFilters} filter group(s)` : 'No filters applied'}
          </div>
        </div>
        <button type="button" onClick={onReset}
                className="rounded px-2 py-1 text-[0.65rem]"
                style={{ color: theme.text.muted, background: 'rgba(148,163,184,0.08)' }}>
          Reset all
        </button>
      </div>

      <div className="mt-4 flex flex-col gap-4">
        <div>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {PRESETS.map(([label, risk]) => (
              <Chip key={label} on={Number(value.risk_profile) === risk}
                    onClick={() => onChange({
                      ...value, risk_profile: risk,
                      dna: { ...value.dna, risk_score: risk },
                    })}>
                {label}
              </Chip>
            ))}
          </div>
          <RangeControl
            label="Risk profile"
            value={Number(value.risk_profile)}
            min={0} max={100} step={5}
            onChange={(v) => onChange({
              ...value, risk_profile: v,
              dna: { ...value.dna, risk_score: v },
            })}
            format={(v) => `${v}`}
            left="Conservative"
            right="Aggressive"
            hint="Sets the within-equity cap mix and the breadth order; it does not set the equity/non-equity split by itself."
          />
        </div>

        <RangeControl
          label="Equity comfort"
          value={Number(value.dna.equity_comfort ?? 60)}
          min={0} max={100} step={5}
          onChange={(v) => setDna({ equity_comfort: v })}
          format={(v) => `${v}%`}
          left="0%"
          right="100%"
          hint="Sets your total equity share (Indian + overseas). Your risk profile sets how that equity is split across cap groups; an explicit choice is not silently reduced to the band ceiling."
        />

        <RangeControl
          label="Total portfolio funds"
          value={Number(value.n_funds)}
          min={2} max={8} step={1}
          onChange={(v) => onChange({ ...value, n_funds: v })}
          format={(v) => `${v}`}
          left="2"
          right="8"
          hint="Includes gold/silver and other non-equity sleeves. The same total is used by the saved plan."
        />

        <div className="grid grid-cols-2 gap-3">
          <Field label="Investment horizon (years)">
            <input className="input-glass" type="number" min="1" max="40"
                   value={value.dna.investment_horizon_years}
                   onChange={(e) => setDna({
                     investment_horizon_years: Number(e.target.value) || 1,
                   })} />
          </Field>
          <Field label="Liquidity need">
            <select className="input-glass" value={value.dna.liquidity_need}
                    onChange={(e) => setDna({ liquidity_need: e.target.value })}>
              {LIQUIDITY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>

        <Section title="Instrument class" open>
          <div className="flex flex-wrap gap-1.5">
            {instruments.map((k) => (
              <Chip key={k} on={(value.filters.instruments || []).includes(k)}
                    onClick={() => toggle('instruments', k)}
                    title={INSTRUMENT_LABELS[k] || k}>
                {INSTRUMENT_LABELS[k] || k}
              </Chip>
            ))}
          </div>
        </Section>

        <Section title="Cap groups">
          <div className="flex flex-wrap gap-1.5">
            {subs.map((s) => (
              <Chip key={s} on={(value.filters.sub_sleeves || []).includes(s)}
                    onClick={() => toggle('sub_sleeves', s)}>
                {s}
              </Chip>
            ))}
          </div>
        </Section>

        <Section title={`AMCs${amcs.length ? ` · ${amcs.length}` : ''}`}>
          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto pr-1">
            {amcs.map((a) => (
              <Chip key={a} on={(value.filters.amcs || []).includes(a)}
                    onClick={() => toggle('amcs', a)} title={a}>
                {a.replace(' Mutual Fund', '')}
              </Chip>
            ))}
          </div>
        </Section>

        <Section title="Metrics">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Min CAGR %">
              <input className="input-glass" type="number" min="0" max="40" step="0.5"
                     value={num('min_cagr_3y')}
                     onChange={(e) => setFilter({ min_cagr_3y: e.target.value })} />
            </Field>
            <Field label="Min tier">
              <input className="input-glass" type="number" min="0" max="100" step="1"
                     value={num('min_tier_score')}
                     onChange={(e) => setFilter({ min_tier_score: e.target.value })} />
            </Field>
            <Field label="Min Sharpe">
              <input className="input-glass" type="number" min="-2" max="4" step="0.1"
                     value={num('min_sharpe')}
                     onChange={(e) => setFilter({ min_sharpe: e.target.value })} />
            </Field>
            <Field label="Max TER %">
              <input className="input-glass" type="number" min="0" max="3" step="0.05"
                     value={num('max_ter')}
                     onChange={(e) => setFilter({ max_ter: e.target.value })} />
            </Field>
          </div>
        </Section>
      </div>

      <Button variant="primary" onClick={onRun} disabled={loading} className="mt-4 w-full">
        {loading ? 'Running…' : 'Run screen'}
      </Button>
      <p className="mt-2 text-[0.7rem] leading-relaxed" style={{ color: theme.text.muted }}>
        Same certified universe, quality score and cap-mix primitives as the plan. This is an
        exploratory screen: it does not run the Monte-Carlo optimiser or the holdings/PRS guardrails.
        Overlap flags are advisory.
      </p>
    </section>
  )
}
