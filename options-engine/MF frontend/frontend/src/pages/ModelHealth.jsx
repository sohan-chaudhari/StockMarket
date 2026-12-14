import { useState, useEffect } from 'react'
import Layout from '../components/Layout'
import { Panel, Button, Badge, MetricCard, EmptyState } from '../components/ui'
import { theme } from '../lib/theme'
import api from '../api/client'
import userMessage from '../lib/apiError'

const SEVERITY_VARIANT = {
  NONE: 'green',
  MILD: 'amber',
  MODERATE: 'amber',
  SEVERE: 'red',
  UNKNOWN: 'default',
}

const SEVERITY_LABEL = {
  NONE: 'No Drift',
  MILD: 'Mild Drift',
  MODERATE: 'Moderate Drift',
  SEVERE: 'Severe Drift — Retrain Triggered',
  UNKNOWN: 'Unknown',
}

const fmt4 = (v) => (v == null ? '—' : Number(v).toFixed(4))
const fmtPct = (v) => (v == null ? '—' : (Number(v) * 100).toFixed(1) + '%')
const fmtTs = (ts) => {
  if (!ts) return '—'
  try { return new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) }
  catch { return ts }
}

function DriftBadge({ severity }) {
  return (
    <Badge variant={SEVERITY_VARIANT[severity] || 'default'} size="md">
      {SEVERITY_LABEL[severity] || severity}
    </Badge>
  )
}

