import { useState, useEffect, useCallback } from 'react'
import Layout from '../components/Layout'
import { Panel, Button, Badge, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import { theme } from '../lib/theme'
import api from '../api/client'

const STATUS_VARIANT = {
  OK: 'green',
  ok: 'green',
  healthy: 'green',
  WARNING: 'amber',
  warn: 'amber',
  BREACHED: 'red',
  degraded: 'red',
  error: 'red',
}

function StatusBadge({ status }) {
  const label = (status || 'unknown').toUpperCase()
  return <Badge variant={STATUS_VARIANT[status] || 'default'}>{label}</Badge>
}

function MetricRow({ label, value, sub, statusKey }) {
  return (
    <div className="flex items-center justify-between border-b border-[rgba(255,255,255,0.03)] py-2">
      <span className="text-[0.8rem] text-[#94A3B8]">{label}</span>
      <div className="text-right">
        {statusKey
          ? <StatusBadge status={statusKey} />
          : <span className="val-md">{value}</span>
        }
        {sub && <div className="mt-0.5 text-[0.65rem] text-[#8A9CB5]">{sub}</div>}
      </div>
    </div>
  )
}

function GaugeMeter({ pct, label }) {
  const clamped = Math.max(0, Math.min(100, pct))
  const color = pct >= 50 ? theme.positive.base : pct >= 20 ? theme.warning.base : theme.negative.base
  return (
    <div className="text-center">
      <div className="label-md mb-1.5">{label}</div>
      <div className="h-1.5 w-full overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
        <div className="h-full rounded transition-all duration-500" style={{ width: `${clamped}%`, background: color }} />
      </div>
      <div className="mt-1 val-md" style={{ color }}>{pct > 0 ? `${pct.toFixed(1)}%` : '0%'}</div>
      <div className="text-[0.6rem] text-[#8A9CB5]">budget left</div>
    </div>
  )
}

export default function SystemHealth() {
  const [health, setHealth] = useState(null)
  const [budget, setBudget] = useState(null)
  const [healthErr, setHealthErr] = useState('')
  const [budgetErr, setBudgetErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [lastRefresh, setLastRefresh] = useState(null)

  const fetchAll = useCallback(async () => {
    setLoading(true)
    await Promise.allSettled([
      api.get('/health').then(r => setHealth(r.data)).catch(err => {
        setHealth(err.response?.data || null)
        setHealthErr(userMessage(err, err.message))
      }),
      api.get('/monitoring/error-budget').then(r => setBudget(r.data)).catch(err => {
        setBudget(null)
        setBudgetErr(userMessage(err, err.message))
      }),
    ])
    setLastRefresh(new Date())
    setLoading(false)
  }, [])

  useEffect(() => { fetchAll() }, [fetchAll])

  const checks = health?.checks || {}

  if (loading) {
    return <PageSkeleton label="Loading system health…" lines={6} />
  }

  return (
    <Layout>
      <div>
        {/* Header */}
        <div className="mb-6 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="m-0 text-[1.25rem] font-semibold text-[#E5E7EB]">System Health</h1>
            <p className="m-0 mt-1 text-[0.8rem] text-[#8A9CB5]">Health checks · Error budget</p>
          </div>
          <div className="flex items-center gap-3">
            {lastRefresh && <span className="val-sm">{lastRefresh.toLocaleTimeString()}</span>}
            <Button variant="ghost" onClick={fetchAll} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </Button>
            {health && <StatusBadge status={health.status} />}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Health Checks */}
          <Panel title="Infrastructure Checks" className="animate-fade-in">
            {healthErr && !health ? (
              <EmptyState title="Health endpoint unavailable" reason={healthErr} />
            ) : (
              <>
                {Object.entries(checks).map(([key, { status, message }]) => (
                  <MetricRow
                    key={key}
                    label={key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}
                    statusKey={status}
                    sub={message}
                  />
                ))}
                {health?.timestamp && (
                  <div className="mt-3 val-sm">{new Date(health.timestamp).toLocaleString()}</div>
                )}
              </>
            )}
          </Panel>

          {/* Error Budget */}
          <Panel
            title="Error Budget"
            action={budget ? <StatusBadge status={budget.overall_status} /> : null}
            className="animate-fade-in"
          >
            {budgetErr && !budget ? (
              <EmptyState
                title="Redis unavailable"
                reason="Budget metrics are not being tracked right now."
              />
            ) : budget ? (
              <>
                <div className="mb-4 grid grid-cols-3 gap-4">
                  {Object.entries(budget.windows).map(([w, d]) => (
                    <GaugeMeter key={w} label={w} pct={d.budget_remaining_pct} />
                  ))}
                </div>
                <div className="flex flex-col">
                  {Object.entries(budget.windows).map(([w, d]) => (
                    <div key={w} className="grid grid-cols-[50px_1fr_70px_70px_70px] items-center gap-2 border-b border-[rgba(255,255,255,0.03)] py-1.5 text-[0.75rem]">
                      <span className="num font-semibold text-[#8A9CB5]">{w}</span>
                      <StatusBadge status={d.status} />
                      <span className="num text-right text-[#94A3B8]">{d.total_requests.toLocaleString()} req</span>
                      <span className="num text-right" style={{ color: theme.negative.base }}>{d.error_requests} err</span>
                      <span className="num text-right text-[#8A9CB5]">{d.error_rate_pct}%</span>
                    </div>
                  ))}
                </div>
                <div className="mt-3 rounded-lg bg-[rgba(255,255,255,0.02)] px-3 py-2 text-[0.7rem] text-[#8A9CB5]">
                  SLA budgets: 1h &lt; 1% · 24h &lt; 0.5% · 7d &lt; 0.2% · 5xx only
                </div>
              </>
            ) : null}
          </Panel>
        </div>
      </div>
    </Layout>
  )
}
