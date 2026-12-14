import { Fragment } from 'react'
import { ArrowLeft } from '../components/icons'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, ReferenceLine,
} from 'recharts'
import { getPortfolioHistory } from '../api/portfolio'
import Layout from '../components/Layout'
import { Panel, Button, MetricCard, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import ErrorState from '../components/ui/ErrorState'
import userMessage from '../lib/apiError'
import { theme } from '../lib/theme'

function fmt(v, d = 2, suffix = '') {
  if (v == null) return '—'
  return `${Number(v).toFixed(d)}${suffix}`
}

export default function PortfolioHistory({ embedded = false }) {
  const Shell = embedded ? Fragment : Layout
  const navigate = useNavigate()

  // UX-020: this used to be local state with an uncancelled effect, so every tab switch re-ran the
  // request and re-showed the loader. On the shared React Query cache the tab re-opens instantly.
  const historyQuery = useQuery({
    queryKey: ['portfolio', 'history'],
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getPortfolioHistory()).data,
  })
  const history = historyQuery.data ?? null
  const loading = historyQuery.isLoading
  const error = historyQuery.isError
    ? userMessage(historyQuery.error, 'Failed to load portfolio history')
    : ''

  const metrics = history?.metrics ?? {}

  // Backend returns two month-end series (portfolio_nav_monthly / benchmark_nav_monthly),
  // both already normalised to base 100, keyed by the same month-end dates.
  const chartData = (() => {
    const byDate = new Map()
    for (const row of history?.portfolio_nav_monthly ?? []) {
      byDate.set(row.date, { date: row.date?.slice(0, 7), portfolio: row.nav })
    }
    for (const row of history?.benchmark_nav_monthly ?? []) {
      const entry = byDate.get(row.date) ?? { date: row.date?.slice(0, 7) }
      entry.benchmark = row.nav
      byDate.set(row.date, entry)
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
  })()

  if (loading) {
    return <PageSkeleton label="Loading portfolio history…" lines={6} embedded={embedded} />
  }

  return (
    <Shell>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">Portfolio History</h1>
          <p className="text-[0.75rem] text-[#94A3B8] mt-1">Historical performance vs benchmark from recommendation session</p>
        </div>
        <Button variant="ghost" onClick={() => navigate('/portfolio')}>
          <ArrowLeft size={14} /> Portfolio Analytics
        </Button>
      </div>

      {error && !loading && (
        <ErrorState
          title="Portfolio history unavailable"
          message={error}
          reason="Generate recommendations first to build a trackable history."
          onRetry={() => historyQuery.refetch()}
          retrying={historyQuery.isFetching}
        />
      )}

      {history && (
        <div className="flex flex-col gap-4">
          {/* Performance metrics */}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard
              index={0}
              label="Portfolio CAGR"
              value={metrics.cagr_pct != null ? `${Number(metrics.cagr_pct).toFixed(1)}%` : '—'}
              color={(metrics.cagr_pct ?? 0) >= 0 ? 'green' : 'red'}
            />
            <MetricCard
              index={1}
              label="Sharpe Ratio"
              value={fmt(metrics.sharpe)}
              color={(metrics.sharpe ?? 0) >= 1 ? 'green' : (metrics.sharpe ?? 0) >= 0.5 ? 'amber' : 'red'}
            />
            <MetricCard
              index={2}
              label="Max Drawdown"
              value={metrics.max_drawdown_pct != null ? `${Math.abs(Number(metrics.max_drawdown_pct)).toFixed(1)}%` : '—'}
              color="red"
            />
            <MetricCard
              index={3}
              label="Active Return"
              value={metrics.active_return_pct != null ? `${Number(metrics.active_return_pct).toFixed(2)}%` : '—'}
              color={(metrics.active_return_pct ?? 0) >= 0 ? 'green' : 'red'}
            />
          </div>

          {/* NAV chart */}
          {chartData.length > 0 ? (
            <Panel title="Cumulative Return Index" subtitle="Base = 100">
              <div role="img" aria-label="Cumulative return index line chart: portfolio versus benchmark, base 100">
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
                    <XAxis dataKey="date" interval={Math.max(0, Math.floor(chartData.length / 8) - 1)} tickLine={false} />
                    <YAxis tickLine={false} axisLine={false} />
                    <Tooltip />
                    <Legend iconSize={10} />
                    <ReferenceLine y={100} stroke="rgba(255,255,255,0.08)" strokeDasharray="4 4" />
                    <Line
                      type="monotone"
                      dataKey="portfolio"
                      name="Portfolio"
                      stroke={theme.accent.base}
                      dot={false}
                      strokeWidth={2}
                    />
                    {chartData.some(d => d.benchmark != null) && (
                      <Line
                        type="monotone"
                        dataKey="benchmark"
                        name="Benchmark"
                        stroke={theme.text.muted}
                        dot={false}
                        strokeWidth={1.5}
                        strokeDasharray="5 3"
                      />
                    )}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          ) : (
            <Panel>
              <EmptyState title="No NAV history" reason="The session does not expose month-end NAV series yet." />
            </Panel>
          )}

          <p className="pb-4 text-center text-[0.65rem] text-[#8A9CB5]">
            Performance computed from recommendation session using historical NAV data · Past performance does not guarantee future results
          </p>
        </div>
      )}
    </Shell>
  )
}