export default function ModelHealth() {
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [modelState, setModelState] = useState(null)
  const [error, setError] = useState(null)

  // UX-004: opening the page must not run anything. This used to POST /funds/self-improvement-run on
  // mount, which executes the whole validation loop — and can trigger a retrain — on every page
  // view. It now reads the *persisted* model state (a GET); the run stays behind the buttons.
  useEffect(() => {
    let alive = true
    api.get('/funds/model-status')
      .then((res) => { if (alive) setModelState(res.data) })
      .catch(() => { if (alive) setModelState(null) })
    return () => { alive = false }
  }, [])

  const handleRun = async (force) => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.post('/funds/self-improvement-run', { force_retrain: force })
      setResult(res.data)
    } catch (e) {
      setError(userMessage(e, e.message))
    } finally {
      setLoading(false)
    }
  }

  const current = result || {}
  const severity = current.drift_severity || 'UNKNOWN'
  const isSkipped = current.status === 'skipped'
  const drift = current.drift_detail || null
  const latestDriftPeriod = drift?.period_reports?.length
    ? drift.period_reports[drift.period_reports.length - 1]
    : null

  const persistedModels = modelState?.models || []

  return (
    <Layout>
      <div>
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="m-0 text-[1.4rem] font-semibold text-[#E5E7EB]">Model Health & Self-Improvement</h1>
            <p className="m-0 mt-1 text-[0.85rem] text-[#94A3B8]">
              IC/IC-IR validation · Drift monitoring (Grinold-Kahn) · Auto-retrain on SEVERE drift
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button variant="ghost" size="md" onClick={() => handleRun(false)} disabled={loading}>
              {loading ? 'Running…' : 'Run Validation'}
            </Button>
            <Button variant="primary" size="md" onClick={() => handleRun(true)} disabled={loading}>
              Force Retrain
            </Button>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-[rgba(232,145,145,0.25)] bg-[rgba(232,145,145,0.08)] px-3 py-2.5 text-[0.85rem] text-[#E89191]">
            Error: {error}
          </div>
        )}

        {!result ? (
          <Panel title="Model state" subtitle="Persisted ML model state — read-only until you run a check">
            {persistedModels.length > 0 ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                {[
                  ['Model', persistedModels[0].model_name || '—'],
                  ['Version', persistedModels[0].model_version || '—'],
                  ['Quality', persistedModels[0].model_quality || '—'],
                  ['Observations', persistedModels[0].n_observations ?? '—'],
                  ['OOS IC', fmt4(persistedModels[0].oos_ic)],
                  ['Last trained', persistedModels[0].trained_at ? fmtTs(persistedModels[0].trained_at) : '—'],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-[rgba(255,255,255,0.06)] px-3 py-2.5">
                    <div className="text-[0.75rem] text-[#94A3B8]">{label}</div>
                    <div className="val-md mt-0.5">{value}</div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                title="No persisted model state"
                reason="No trained model has been recorded yet."
                hint="Run Validation to compute and record it."
              />
            )}
            <p className="mt-3 text-[0.8rem] text-[#94A3B8]">
              Opening this page runs nothing. Validation and drift monitoring run only when you press{' '}
              <strong>Run Validation</strong>.
            </p>
          </Panel>
        ) : isSkipped ? (
          <Panel className="animate-fade-in">
            <EmptyState
              title="Validation skipped"
              reason={`${current.reason || 'insufficient data'} (n=${current.n_obs || 0} observations)`}
            />
          </Panel>
        ) : (
          <div className="flex flex-col gap-4">
            {/* Status row */}
            <div className="flex flex-wrap items-center gap-4">
              <DriftBadge severity={severity} />
              {current.retrain_triggered && (
                <span className="text-[0.85rem] font-semibold" style={{ color: theme.negative.base }}>
                  ⚡ Ensemble retrain triggered
                </span>
              )}
              {current.timestamp && (
                <span className="text-[0.8rem] text-[#94A3B8]">Last run: {fmtTs(current.timestamp)}</span>
              )}
            </div>

            {/* Metric cards */}
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <MetricCard
                index={0}
                label="IC Mean"
                value={fmt4(current.ic_mean)}
                changeLabel="Spearman rank correlation"
                color={current.ic_mean > 0.05 ? 'green' : current.ic_mean > 0 ? 'amber' : 'red'}
              />
              <MetricCard
                index={1}
                label="IC-IR"
                value={fmt4(current.ic_ir)}
                changeLabel="IC mean / IC std"
                color={current.ic_ir > 0.5 ? 'green' : current.ic_ir > 0.25 ? 'amber' : 'default'}
              />
              <MetricCard
                index={2}
                label="Hit Rate"
                value={fmtPct(current.hit_rate)}
                changeLabel="% periods model is correct"
                color={current.hit_rate > 0.55 ? 'green' : current.hit_rate > 0.5 ? 'amber' : 'red'}
              />
              <MetricCard
                index={3}
                label="Periods Validated"
                value={current.n_periods_validated ?? '—'}
                changeLabel={`${current.n_observations ?? '—'} fund-period observations`}
              />
            </div>

            {/* Drift detail */}
            {drift && (
              <Panel title="Drift Monitor Detail" className="animate-fade-in">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  {[
                    ['Model', drift.model_name || '—'],
                    ['Rolling IC Mean', fmt4(drift.latest_rolling_ic)],
                    ['Baseline IC Mean', fmt4(drift.baseline_ic_mean)],
                    ['IC Z-Score', fmt4(latestDriftPeriod?.ic_z_score)],
                    ['IC Trend Slope', fmt4(drift.ic_trend_slope)],
                    ['Periods in Drift', drift.n_periods_in_drift ?? '—'],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-lg border border-[rgba(255,255,255,0.06)] px-3 py-2.5">
                      <div className="text-[0.75rem] text-[#94A3B8]">{label}</div>
                      <div className="val-md mt-0.5">{value}</div>
                    </div>
                  ))}
                </div>
                {drift.recommendation && (
                  <div className="mt-3 rounded-lg bg-[rgba(255,255,255,0.02)] px-4 py-2.5 text-[0.85rem] text-[#94A3B8]">
                    <strong className="text-[#E5E7EB]">Recommendation:</strong> {drift.recommendation}
                  </div>
                )}
              </Panel>
            )}

            {/* Architecture reference */}
            <Panel title="Self-Improvement Pipeline" className="animate-fade-in">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {[
                  ['1. Model Validation', 'Spearman IC between composite score and 252d forward returns. IC > 0.05 meaningful. IC-IR > 0.5 good.'],
                  ['2. Drift Monitoring', 'Rolling 6-period IC vs stable baseline. MODERATE → review. SEVERE → auto-retrain.'],
                  ['3. Auto-Retrain Trigger', 'SEVERE/MODERATE drift → `retrain_ensemble_model(force=True)` dispatched to Celery.'],
                  ['4. Beat Schedule', 'Daily 00:30 IST (19:00 UTC). Runs after nightly ensemble retrain (23:00 IST).'],
                ].map(([title, desc]) => (
                  <div key={title} className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-3">
                    <div className="mb-1 font-semibold text-[#E5E7EB]">{title}</div>
                    <div className="text-[0.8rem] text-[#94A3B8]">{desc}</div>
                  </div>
                ))}
              </div>
            </Panel>
          </div>
        )}
      </div>
    </Layout>
  )
}
