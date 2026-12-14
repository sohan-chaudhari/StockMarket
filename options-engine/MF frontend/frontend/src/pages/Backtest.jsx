import { useState } from 'react'
import Layout from '../components/Layout'
import { Panel, Button, Badge, MetricCard, Loader, PageHeader } from '../components/ui'
import { theme } from '../lib/theme'
import api from '../api/client'
import userMessage from '../lib/apiError'

const CATEGORIES = [
  'Equity Scheme - Flexi Cap Fund',
  'Equity Scheme - Large Cap Fund',
  'Equity Scheme - Mid Cap Fund',
  'Equity Scheme - Small Cap Fund',
  'Equity Scheme - Large & Mid Cap Fund',
  'Equity Scheme - Multi Cap Fund',
  'Equity Scheme - ELSS',
  'Equity Scheme - Focused Fund',
  'Equity Scheme - Contra Fund',
  'Equity Scheme - Value Fund',
  'Equity Scheme - Dividend Yield Fund',
  'Hybrid Scheme - Aggressive Hybrid Fund',
  'Hybrid Scheme - Balanced Hybrid Fund',
  'Hybrid Scheme - Conservative Hybrid Fund',
  'Hybrid Scheme - Dynamic Asset Allocation',
  'Debt Scheme - Short Duration Fund',
  'Debt Scheme - Corporate Bond Fund',
  'Debt Scheme - Banking and PSU Fund',
]

const BENCHMARKS = ['NIFTY500', 'NIFTY50', 'NIFTYMIDCAP', 'SENSEX']

const fmt4 = (v) => v != null ? Number(v).toFixed(4) : '—'
const fmtPct = (v) => v != null ? `${(Number(v) * 100).toFixed(2)}%` : '—'
const fmtPct1 = (v) => v != null ? `${(Number(v) * 100).toFixed(1)}%` : '—'
const fmtPctRaw = (v) => v != null ? `${Number(v).toFixed(2)}%` : '—'

const PIT_MESSAGE = 'Historical analytics are unavailable until point-in-time data certification passes.'

const isPitGate = (e) =>
  e?.response?.status === 503 || e?.response?.data?.code === 'PIT_DATA_NOT_CERTIFIED'

function PitGateNotice() {
  return (
    <Panel className="animate-fade-in mb-4 border-[rgba(201,180,115,0.25)] bg-[rgba(201,180,115,0.06)]">
      <p className="m-0 text-[0.85rem] text-[#C9B473]">
        <strong>Historical analytics unavailable until PIT certification.</strong>
      </p>
      <p className="m-0 mt-1 text-[0.8rem] text-[#94A3B8]">
        Historical backtests fail closed by design (issue P0-PIT-001). Retry once the point-in-time certification manifest covers the requested window.
      </p>
    </Panel>
  )
}

function Field({ label, children }) {
  return (
    <div>
      <label className="label-md mb-1.5 block">{label}</label>
      {children}
    </div>
  )
}

function Select({ value, onChange, children }) {
  return (
    <select className="input-glass cursor-pointer" value={value} onChange={onChange}>{children}</select>
  )
}

function NumberInput({ value, onChange, min, max, step }) {
  return (
    <input type="number" className="input-glass" min={min} max={max} step={step} value={value} onChange={onChange} />
  )
}

function ErrorBox({ error }) {
  if (error === PIT_MESSAGE) return <PitGateNotice />
  return (
    <div className="mb-4 rounded-lg border border-[rgba(232,145,145,0.25)] bg-[rgba(232,145,145,0.08)] px-3 py-2.5 text-[0.85rem] text-[#E89191]">
      Error: {error}
    </div>
  )
}

