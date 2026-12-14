import { useState, useEffect, useCallback } from 'react'
import Layout from '../components/Layout'
import { Panel, Button, MetricCard, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import { theme } from '../lib/theme'
import api from '../api/client'

const QUALITY_COLOR = {
  EXCELLENT: theme.positive.base,
  GOOD: theme.positive.light,
  FAIR: theme.warning.base,
  WEAK: theme.negative.base,
  NO_SIGNAL: theme.text.muted,
  UNTRAINED: theme.text.muted,
}

const LAYER_LABEL = {
  base: 'Base (Composite)',
  regime: 'Regime-Conditioned',
  manager_quality: 'Manager Quality',
  ml_reweight: 'ML Reweight',
  esg: 'ESG Factor',
}

const fmt4 = (v) => (v == null ? '—' : Number(v).toFixed(4))
const fmtPct = (v) => (v == null ? '—' : (Number(v) * 100).toFixed(1) + '%')

function QualityRing({ quality }) {
  const color = QUALITY_COLOR[quality] || theme.text.muted
  const r = 44
  const circ = 2 * Math.PI * r
  const qualityPct = { EXCELLENT: 1.0, GOOD: 0.75, FAIR: 0.5, WEAK: 0.25, NO_SIGNAL: 0.05, UNTRAINED: 0 }
  const fill = (qualityPct[quality] || 0) * circ
  return (
    <div className="flex flex-col items-center gap-2">
      <svg
        width={110}
        height={110}
        viewBox="0 0 110 110"
        role="img"
        aria-label={`Model quality ${quality || 'unknown'} (${Math.round(fill / circ * 100)}% of the ring)`}
      >
        <circle cx={55} cy={55} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={10} />
        <circle
          cx={55} cy={55} r={r} fill="none"
          stroke={color} strokeWidth={10}
          strokeDasharray={`${fill} ${circ}`}
          strokeLinecap="round"
          transform="rotate(-90 55 55)"
          style={{ transition: 'stroke-dasharray 0.8s ease' }}
        />
        <text x={55} y={60} textAnchor="middle" fontSize={13} fontWeight={700} fill={color}>
          {quality || 'N/A'}
        </text>
      </svg>
      <span className="text-[0.75rem] text-[#94A3B8]">Model Quality</span>
    </div>
  )
}

function WeightsBar({ weights }) {
  if (!weights || Object.keys(weights).length === 0) {
    return <p className="m-0 text-[0.85rem] text-[#94A3B8]">No weights — model untrained</p>
  }
  const layers = Object.entries(weights).sort((a, b) => b[1] - a[1])
  const max = Math.max(...layers.map(([, v]) => v), 0.001)
  return (
    <div className="flex flex-col gap-2">
      {layers.map(([layer, weight]) => (
        <div key={layer} className="flex items-center gap-3">
          <div className="w-[140px] shrink-0 text-right text-[0.8rem] text-[#94A3B8]">
            {LAYER_LABEL[layer] || layer}
          </div>
          <div className="h-[18px] flex-1 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
            <div
              className="h-full rounded transition-all duration-500"
              style={{ width: `${(weight / max) * 100}%`, background: theme.gradient.accent }}
            />
          </div>
          <div className="w-12 text-right val-sm text-[#E5E7EB]">{(weight * 100).toFixed(1)}%</div>
        </div>
      ))}
    </div>
  )
}

function ICStatsTable({ layerStats }) {
  if (!layerStats || Object.keys(layerStats).length === 0) return null
  return (
    <div className="overflow-x-auto">
      <table className="matrix-table" aria-label="Layer IC statistics">
        <caption className="sr-only">Information-coefficient statistics by layer</caption>
        <thead>
          <tr>
            {['Layer', 'IC Mean', 'IC Std', 'IC-IR', 'N Obs', 'p-value', 'Significant'].map((h, i) => (
              <th key={h} scope="col" style={{ textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Object.entries(layerStats).map(([layer, s]) => (
            <tr key={layer}>
              <td>{LAYER_LABEL[layer] || layer}</td>
              <td className="num text-right" style={{ color: s.ic_mean > 0 ? theme.positive.base : theme.negative.base }}>
                {fmt4(s.ic_mean)}
              </td>
              <td className="num text-right text-[#94A3B8]">{fmt4(s.ic_std)}</td>
              <td className="num text-right" style={{ color: s.ic_ir > 0.5 ? theme.positive.light : theme.text.primary }}>
                {fmt4(s.ic_ir)}
              </td>
              <td className="num text-right text-[#94A3B8]">{s.n_obs ?? '—'}</td>
              <td className="num text-right text-[#94A3B8]">{fmt4(s.p_value)}</td>
              <td className="text-right">
                <span style={{ color: s.is_significant ? theme.positive.light : theme.negative.base, fontSize: '0.75rem' }}>
                  {s.is_significant ? 'YES' : 'NO'}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function EnsembleModel() {
  const [status, setStatus] = useState(null)
  const [trainResult, setTrainResult] = useState(null)
  const [loading, setLoading] = useState(true)
  const [training, setTraining] = useState(false)
  const [error, setError] = useState(null)
  const [trainError, setTrainError] = useState(null)

  const fetchStatus = useCallback(async () => {
    // UX-004: read the model's status; do NOT score a fund with a dummy id to obtain it. The old
    // POST /funds/ensemble-score-v2 with `fund_id: 'status_check'` ran the scoring path on every
    // page view purely to read metadata. This GET loads the persisted model and returns the same
    // metadata without executing anything.
    try {
      const res = await api.get('/funds/ensemble-status')
      setStatus(res.data)
    } catch (e) {
      setError(userMessage(e, e.message))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchStatus() }, [fetchStatus])

  const handleTrain = async () => {
    setTraining(true)
    setTrainError(null)
    try {
      const res = await api.post('/funds/ensemble-train', { force_retrain: true })
      setTrainResult(res.data)
      await fetchStatus()
    } catch (e) {
      setTrainError(userMessage(e, e.message))
    } finally {
      setTraining(false)
    }
  }

  const meta = status || {}
  const wf = trainResult?.walk_forward || {}
  const layerStats = trainResult?.layer_ic_stats || {}
  const trainWeights = trainResult?.final_weights || {}

  if (loading) {
    return <PageSkeleton label="Loading ensemble model…" lines={6} />
  }

  return (
    <Layout>
      <div>
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="m-0 text-[1.4rem] font-semibold text-[#E5E7EB]">Ensemble Model V2</h1>
            <p className="m-0 mt-1 text-[0.85rem] text-[#94A3B8]">
              IC-IR Proportional (Grinold-Kahn) + Ridge Regression Meta-Learner · Walk-Forward Validated
            </p>
          </div>
          <Button variant="primary" size="md" onClick={handleTrain} disabled={training}>
            {training ? 'Training…' : 'Retrain Model'}
          </Button>
        </div>

        {trainError && (
          <div className="mb-4 rounded-lg border border-[rgba(232,145,145,0.25)] bg-[rgba(232,145,145,0.08)] px-3 py-2.5 text-[0.85rem] text-[#E89191]">
            Train error: {trainError}
          </div>
        )}

        {error ? (
          <Panel className="animate-fade-in">
            <EmptyState title="Model status unavailable" reason={error} />
          </Panel>
        ) : (
          <div className="flex flex-col gap-4">
            {/* Top stats row */}
            <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-[auto_1fr_1fr_1fr]">
              <Panel className="animate-fade-in flex items-center justify-center">
                <QualityRing quality={meta.model_quality} />
              </Panel>
              <MetricCard index={1} label="Model Version" value={meta.model_version || '—'} color="blue" />
              <MetricCard index={2} label="Trained" value={meta.model_trained ? 'YES' : 'NO'} color={meta.model_trained ? 'green' : 'red'} />
              <MetricCard index={3} label="Method B (Ridge)" value={meta.method_b_active ? 'ACTIVE' : 'INACTIVE'} color={meta.method_b_active ? 'green' : 'default'} />
            </div>

            {/* Layer weights */}
            <Panel title="Learned Layer Weights" className="animate-fade-in">
              <WeightsBar weights={trainResult ? trainWeights : meta.weights_used} />
              <p className="m-0 mt-3 text-[0.75rem] text-[#94A3B8]">
                Method A: IC-IR proportional (Grinold-Kahn 1999) · Method B: Ridge regression beta · Blend: 50/50 when both active
              </p>
            </Panel>

            {/* Walk-forward results (shown after training) */}
            {trainResult && (
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <MetricCard
                  index={0}
                  label="OOS IC"
                  value={fmt4(wf.oos_ic)}
                  color={wf.oos_ic > 0.05 ? 'green' : 'red'}
                />
                <MetricCard
                  index={1}
                  label="Hit Rate"
                  value={fmtPct(wf.oos_hit_rate)}
                  color={wf.oos_hit_rate > 0.5 ? 'green' : 'red'}
                />
                <MetricCard index={2} label="Training Obs" value={wf.n_train ?? '—'} />
                <MetricCard
                  index={3}
                  label="Overfitting Ratio"
                  value={fmt4(wf.overfitting_ratio)}
                  color={wf.overfitting_ratio > 0.5 ? 'green' : 'amber'}
                />
              </div>
            )}

            {/* IC Stats table */}
            {Object.keys(layerStats).length > 0 && (
              <Panel title="Per-Layer IC Statistics" bodyFlush className="animate-fade-in">
                <div className="px-5 pt-4">
                  <ICStatsTable layerStats={layerStats} />
                </div>
                <p className="m-0 px-5 pb-4 pt-3 text-[0.75rem] text-[#94A3B8]">
                  IC = Spearman rank correlation between layer scores and 252-day forward returns · IC-IR = IC_mean / IC_std · Significant = p &lt; 0.05
                </p>
              </Panel>
            )}

            {/* Architecture reference */}
            <Panel title="Architecture Reference" className="animate-fade-in">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {[
                  ['Method A: IC-IR Proportional', 'Grinold-Kahn (1999). w_l ∝ max(0, IC_IR_l). Shrinkage → equal weights when data sparse.'],
                  ['Method B: Ridge Regression', "Ridge(α=0.10). β = (X'X + α·n·I)⁻¹X'y. Non-negative projection → layer weights."],
                  ['Walk-Forward Validation', '70% train / 30% OOS temporal split. No lookahead. OOS IC, hit rate, overfitting ratio.'],
                  ['Model Persistence', 'State stored in ml_model_state (PostgreSQL JSONB). Survives Flask restarts. Auto-loaded on startup.'],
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
