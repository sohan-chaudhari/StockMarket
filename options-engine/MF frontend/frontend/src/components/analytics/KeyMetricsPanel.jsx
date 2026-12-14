import { Panel, Badge, SkeletonLoader } from '../ui'
import { usePeerAnalysis } from '../../lib/fundQueries'
import MetricHelp from './MetricHelp'

/**
 * KeyMetricsPanel — the fund's metrics grouped into Returns / Risk / Cost, each
 * row a value plus (when the peer snapshot provides it) a peer percentile band.
 * Numbers are the certified metric values; a missing percentile is simply not
 * drawn — never estimated.
 */

const GROUPS = [
  {
    title: 'Returns',
    rows: [
      ['cagr_3y', '3Y CAGR', 'pct', 1],
      ['cagr_5y', '5Y CAGR', 'pct', 1],
      ['alpha_3y', '3Y Alpha', 'pct', 2],
      ['rolling_consistency', 'Consistency', 'num', 2],
    ],
  },
  {
    title: 'Risk',
    rows: [
      ['volatility_3y', '3Y Volatility', 'pct', 1],
      ['max_drawdown', 'Max Drawdown', 'pct', 1],
      ['sharpe_3y', '3Y Sharpe', 'num', 2],
      ['sortino_3y', '3Y Sortino', 'num', 2],
      ['information_ratio', 'Info Ratio', 'num', 2],
    ],
  },
  {
    title: 'Cost & size',
    rows: [
      ['ter_percent', 'Expense ratio', 'rawpct', 2],
    ],
  },
]

const pctColor = (p) => (p == null ? '#8A9CB5' : p >= 66 ? '#5CD68A' : p >= 33 ? '#7BA8D0' : '#E89191')

function fmt(kind, v, d) {
  if (v == null || !Number.isFinite(Number(v))) return null
  const n = Number(v)
  if (kind === 'pct') return `${(n * 100).toFixed(d)}%`
  if (kind === 'rawpct') return `${n.toFixed(d)}%`
  return n.toFixed(d)
}

export default function KeyMetricsPanel({ schemeCode, metrics, terPercent }) {
  // Shared cached query — the page issues `peer-analysis` from three components; this is one of
  // them, and they now share a single request through React Query.
  const peerQuery = usePeerAnalysis(schemeCode)
  const peer = peerQuery.data || null
  const loading = peerQuery.isLoading

  const pctMap = {}
  for (const r of peer?.metric_ranks || []) {
    if (r && r.metric && r.percentile != null) pctMap[r.metric] = r.percentile
  }

  const valueFor = (key) => (key === 'ter_percent' ? terPercent : metrics?.[key])

  return (
    <Panel
      title="Key metrics"
      subtitle="Certified values · peer percentile where the snapshot provides it"
      action={peer?.n_peers != null ? <Badge variant="default">{peer.n_peers} peers</Badge> : null}
    >
      {loading ? <SkeletonLoader lines={5} /> : (
        <div className="grid grid-cols-1 gap-x-8 gap-y-5 md:grid-cols-2 xl:grid-cols-3">
          {GROUPS.map((g) => (
            <div key={g.title}>
              <div className="mb-2 text-[0.75rem] font-semibold uppercase tracking-wider text-[#7BA8D0]">{g.title}</div>
              <div className="flex flex-col">
                {g.rows.map(([key, label, kind, d]) => {
                  const val = fmt(kind, valueFor(key), d)
                  const p = pctMap[key]
                  return (
                    <div key={key} className="border-b border-[rgba(255,255,255,0.05)] py-1.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[0.8rem] text-[#8A9CB5]">
                          {label}
                          <MetricHelp metricKey={key} label={label} />
                        </span>
                        <span className="font-mono text-[0.85rem] font-semibold text-[#E5E7EB] tabular-nums">
                          {val ?? <span className="text-[#8A9CB5]">—</span>}
                        </span>
                      </div>
                      {p != null && (
                        <div className="mt-1 flex items-center gap-2">
                          <div className="h-1 flex-1 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
                            <div className="h-full rounded" style={{ width: `${Math.max(2, Math.min(100, p))}%`, background: pctColor(p) }} />
                          </div>
                          <span className="font-mono text-[0.65rem]" style={{ color: pctColor(p) }}>{Number(p).toFixed(0)}p</span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}
