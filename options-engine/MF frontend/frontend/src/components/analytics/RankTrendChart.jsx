import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { Panel, Badge, SkeletonLoader, EmptyState } from '../ui'
import { useQualityTierHistory } from '../../lib/fundQueries'
import { withAlpha } from '../viz/_shared'
import { theme } from '../../lib/theme'

const TIER_VARIANT = { Top: 'green', Good: 'blue', Average: 'amber', Weak: 'amber', AVOID: 'red' }

const tooltipStyle = {
  background: theme.background.primary,
  border: `1px solid ${theme.border.whiteMid}`,
  borderRadius: '8px',
  fontSize: '0.75rem',
  color: theme.text.primary,
}

function CustomTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div style={tooltipStyle}>
      <p className="mb-1 text-[#94A3B8]">{d.date}</p>
      <p className="font-mono text-[#E5E7EB]">Tier score: {d.score != null ? d.score.toFixed(1) : '—'}</p>
      <p className="text-[#94A3B8]">Engine tier: {d.tier || '—'}</p>
    </div>
  )
}

/**
 * 24-month category quality history from GET /funds/<code>/quality-tier?history=1.
 * The API currently returns up to 12 persisted snapshots; fewer than two points
 * renders an honest empty state rather than a fabricated trend.
 */
export default function RankTrendChart({ schemeCode }) {
  const q = useQualityTierHistory(schemeCode)
  const history = Array.isArray(q.data?.history) ? q.data.history : []
  const status = q.isLoading
    ? 'loading'
    : q.isSuccess
      ? 'ok'
      : (q.error?.response?.status === 503 ? 'unavailable' : 'error')

  if (status === 'loading') return <Panel title="Quality Tier Trend"><SkeletonLoader variant="chart" height={220} /></Panel>

  if (status === 'unavailable' || status === 'error') {
    return (
      <Panel title="Quality Tier Trend" action={<Badge variant="default">{status === 'unavailable' ? 'Not certified' : 'Unavailable'}</Badge>}>
        <p className="text-xs text-[#8A9CB5]">Quality tier history is not available for this fund.</p>
      </Panel>
    )
  }

  const points = [...(history || [])]
    .filter((h) => h.tier_score != null)
    .sort((a, b) => new Date(a.as_of_date) - new Date(b.as_of_date))
    .map((h) => ({ date: h.as_of_date, score: h.tier_score, tier: h.tier }))

  if (points.length < 2) {
    return (
      <Panel title="Quality Tier Trend">
        <EmptyState
          title="Not enough history to plot a trend"
          reason={`Only ${points.length} persisted tier snapshot${points.length === 1 ? '' : 's'} available; at least 2 are needed.`}
          hint="The tier trend builds as new certified snapshots are stored."
        />
      </Panel>
    )
  }

  const latest = points[points.length - 1]

  return (
    <Panel
      title="Quality Tier Trend"
      subtitle={`${points.length} snapshots · latest ${latest.date}`}
      action={<Badge variant={TIER_VARIANT[latest.tier] || 'default'}>{latest.tier || 'n/a'}</Badge>}
    >
      <div role="img" aria-label={`Quality tier-score trend over ${points.length} persisted snapshots, 0 to 100, higher is better`}>
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={points} margin={{ top: 8, right: 16, left: 8, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
            <XAxis
              dataKey="date"
              tick={{ fontSize: 10, fill: theme.text.muted }}
              tickFormatter={(d) => new Date(d).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })}
              interval="preserveStartEnd"
            />
            <YAxis
              domain={[0, 100]}
              tick={{ fontSize: 10, fill: theme.text.muted }}
              width={32}
            />
            <Tooltip content={<CustomTooltip />} />
            <ReferenceLine y={67.5} stroke={withAlpha(theme.positive.base, 0.25)} strokeDasharray="4 4" label={{ value: 'Top', fill: theme.positive.base, fontSize: 10 }} />
            <ReferenceLine y={32.5} stroke={withAlpha(theme.warning.base, 0.25)} strokeDasharray="4 4" label={{ value: 'Good', fill: theme.warning.base, fontSize: 10 }} />
            <ReferenceLine y={10} stroke={withAlpha(theme.negative.base, 0.25)} strokeDasharray="4 4" label={{ value: 'Weak', fill: theme.negative.base, fontSize: 10 }} />
            <Line type="monotone" dataKey="score" stroke={theme.accent.light} strokeWidth={2} dot={{ r: 2 }} activeDot={{ r: 4 }} connectNulls />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-[#8A9CB5]">
        <span>Engine tier-score (0–100), higher is better; dashed lines are the pre-registered band edges.</span>
        <span>Up to 12 persisted snapshots returned by the API.</span>
      </div>
    </Panel>
  )
}
