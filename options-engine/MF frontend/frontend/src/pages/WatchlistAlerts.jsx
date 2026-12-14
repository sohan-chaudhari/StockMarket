import { useState, useEffect, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import client from '../api/client'
import Layout from '../components/Layout'
import { Panel, Button, Badge, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import ErrorState from '../components/ui/ErrorState'
import userMessage from '../lib/apiError'
import { theme } from '../lib/theme'
import { listWatchlist, removeFromWatchlist } from '../lib/savedViews'
import ConfirmDialog from '../components/profile/ConfirmDialog'

const SEVERITY_VARIANT = {
  HIGH: 'red',
  MEDIUM: 'amber',
  LOW: 'blue',
  INFO: 'default',
}

const ALERT_ICONS = {
  WEIGHT_DRIFT: '⇌',
  SCORE_DROP: '↘',
  VOLATILITY_UP: '↑',
  MANDATE_BREACH: '⊘',
}

function fmtPct(v, d = 2) {
  if (v == null) return '—'
  return `${Number(v).toFixed(d)}%`
}

export default function WatchlistAlerts() {
  const [watchlist, setWatchlist] = useState([])
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [checking, setChecking] = useState(false)
  const [resolvingId, setResolvingId] = useState(null)
  // UX-033: removing a fund is destructive and had no confirmation at all.
  const [removeTarget, setRemoveTarget] = useState(null)

  /* Cached. These two reads used to be a `Promise.all` into `useState` on every mount, so
     navigating back to this page re-issued both requests and blocked until the slower one
     finished. Alerts are produced by the nightly drift job, so a 5-minute staleTime is honest:
     they cannot change while someone is looking at the page. */
  const alertsQuery = useQuery({
    queryKey: ['monitoring', 'alerts'],
    queryFn: async () => (await client.get('/monitoring/alerts')).data?.alerts ?? [],
    staleTime: 5 * 60 * 1000,
  })
  const snapshotsQuery = useQuery({
    queryKey: ['monitoring', 'snapshots'],
    queryFn: async () => (await client.get('/monitoring/snapshots')).data?.snapshots ?? [],
    staleTime: 5 * 60 * 1000,
  })

  const alerts = alertsQuery.data ?? []
  const snapshots = snapshotsQuery.data ?? []
  const loading = alertsQuery.isLoading || snapshotsQuery.isLoading
  const queryError = alertsQuery.error || snapshotsQuery.error
  const loadError = queryError
    ? userMessage(queryError, 'Failed to load monitoring data')
    : ''

  // `checkNow` and the resolve action are mutations and write their own messages, so they keep a
  // separate error slot; both are surfaced in the same place.

  const queryClient = useQueryClient()
  const load = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['monitoring'] }),
    [queryClient],
  )

  useEffect(() => {
    setWatchlist(listWatchlist())
  }, [])

  const removeFund = (schemeCode) => {
    removeFromWatchlist(schemeCode)
    setWatchlist(listWatchlist())
  }

  const checkNow = async () => {
    setChecking(true)
    setActionError('')
    setNotice('')
    try {
      const r = await client.post('/monitoring/check')
      setNotice(r.data?.message || 'Portfolio drift check dispatched')
    } catch (err) {
      setActionError(userMessage(err, 'Failed to trigger drift check'))
    } finally {
      setChecking(false)
    }
  }

  const resolve = async (id) => {
    setResolvingId(id)
    setActionError('')
    try {
      await client.post(`/monitoring/alerts/${id}/resolve`)
      await load()
    } catch (err) {
      setActionError(userMessage(err, 'Failed to resolve alert'))
    } finally {
      setResolvingId(null)
    }
  }

  const bySeverity = alerts.reduce((acc, a) => {
    acc[a.severity] = (acc[a.severity] || 0) + 1
    return acc
  }, {})

  if (loading) {
    return <PageSkeleton label="Loading alerts…" lines={6} />
  }

  return (
    <Layout>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">Watchlist & Alerts</h1>
          <p className="text-[0.75rem] text-[#94A3B8] mt-1">
            Portfolio drift alerts and snapshots generated nightly from your recommendation sessions
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="primary" onClick={checkNow} disabled={checking}>
            {checking ? 'Dispatching…' : 'Check Now'}
          </Button>
          <Button
            variant="ghost"
            onClick={load}
            disabled={alertsQuery.isFetching || snapshotsQuery.isFetching}
          >
            {alertsQuery.isFetching || snapshotsQuery.isFetching ? 'Refreshing…' : 'Refresh'}
          </Button>
        </div>
      </div>

      {notice && (
        <Panel className="animate-fade-in mb-4">
          <p className="m-0 text-[0.8rem] text-[#94A3B8]">{notice}</p>
        </Panel>
      )}

      {loadError && (
        <ErrorState
          title="Could not load monitoring data"
          message={loadError}
          onRetry={load}
          retrying={alertsQuery.isFetching || snapshotsQuery.isFetching}
          className="animate-fade-in mb-4"
        />
      )}

      {actionError && (
        <div className="mb-4 rounded-lg border border-[rgba(232,145,145,0.25)] bg-[rgba(232,145,145,0.08)] px-4 py-3 text-[0.8rem] text-[#E89191]">
          {actionError}
        </div>
      )}

      <Panel
        title="Watchlist"
        subtitle="Funds you're tracking"
        className="animate-fade-in mb-4"
        action={
          <span className="val-sm">
            {watchlist.length} saved
          </span>
        }
      >
        {watchlist.length === 0 ? (
          <EmptyState
            title="No saved funds yet"
            reason="Add funds from the screener to track them here."
          />
        ) : (
          <div className="flex flex-col divide-y divide-[rgba(255,255,255,0.05)]">
            {watchlist.map(fund => (
              <div key={fund.scheme_code} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <Link
                    to={`/funds/${fund.scheme_code}`}
                    className="block truncate text-[0.8rem] font-medium text-[#E5E7EB] transition-colors hover:text-[#7BA8D0]"
                  >
                    {fund.scheme_name}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                    {fund.sebi_category && <span className="badge badge-default">{fund.sebi_category}</span>}
                    {fund.plan_type && <span className="text-[0.7rem] text-[#8A9CB5]">{fund.plan_type}</span>}
                    {fund.amc_short_name && <span className="text-[0.7rem] text-[#8A9CB5]">{fund.amc_short_name}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {(fund.tier_display || fund.tier) && (
                    <Badge variant={fund.tier_display === 'Top' ? 'green' : fund.tier_display === 'Good' ? 'blue' : fund.tier_display === 'Weak' ? 'red' : 'default'}>
                      {fund.tier_display || fund.tier}
                    </Badge>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setRemoveTarget(fund)}
                    aria-label={`Remove ${fund.scheme_name} from watchlist`}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_360px]">
          {/* Alerts */}
          <div className="flex flex-col gap-4">
            <Panel className="animate-fade-in">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <span className="text-[0.8rem] font-semibold text-[#E5E7EB]">
                  {alerts.length} pending alert{alerts.length !== 1 ? 's' : ''}
                </span>
                {Object.entries(bySeverity).map(([sev, count]) => (
                  <span key={sev} className="flex items-center gap-1.5 text-[0.75rem] text-[#94A3B8]">
                    <Badge variant={SEVERITY_VARIANT[sev] || 'default'}>{sev}</Badge>
                    {count}
                  </span>
                ))}
              </div>
            </Panel>

            {alerts.length === 0 ? (
              <Panel className="animate-fade-in border-[rgba(92,214,138,0.25)] bg-[rgba(92,214,138,0.04)]">
                <EmptyState
                  title="No pending alerts"
                  reason="Your portfolio is within drift thresholds. Alerts appear after the nightly NAV check."
                />
              </Panel>
            ) : (
              alerts.map(alert => {
                const details = alert.details || {}
                const chips = Object.entries(details).filter(([k, v]) => k !== 'message' && v != null)
                const variant = SEVERITY_VARIANT[alert.severity] || 'default'
                return (
                  <Panel key={alert.id} className="animate-fade-in">
                    <div className="mb-2 flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-base text-[#94A3B8]">{ALERT_ICONS[alert.alert_type] || '!'}</span>
                        <span className="text-[0.8rem] font-semibold text-[#E5E7EB]">
                          {alert.alert_type?.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="val-sm">{alert.alert_date}</span>
                        <Badge variant={variant}>{alert.severity}</Badge>
                      </div>
                    </div>
                    {details.message && (
                      <p className="mb-2 text-[0.8rem] text-[#E5E7EB]">{details.message}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {alert.scheme_id != null && (
                        <span className="badge badge-default">scheme: {alert.scheme_id}</span>
                      )}
                      {chips.slice(0, 5).map(([k, v]) => (
                        <span key={k} className="badge badge-default">
                          {k}: {typeof v === 'number' ? v.toFixed(2) : String(v)}
                        </span>
                      ))}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="ml-auto"
                        onClick={() => resolve(alert.id)}
                        disabled={resolvingId === alert.id}
                      >
                        {resolvingId === alert.id ? 'Resolving…' : 'Resolve'}
                      </Button>
                    </div>
                  </Panel>
                )
              })
            )}
          </div>

          {/* Snapshots */}
          <Panel title="Drift History" className="animate-fade-in">
            {snapshots.length === 0 ? (
              <EmptyState
                title="No portfolio snapshots yet"
                reason="Snapshots are recorded by the nightly drift check after NAV ingestion."
              />
            ) : (
              <div className="flex flex-col gap-3">
                {snapshots.map(sn => (
                  <div key={sn.id} className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] px-3 py-2.5">
                    <div className="mb-1.5 flex items-baseline justify-between">
                      <span className="val-sm">{sn.snapshot_date}</span>
                      <span
                        className="val-md"
                        style={{ color: Math.abs(sn.max_drift_pct) >= 5 ? theme.warning.base : theme.accent.light }}
                      >
                        {fmtPct(sn.max_drift_pct)} drift
                      </span>
                    </div>
                    {sn.portfolio_metrics && (
                      <div className="flex flex-wrap gap-2">
                        {Object.entries(sn.portfolio_metrics).slice(0, 4).map(([k, v]) => (
                          <span key={k} className="text-[0.6rem] text-[#8A9CB5]">
                            {k.replace(/_/g, ' ')}: {typeof v === 'number' ? v.toFixed(2) : String(v)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove from watchlist?"
        message={removeTarget ? `${removeTarget.scheme_name} will stop being monitored.` : undefined}
        effect="You can add it back at any time; nothing else about your account changes."
        confirmLabel="Remove"
        danger
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => {
          if (removeTarget) removeFund(removeTarget.scheme_code)
          setRemoveTarget(null)
        }}
      />
    </Layout>
  )
}