// ── TAB: Composite Score Backtest ──────────────────────────────────────────
function RunBacktest() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', benchmark_code: 'NIFTY500', rebalance_freq: 'quarterly', top_n: 5, years: 5 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/run', { ...form, top_n: Number(form.top_n), years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  const periods = (result?.rebalance_dates || []).map((d, i) => {
    const strat = result?.strategy_return_series?.[i]
    const bench = result?.benchmark_return_series?.[i]
    return {
      period: d,
      ic: result?.ic_series?.[i] ?? null,
      portfolio_return: strat != null ? strat / 100 : null,
      benchmark_return: bench != null ? bench / 100 : null,
    }
  })

  return (
    <div>
      {/* Form */}
      <Panel title="Backtest Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Benchmark">
            <Select value={form.benchmark_code} onChange={e => setForm(f => ({ ...f, benchmark_code: e.target.value }))}>
              {BENCHMARKS.map(b => <option key={b} value={b}>{b}</option>)}
            </Select>
          </Field>
          <Field label="Rebalance Freq">
            <Select value={form.rebalance_freq} onChange={e => setForm(f => ({ ...f, rebalance_freq: e.target.value }))}>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </Select>
          </Field>
          <Field label="Top N funds">
            <NumberInput value={form.top_n} min={1} max={20} onChange={e => setForm(f => ({ ...f, top_n: e.target.value }))} />
          </Field>
          <Field label="Years">
            <NumberInput value={form.years} min={1} max={10} onChange={e => setForm(f => ({ ...f, years: e.target.value }))} />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Running…' : 'Run Backtest'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-5">
            <MetricCard index={0} label="Mean IC" value={fmt4(result.mean_ic)} changeLabel="Spearman" color={result.mean_ic > 0.05 ? 'green' : result.mean_ic > 0 ? 'amber' : 'red'} />
            <MetricCard index={1} label="IC-IR" value={fmt4(result.ic_ir)} changeLabel="IC mean / IC std" color={result.ic_ir > 0.5 ? 'green' : 'amber'} />
            <MetricCard index={2} label="Hit Rate" value={fmtPct1(result.mean_hit_rate)} changeLabel="% top-N beating benchmark" color={result.mean_hit_rate > 0.55 ? 'green' : 'amber'} />
            <MetricCard index={3} label="Portfolio Cumulative" value={fmtPctRaw(result.cumulative_strategy_return_pct)} color={result.cumulative_strategy_return_pct > 0 ? 'green' : 'red'} />
            <MetricCard index={4} label="Benchmark Cumulative" value={fmtPctRaw(result.cumulative_benchmark_return_pct)} />
          </div>

          {periods.length > 0 && (
            <Panel title="Period-by-Period Results" bodyFlush className="animate-fade-in">
              <div className="overflow-x-auto">
                <table className="matrix-table" aria-label="Period-by-period backtest results">
                  <caption className="sr-only">Period-by-period backtest results</caption>
                  <thead>
                    <tr>
                      {['Period', 'IC', 'Portfolio', 'Benchmark', 'Excess'].map((h, i) => (
                        <th key={h} scope="col" style={{ textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map((p, i) => (
                      <tr key={i}>
                        <td className="num text-[#8A9CB5]">{p.period}</td>
                        <td className="num text-right" style={{ color: p.ic > 0 ? theme.positive.base : theme.negative.base }}>{fmt4(p.ic)}</td>
                        <td className="num text-right" style={{ color: p.portfolio_return > 0 ? theme.positive.base : theme.negative.base }}>{fmtPct(p.portfolio_return)}</td>
                        <td className="num text-right text-[#94A3B8]">{fmtPct(p.benchmark_return)}</td>
                        <td className="num text-right" style={{ color: (p.portfolio_return - p.benchmark_return) > 0 ? theme.positive.light : theme.negative.base }}>{fmtPct(p.portfolio_return - p.benchmark_return)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

// ── TAB: IC Decay ──────────────────────────────────────────────────────────
function ICDecay() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', rebalance_freq: 'quarterly', years: 5 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/ic-decay', { ...form, years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  return (
    <div>
      <Panel title="IC Decay Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Rebalance Freq">
            <Select value={form.rebalance_freq} onChange={e => setForm(f => ({ ...f, rebalance_freq: e.target.value }))}>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </Select>
          </Field>
          <Field label="Years">
            <NumberInput value={form.years} min={1} max={10} onChange={e => setForm(f => ({ ...f, years: e.target.value }))} />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Running…' : 'Analyse IC Decay'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && (
        <>
          <Panel className="animate-fade-in mb-4">
            <div className="flex flex-wrap items-center gap-8">
              <div>
                <div className="label-md">Interpretation</div>
                <div className="mt-1 text-[0.9rem] font-semibold" style={{ color: theme.accent.light }}>{result.interpretation || '—'}</div>
              </div>
              {result.decay_rate != null && (
                <div>
                  <div className="label-md">Decay Rate</div>
                  <div className="val-md mt-1">{result.decay_rate.toFixed(4)}/period</div>
                </div>
              )}
            </div>
          </Panel>

          {result.horizons && (
            <Panel title="IC by Forward Horizon" bodyFlush className="animate-fade-in">
              <div className="overflow-x-auto">
                <table className="matrix-table" aria-label="Information coefficient by forward horizon">
                  <caption className="sr-only">Information coefficient by forward horizon</caption>
                  <thead>
                    <tr>
                      {['Horizon', 'IC', 't-stat', 'p-value', 'IC-IR', 'Significance'].map((h, i) => (
                        <th key={h} scope="col" style={{ textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(result.horizons)
                      .sort((a, b) => a[1].horizon_days - b[1].horizon_days)
                      .map(([label, h]) => (
                      <tr key={label}>
                        <td className="num text-[#8A9CB5]">{label}</td>
                        <td className="num text-right font-semibold" style={{ color: h.mean_ic > 0 ? theme.positive.base : theme.negative.base }}>{fmt4(h.mean_ic)}</td>
                        <td className="num text-right text-[#94A3B8]">{h.t_stat?.toFixed(3) ?? '—'}</td>
                        <td className="num text-right text-[#94A3B8]">{h.p_value?.toFixed(3) ?? '—'}</td>
                        <td className="num text-right text-[#94A3B8]">{fmt4(h.ic_ir)}</td>
                        <td className="text-right">
                          <span style={{ color: h.significant_10pct ? theme.positive.base : theme.text.muted, fontSize: '0.72rem' }}>
                            {h.significant_10pct ? '✓ Significant' : 'Not sig.'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

// ── TAB: Walk-Forward ──────────────────────────────────────────────────────
function WalkForward() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', benchmark_code: 'NIFTY500', rebalance_freq: 'quarterly', train_periods: 6, test_periods: 2, years: 5 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/walk-forward-db', { ...form, train_periods: Number(form.train_periods), test_periods: Number(form.test_periods), years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  return (
    <div>
      <Panel title="Walk-Forward Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Benchmark">
            <Select value={form.benchmark_code} onChange={e => setForm(f => ({ ...f, benchmark_code: e.target.value }))}>
              {BENCHMARKS.map(b => <option key={b} value={b}>{b}</option>)}
            </Select>
          </Field>
          <Field label="Rebalance Freq">
            <Select value={form.rebalance_freq} onChange={e => setForm(f => ({ ...f, rebalance_freq: e.target.value }))}>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </Select>
          </Field>
          {[
            { key: 'years', label: 'Years', min: 2, max: 10 },
            { key: 'train_periods', label: 'Train Periods', min: 2, max: 20 },
            { key: 'test_periods', label: 'OOS Periods', min: 1, max: 8 },
          ].map(({ key, label, min, max }) => (
            <Field key={key} label={label}>
              <NumberInput value={form[key]} min={min} max={max} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} />
            </Field>
          ))}
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Running…' : 'Run Walk-Forward'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-5">
            <MetricCard index={0} label="OOS IC Mean" value={fmt4(result.mean_oos_ic)} color={result.mean_oos_ic > 0.05 ? 'green' : 'amber'} />
            <MetricCard index={1} label="OOS Hit Rate" value={fmtPct1(result.oos_hit_rate)} color={result.oos_hit_rate > 0.6 ? 'green' : 'amber'} />
            <MetricCard index={2} label="OOS IC-IR" value={fmt4(result.oos_ic_ir)} color={result.oos_ic_ir > 0.5 ? 'green' : 'amber'} />
            <MetricCard index={3} label="Overfitting Ratio" value={result.overfitting_ratio != null ? result.overfitting_ratio.toFixed(3) : '—'} changeLabel="IS/OOS, <1.5 = good" color={result.overfitting_ratio < 1.5 ? 'green' : result.overfitting_ratio < 2 ? 'amber' : 'red'} />
            <MetricCard index={4} label="Robustness Grade" value={result.robustness_grade || '—'} changeLabel={result.robustness_label} color={result.robustness_grade === 'A' ? 'green' : result.robustness_grade === 'B' ? 'blue' : 'amber'} />
          </div>

          {result.steps && result.steps.length > 0 && (
            <Panel title={`Walk-Forward Steps (${result.n_steps} steps · ${result.n_periods} total periods)`} bodyFlush className="animate-fade-in">
              <div className="overflow-x-auto">
                <table className="matrix-table" aria-label="Walk-forward steps">
                  <caption className="sr-only">Walk-forward steps with in-sample and out-of-sample information coefficient</caption>
                  <thead>
                    <tr>
                      {['Step', 'IS IC', 'OOS IC', 'OOS Hit Rate', 'Overfitting', 'Avg Funds'].map((h, i) => (
                        <th key={h} scope="col" style={{ textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.steps.map((s, i) => (
                      <tr key={i}>
                        <td className="num text-[#8A9CB5]">{s.step}</td>
                        <td className="num text-right text-[#94A3B8]">{fmt4(s.is_ic)}</td>
                        <td className="num text-right" style={{ color: s.oos_ic > 0 ? theme.positive.base : theme.negative.base }}>{fmt4(s.oos_ic)}</td>
                        <td className="num text-right text-[#94A3B8]">{fmtPct1(s.oos_hit_rate)}</td>
                        <td className="num text-right" style={{ color: s.overfitting_ratio < 1.5 ? theme.positive.base : theme.warning.base }}>{s.overfitting_ratio?.toFixed(3) ?? '—'}</td>
                        <td className="num text-right text-[#8A9CB5]">{s.n_funds_avg?.toFixed(0) ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

// ── TAB: Regime Backtest ───────────────────────────────────────────────────
function RegimeBacktest() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', benchmark_code: 'NIFTY500', years: 5 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/regime', { ...form, years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  const REGIME_COLOR = { BULL: theme.positive.base, BEAR: theme.negative.base, SIDEWAYS: theme.warning.base, RECOVERY: theme.positive.light }

  return (
    <div>
      <Panel title="Regime Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Benchmark">
            <Select value={form.benchmark_code} onChange={e => setForm(f => ({ ...f, benchmark_code: e.target.value }))}>
              {BENCHMARKS.map(b => <option key={b} value={b}>{b}</option>)}
            </Select>
          </Field>
          <Field label="Years">
            <NumberInput value={form.years} min={1} max={10} onChange={e => setForm(f => ({ ...f, years: e.target.value }))} />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Running…' : 'Run Regime Backtest'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && result.per_regime && (
        <>
          {result.best_regime && (
            <Panel className="animate-fade-in mb-3">
              <div className="flex items-center gap-6">
                <div>
                  <div className="label-md">Best Regime</div>
                  <div className="mt-0.5 font-bold" style={{ color: theme.positive.base }}>{result.best_regime}</div>
                </div>
                <div>
                  <div className="label-md">Total Rebalances</div>
                  <div className="val-md mt-0.5">{result.n_rebalances}</div>
                </div>
              </div>
            </Panel>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Object.entries(result.per_regime)
              .filter(([, s]) => s.n_periods > 0)
              .map(([regime, stats]) => {
                const color = REGIME_COLOR[regime.split('_')[0]] || theme.text.muted
                return (
                  <Panel key={regime} className="animate-fade-in">
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-[0.85rem] font-bold" style={{ color }}>{regime}</span>
                      <span className="text-[0.7rem] text-[#8A9CB5]">{stats.n_periods} periods</span>
                    </div>
                    <div className="flex flex-col gap-1.5 text-[0.8rem]">
                      <div className="flex justify-between">
                        <span className="text-[#8A9CB5]">Mean IC</span>
                        <span className="num" style={{ color: stats.mean_ic > 0 ? theme.positive.base : theme.negative.base }}>{fmt4(stats.mean_ic)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#8A9CB5]">Hit Rate</span>
                        <span className="num text-[#E5E7EB]">{fmtPct1(stats.mean_hit_rate)}</span>
                      </div>
                      {stats.mean_strategy_return_pct != null && (
                        <div className="flex justify-between">
                          <span className="text-[#8A9CB5]">Strategy Return</span>
                          <span className="num" style={{ color: stats.mean_strategy_return_pct > 0 ? theme.positive.base : theme.negative.base }}>{stats.mean_strategy_return_pct?.toFixed(1)}%</span>
                        </div>
                      )}
                      {stats.mean_active_return_pct != null && (
                        <div className="flex justify-between">
                          <span className="text-[#8A9CB5]">Active Return</span>
                          <span className="num" style={{ color: stats.mean_active_return_pct > 0 ? theme.positive.light : theme.negative.base }}>{stats.mean_active_return_pct?.toFixed(2)}%</span>
                        </div>
                      )}
                    </div>
                  </Panel>
                )
              })}
          </div>
        </>
      )}
    </div>
  )
}

// ── TAB: Lookback Optimizer ────────────────────────────────────────────────
function LookbackOptimizer() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', benchmark_code: 'NIFTY500', rebalance_freq: 'quarterly', top_n: 5, years: 5 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/lookback-optimize', { ...form, top_n: Number(form.top_n), years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  return (
    <div>
      <Panel title="Lookback Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Benchmark">
            <Select value={form.benchmark_code} onChange={e => setForm(f => ({ ...f, benchmark_code: e.target.value }))}>
              {BENCHMARKS.map(b => <option key={b} value={b}>{b}</option>)}
            </Select>
          </Field>
          <Field label="Rebalance Freq">
            <Select value={form.rebalance_freq} onChange={e => setForm(f => ({ ...f, rebalance_freq: e.target.value }))}>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </Select>
          </Field>
          <Field label="Top N">
            <NumberInput value={form.top_n} min={1} max={20} onChange={e => setForm(f => ({ ...f, top_n: e.target.value }))} />
          </Field>
          <Field label="Years">
            <NumberInput value={form.years} min={2} max={10} onChange={e => setForm(f => ({ ...f, years: e.target.value }))} />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Optimising…' : 'Find Optimal Lookback'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && (
        <>
          {result.optimal_lookback && (
            <Panel className="animate-fade-in mb-4">
              <div className="flex flex-wrap items-center gap-8">
                <div>
                  <div className="label-md">Optimal Lookback</div>
                  <div className="val-lg mt-1" style={{ fontSize: '1.4rem', color: theme.positive.base }}>{result.optimal_lookback.label}</div>
                  <div className="text-[0.75rem] text-[#8A9CB5]">{result.optimal_lookback.lookback_days} trading days</div>
                </div>
                <div className="flex-1 text-[0.85rem] italic text-[#94A3B8]">{result.interpretation}</div>
              </div>
            </Panel>
          )}

          {result.windows && result.windows.length > 0 && (
            <Panel title="Lookback Window Comparison" bodyFlush className="animate-fade-in">
              <div className="overflow-x-auto">
                <table className="matrix-table" aria-label="Lookback window comparison">
                  <caption className="sr-only">Lookback window comparison</caption>
                  <thead>
                    <tr>
                      {['Window', 'IC', 'IC-IR', 'Hit Rate', 't-stat', 'p-value', 'Sig 5%', 'Sharpe'].map((h, i) => (
                        <th key={h} scope="col" style={{ textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.windows.map((w, i) => {
                      const isOptimal = result.optimal_lookback && w.label === result.optimal_lookback.label
                      return (
                        <tr key={i} style={{ background: isOptimal ? theme.positive.bgSoft : 'transparent' }}>
                          <td className="num font-semibold" style={{ color: isOptimal ? theme.positive.base : theme.text.muted }}>{w.label} {isOptimal ? '★' : ''}</td>
                          <td className="num text-right" style={{ color: w.mean_ic > 0 ? theme.positive.base : theme.negative.base }}>{fmt4(w.mean_ic)}</td>
                          <td className="num text-right" style={{ color: w.ic_ir > 0.5 ? theme.positive.light : theme.warning.base }}>{fmt4(w.ic_ir)}</td>
                          <td className="num text-right text-[#94A3B8]">{fmtPct1(w.mean_hit_rate)}</td>
                          <td className="num text-right text-[#94A3B8]">{w.ic_t_stat?.toFixed(3) ?? '—'}</td>
                          <td className="num text-right text-[#94A3B8]">{w.ic_p_value?.toFixed(3) ?? '—'}</td>
                          <td className="text-right">
                            <span style={{ color: w.ic_significant_5pct ? theme.positive.base : theme.text.muted, fontSize: '0.72rem' }}>{w.ic_significant_5pct ? '✓' : '✗'}</span>
                          </td>
                          <td className="num text-right text-[#94A3B8]">{w.strategy_sharpe?.toFixed(4) ?? '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

// ── TAB: Momentum Analysis ─────────────────────────────────────────────────
function MomentumAnalysis() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', lookback_days: 252, skip_days: 21, years: 2 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/momentum', { ...form, lookback_days: Number(form.lookback_days), skip_days: Number(form.skip_days), years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  const SIGNAL_COLOR = { strong_buy: theme.positive.light, buy: theme.positive.base, neutral: theme.warning.base, avoid: theme.negative.base, strong_avoid: theme.negative.base }
  const SIGNAL_VARIANT = { strong_buy: 'green', buy: 'green', neutral: 'amber', avoid: 'red', strong_avoid: 'red' }
  const fmtMom = (v) => v != null ? `${Number(v).toFixed(2)}%` : '—'
  const fundsByCode = Object.fromEntries((result?.funds || []).map(f => [f.scheme_code, f]))

  return (
    <div>
      <Panel title="Momentum Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          {[
            { key: 'lookback_days', label: 'Lookback (days)', min: 60, max: 756 },
            { key: 'skip_days', label: 'Skip (days)', min: 0, max: 63 },
            { key: 'years', label: 'NAV Years', min: 1, max: 5 },
          ].map(({ key, label, min, max }) => (
            <Field key={key} label={label}>
              <NumberInput value={form[key]} min={min} max={max} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} />
            </Field>
          ))}
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Computing…' : 'Compute Momentum'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && (
        <>
          <Panel className="animate-fade-in mb-4">
            <div className="flex flex-wrap items-center gap-8">
              <div>
                <div className="label-md">Category Signal</div>
                <div className="mt-0.5 text-[1.25rem] font-bold uppercase" style={{ color: SIGNAL_COLOR[result.category_signal] || theme.text.muted }}>
                  {result.category_signal?.replace(/_/g, ' ')}
                </div>
              </div>
              <div>
                <div className="label-md">Mean Momentum</div>
                <div className="val-md mt-0.5">{fmtMom(result.mean_momentum_pct)}</div>
              </div>
              <div>
                <div className="label-md">Dispersion</div>
                <div className="val-md mt-0.5">{fmtMom(result.momentum_dispersion_pct)}</div>
              </div>
              <div>
                <div className="label-md">As of</div>
                <div className="val-sm mt-0.5">{result.as_of_date}</div>
              </div>
            </div>
          </Panel>

          {result.top_momentum_funds && result.top_momentum_funds.length > 0 && (
            <Panel title="Top Momentum Funds" className="animate-fade-in">
              <div className="flex flex-col">
                {result.top_momentum_funds.slice(0, 8).map((code, i) => {
                  const f = fundsByCode[code] || { scheme_code: code }
                  const signalKey = (f.signal || '').toLowerCase()
                  return (
                    <div key={i} className="flex items-center justify-between border-b border-[rgba(255,255,255,0.04)] py-1.5">
                      <div className="flex-1 truncate text-[0.8rem] text-[#94A3B8]">{f.scheme_code}</div>
                      <div className="num ml-3 min-w-[60px] text-right text-[0.85rem]" style={{ color: (f.momentum_return_pct ?? 0) > 0 ? theme.positive.base : theme.negative.base }}>{fmtMom(f.momentum_return_pct)}</div>
                      <div className="ml-2 min-w-[70px] text-center">
                        <Badge variant={SIGNAL_VARIANT[signalKey] || 'default'}>{f.signal?.replace(/_/g, ' ')}</Badge>
                      </div>
                    </div>
                  )
                })}
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

// ── TAB: Factor IC ─────────────────────────────────────────────────────────
function FactorIC() {
  const [form, setForm] = useState({ category: 'Equity Scheme - Flexi Cap Fund', benchmark_code: 'NIFTY500', rebalance_freq: 'quarterly', years: 5 })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.post('/backtest/factor-ic', { ...form, years: Number(form.years) })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    finally { setLoading(false) }
  }

  const icColor = (v) => v > 0.1 ? theme.positive.base : v > 0 ? theme.positive.light : theme.negative.base
  const icIrColor = (v) => v > 0.7 ? theme.positive.light : v > 0.4 ? theme.warning.base : theme.negative.base

  const propWeights = result ? (() => {
    const ranking = result.factor_ranking || []
    const positiveSum = ranking.reduce((s, f) => s + Math.max(0, f.ic_ir), 0)
    if (positiveSum === 0) return {}
    return Object.fromEntries(ranking.map(f => [f.factor, Math.max(0, f.ic_ir) / positiveSum]))
  })() : {}

  return (
    <div>
      <Panel title="Factor IC Configuration" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <Field label="SEBI Category">
            <Select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Benchmark">
            <Select value={form.benchmark_code} onChange={e => setForm(f => ({ ...f, benchmark_code: e.target.value }))}>
              {BENCHMARKS.map(b => <option key={b} value={b}>{b}</option>)}
            </Select>
          </Field>
          <Field label="Rebalance Freq">
            <Select value={form.rebalance_freq} onChange={e => setForm(f => ({ ...f, rebalance_freq: e.target.value }))}>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </Select>
          </Field>
          <Field label="NAV Years">
            <NumberInput value={form.years} min={2} max={10} onChange={e => setForm(f => ({ ...f, years: e.target.value }))} />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" size="md" className="w-full" onClick={run} disabled={loading}>
              {loading ? 'Computing…' : 'Analyse Factors'}
            </Button>
          </div>
        </div>
      </Panel>

      {error && <ErrorBox error={error} />}

      {result && result.factor_ranking && (
        <>
          <Panel className="animate-fade-in mb-4">
            <p className="m-0 text-[0.8rem] leading-relaxed text-[#94A3B8]">
              <strong className="text-[#E5E7EB]">IC-IR Proportional Weights</strong> — optimal allocation if weights were proportional to each factor's IC-IR (signal-to-noise).
              Highlighted rows have current weight below the IC-IR-proportional recommendation.
            </p>
          </Panel>
          <Panel bodyFlush className="animate-fade-in">
            <div className="overflow-x-auto">
              <table className="matrix-table" aria-label="Factor ranking with IC-IR proportional weights">
                <caption className="sr-only">Factor ranking with IC-IR proportional weights</caption>
                <thead>
                  <tr>
                    {['Rank', 'Factor', 'IC (adj)', 'IC-IR', 'Hit Rate', 'Periods', 'Current Wt', 'IC-IR Prop Wt', 'Delta'].map((h) => (
                      <th key={h} scope="col" style={{ textAlign: h === 'Factor' ? 'left' : 'right', whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.factor_ranking.map((f) => {
                    const currWt = result.current_weights?.[f.factor] ?? null
                    const propWt = propWeights[f.factor] ?? 0
                    const delta = currWt != null ? propWt - currWt : null
                    const underweighted = delta != null && delta > 0.02
                    return (
                      <tr key={f.factor} style={{ background: underweighted ? theme.positive.bgSoft : 'transparent' }}>
                        <td className="num text-right text-[#8A9CB5]">{f.rank}</td>
                        <td style={{ color: underweighted ? theme.positive.light : theme.text.secondary, fontWeight: underweighted ? 600 : 400 }}>{f.factor}</td>
                        <td className="num text-right font-semibold" style={{ color: icColor(f.mean_ic) }}>{fmt4(f.mean_ic)}</td>
                        <td className="num text-right" style={{ color: icIrColor(f.ic_ir) }}>{fmt4(f.ic_ir)}</td>
                        <td className="num text-right text-[#94A3B8]">{fmtPct1(f.hit_rate)}</td>
                        <td className="num text-right text-[#8A9CB5]">{f.n_periods}</td>
                        <td className="num text-right text-[#94A3B8]">{currWt != null ? fmtPct1(currWt) : '—'}</td>
                        <td className="num text-right" style={{ color: theme.accent.light }}>{fmtPct1(propWt)}</td>
                        <td className="num text-right" style={{ color: delta == null ? theme.text.muted : delta > 0.02 ? theme.positive.light : delta < -0.02 ? theme.negative.base : theme.text.muted }}>
                          {delta != null ? `${delta > 0 ? '+' : ''}${(delta * 100).toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  )
}

// ── Rebalance Guidance tab ─────────────────────────────────────────────────
function RebalanceGuide() {
  const [category, setCategory] = useState('Large Cap Fund')
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    setLoading(true); setError(null)
    try {
      const r = await api.get('/backtest/rebalance-guidance', { params: { category } })
      setResult(r.data)
    } catch (e) { setError(isPitGate(e) ? PIT_MESSAGE : userMessage(e, e.message)) }
    setLoading(false)
  }

  const GUIDE_CATS = [
    'Large Cap Fund', 'Mid Cap Fund', 'Small Cap Fund', 'Flexi Cap Fund',
    'Multi Cap Fund', 'Large & Mid Cap Fund', 'ELSS',
    'Debt Scheme - Liquid Fund', 'Debt Scheme - Short Duration',
    'Conservative Hybrid Fund', 'Aggressive Hybrid Fund',
  ]

  return (
    <div className="flex flex-col gap-4">
      <Panel title="IC Decay Rebalancing Guidance" className="animate-fade-in">
        <p className="m-0 mb-4 text-[0.85rem] text-[#94A3B8]">
          Based on EXP-009: alpha IC analysis across 5Y/monthly horizons shows 1M IC≈0 (noise), 1Y IC=0.28-0.36 (strong signal).
          Annual rebalancing is empirically optimal.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <select className="input-glass cursor-pointer max-w-[280px]" value={category} onChange={e => setCategory(e.target.value)}>
            {GUIDE_CATS.map(c => <option key={c}>{c}</option>)}
          </select>
          <Button variant="primary" size="md" onClick={run} disabled={loading}>
            {loading ? <Loader size={15} label="Loading…" /> : 'Get Guidance'}
          </Button>
        </div>
        {error && <div className="mt-3"><ErrorBox error={error} /></div>}
      </Panel>

      {result && (
        <Panel className="animate-fade-in">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h3 className="m-0 text-[1rem] font-semibold text-[#E5E7EB]">{result.category}</h3>
              <span className="text-[0.75rem] uppercase tracking-wide text-[#94A3B8]">{result.scoring_model}</span>
            </div>
            <div className="text-right">
              <div className="val-lg" style={{ fontSize: '1.6rem', color: theme.accent.light }}>{result.recommended_months}M</div>
              <div className="text-[0.75rem] text-[#94A3B8]">recommended review</div>
            </div>
          </div>

          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: 'Min Review', value: result.min_review_months + ' months', note: 'earliest trigger' },
              { label: 'Monthly IC', value: result.monthly_ic != null ? result.monthly_ic.toFixed(4) : '—', note: '1M signal (noise level)' },
              { label: 'Annual IC', value: result.annual_ic != null ? result.annual_ic.toFixed(4) : '—', note: '1Y signal (strength)' },
              { label: 'Category Type', value: result.scoring_model.replace(/_/g, ' '), note: 'weight model used' },
            ].map(m => (
              <div key={m.label} className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-3">
                <div className="label-md mb-1">{m.label}</div>
                <div className="val-md">{m.value}</div>
                <div className="mt-0.5 text-[0.7rem] text-[#8A9CB5]">{m.note}</div>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-3.5 text-[0.85rem] leading-relaxed text-[#94A3B8]">
            <strong className="text-[#E5E7EB]">Recommendation:</strong> {result.guidance}
          </div>

          <div className="mt-4 text-[0.75rem] text-[#8A9CB5]">
            <strong className="text-[#94A3B8]">Source:</strong> EXP-009 — IC Decay per-category analysis (5Y, monthly cadence, category-specific weights).
            IC values are Spearman rank correlation between composite score and forward NAV returns.
          </div>
        </Panel>
      )}
    </div>
  )
}

// ── Main page ──────────────────────────────────────────────────────────────
const TABS = [
  { id: 'run', label: 'Score Backtest' },
  { id: 'ic_decay', label: 'IC Decay' },
  { id: 'walk_forward', label: 'Walk-Forward' },
  { id: 'regime', label: 'Regime Analysis' },
  { id: 'lookback', label: 'Lookback Optimizer' },
  { id: 'momentum', label: 'Momentum' },
  { id: 'factor_ic', label: 'Factor IC' },
  { id: 'rebalance_guide', label: 'Rebalance Guide' },
]

export default function Backtest() {
  const [activeTab, setActiveTab] = useState('run')

  return (
    <Layout>
      <div>
        <PageHeader
          title="Quantitative Backtest Lab"
          subtitle="IC/IC-IR signal quality · Alpha decay analysis · Walk-forward OOS validation · Regime-conditional performance"
        />

        {/* Tab bar */}
        <div className="tabs flex-wrap" role="tablist" aria-label="Backtest sections">
          {TABS.map(t => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-controls={`panel-${t.id}`}
              aria-selected={activeTab === t.id}
              className={`tab-btn ${activeTab === t.id ? 'active' : ''}`}
              onClick={() => setActiveTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* UX-032: every panel stays mounted and only the inactive ones are hidden, so switching
            tabs no longer throws away the inputs and results of the other seven. None of these
            fetches on mount — each runs only when its own button is pressed — so there is no cost
            to keeping them alive. */}
        <div role="tabpanel" id="panel-run" aria-labelledby="tab-run" tabIndex={0} hidden={activeTab !== 'run'}><RunBacktest /></div>
        <div role="tabpanel" id="panel-ic_decay" aria-labelledby="tab-ic_decay" tabIndex={0} hidden={activeTab !== 'ic_decay'}><ICDecay /></div>
        <div role="tabpanel" id="panel-walk_forward" aria-labelledby="tab-walk_forward" tabIndex={0} hidden={activeTab !== 'walk_forward'}><WalkForward /></div>
        <div role="tabpanel" id="panel-regime" aria-labelledby="tab-regime" tabIndex={0} hidden={activeTab !== 'regime'}><RegimeBacktest /></div>
        <div role="tabpanel" id="panel-lookback" aria-labelledby="tab-lookback" tabIndex={0} hidden={activeTab !== 'lookback'}><LookbackOptimizer /></div>
        <div role="tabpanel" id="panel-momentum" aria-labelledby="tab-momentum" tabIndex={0} hidden={activeTab !== 'momentum'}><MomentumAnalysis /></div>
        <div role="tabpanel" id="panel-factor_ic" aria-labelledby="tab-factor_ic" tabIndex={0} hidden={activeTab !== 'factor_ic'}><FactorIC /></div>
        <div role="tabpanel" id="panel-rebalance_guide" aria-labelledby="tab-rebalance_guide" tabIndex={0} hidden={activeTab !== 'rebalance_guide'}><RebalanceGuide /></div>

        <p className="mt-8 text-center text-[0.7rem] text-[#8A9CB5]">
          Past backtest performance does not guarantee future results. IC is Spearman rank correlation between composite score and forward returns.
        </p>
      </div>
    </Layout>
  )
}
