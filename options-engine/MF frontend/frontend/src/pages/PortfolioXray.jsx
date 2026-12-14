import { lazy, Suspense, Fragment, useMemo, useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight } from '../components/icons'
import { useNavigate } from 'react-router-dom'
import { getPortfolioAnalytics } from '../api/portfolio'
import { getPortfolioOverlap } from '../api/funds'
import Layout from '../components/Layout'
import { Panel, Button, Badge, MetricCard, SkeletonLoader, EmptyState, Skeleton } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import { theme } from '../lib/theme'
import { toNum } from '../lib/format'

/** Lazy so the recharts bundle is split out of the X-ray route until the chart mounts. */
const RankedLollipop = lazy(() => import('../components/viz/RankedLollipop'))

function ExposureBars({ exposure, unit = '%' }) {
  const entries = Object.entries(exposure || {})
  if (!entries.length) {
    return <EmptyState title="No exposure data" reason="Holdings look-through did not return this breakdown." />
  }
  const total = entries.reduce((s, [, v]) => s + (toNum(v) ?? 0), 0) || 1
  return (
    <div className="flex flex-col gap-2">
      {entries.map(([label, value], i) => (
        <div key={label} className="flex items-center gap-3">
          <span className="w-40 shrink-0 truncate text-[11px] text-[#94A3B8]" title={label}>{label}</span>
          <div className="h-1.5 flex-1 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
            <div
              className="h-full rounded"
              style={{
                width: `${Math.min(100, ((toNum(value) ?? 0) / total) * 100)}%`,
                background: theme.chartPalette[i % theme.chartPalette.length],
              }}
            />
          </div>
          <span className="w-14 shrink-0 text-right font-mono text-[11px] tabular-nums text-[#E5E7EB]">
            {Number(value).toFixed(1)}{unit}
          </span>
        </div>
      ))}
    </div>
  )
}

function CoverageBanner({ coverage }) {
  if (!coverage) return null
  const partial = coverage.is_partial
  return (
    <div
      className="mb-4 rounded-lg border px-4 py-2.5 text-[11px] leading-relaxed"
      style={{
        color: partial ? theme.warning.light : theme.text.secondary,
        borderColor: partial ? theme.warning.border : theme.border.whiteLow,
        background: partial ? theme.warning.bgSoft : 'rgba(255,255,255,0.02)',
      }}
    >
      Holdings coverage: {coverage.n_funds_with_holdings}/{coverage.n_funds_requested} funds
      ({coverage.coverage_pct}%){partial ? ` — ${coverage.n_funds_missing_holdings} fund(s) have no holdings data, so this look-through is partial.` : '.'}
      {coverage.missing_scheme_codes?.length ? ` Missing: ${coverage.missing_scheme_codes.join(', ')}.` : ''}
    </div>
  )
}

export default function PortfolioXray({ embedded = false }) {
  const navigate = useNavigate()
  const Shell = embedded ? Fragment : Layout
  /* ── Both reads, CACHED ──────────────────────────────────────────────────────
     Two `useEffect`s writing into five `useState` values, re-run on every mount, so navigating
     back re-fetched both - and the overlap call waited for analytics to arrive before it could even
     start. That dependency is real (overlap needs the fund weights), so it stays a dependent query
     rather than being split; what changes is that BOTH results are cached. */
  const analyticsQuery = useQuery({
    queryKey: ['portfolio', 'analytics'],
    queryFn: async () => (await getPortfolioAnalytics()).data,
    staleTime: 10 * 60 * 1000,
  })
  const analytics = analyticsQuery.data ?? null

  const fundsWithCode = useMemo(
    () => (analytics?.funds ?? []).filter(f => f.scheme_code),
    [analytics],
  )
  const overlapKey = useMemo(
    () => fundsWithCode.map(f => f.scheme_code).sort().join(','),
    [fundsWithCode],
  )

  const overlapQuery = useQuery({
    queryKey: ['portfolio', 'overlap', overlapKey],
    enabled: fundsWithCode.length >= 2,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getPortfolioOverlap({
      funds: fundsWithCode.map(f => ({
        scheme_code: f.scheme_code,
        portfolio_weight: toNum(f.weight) ?? 0,
      })),
    })).data,
  })

  const overlap = overlapQuery.data ?? null
  const overlapLoading = overlapQuery.isFetching
  const overlapError = overlapQuery.error
    ? userMessage(overlapQuery.error, 'Portfolio overlap unavailable')
    : ''
  const loading = analyticsQuery.isLoading
  const error = analyticsQuery.error
    ? userMessage(analyticsQuery.error, 'Failed to load portfolio analytics')
    : ''

  const effectiveN = toNum(analytics?.diversification?.effective_n)
  const sectorExposure = overlap?.blended_sector_exposure
  const assetExposure = overlap?.blended_asset_class_exposure

  if (loading) {
    return <PageSkeleton label="Loading portfolio x-ray…" lines={6} embedded={embedded} />
  }

  return (
    <Shell>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">Portfolio X-ray</h1>
          <p className="text-[0.75rem] text-[#94A3B8] mt-1">
            Holdings look-through: blended exposure, fund overlap and stock intersection
          </p>
        </div>
        <Button variant="ghost" onClick={() => navigate('/portfolio')}><ArrowLeft size={14} /> Portfolio Analytics</Button>
      </div>

      {error && !loading && (
        <Panel>
          <EmptyState title="X-ray unavailable" reason={error} hint="Generate recommendations first." />
          <div className="flex justify-center">
            <Button variant="primary" size="md" onClick={() => navigate('/recommendations')}>Go to Recommendations  <ArrowRight size={14} /></Button>
          </div>
        </Panel>
      )}

      {analytics && !loading && (
        <div className="flex flex-col gap-4">
          {/* Summary */}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard index={0} label="Funds" value={analytics.n_funds ?? '—'} />
            <MetricCard
              index={1}
              label="Effective Number of Funds"
              value={effectiveN != null ? effectiveN.toFixed(1) : '—'}
              changeLabel="1 / HHI (fund weights)"
              color={effectiveN >= 5 ? 'green' : 'amber'}
            />
            <MetricCard
              index={2}
              label="Unique Stocks"
              value={overlap?.n_unique_tickers ?? '—'}
              changeLabel={overlap?.n_total_ticker_slots != null ? `${overlap.n_total_ticker_slots} holdings slots` : undefined}
            />
            <MetricCard
              index={3}
              label="Redundancy"
              value={overlap?.portfolio_redundancy_score != null ? `${overlap.portfolio_redundancy_score}` : '—'}
              suffix="/100"
              changeLabel={overlap?.redundancy_label ? `${overlap.redundancy_label} overlap` : undefined}
              color={overlap?.portfolio_redundancy_score >= 55 ? 'red' : overlap?.portfolio_redundancy_score >= 35 ? 'amber' : 'green'}
            />
          </div>

          {fundsWithCode.length < 2 && (
            <Panel>
              <EmptyState
                title="Look-through needs at least 2 funds with scheme codes"
                reason="This session does not expose enough scheme identifiers to run the holdings overlap engine."
              />
            </Panel>
          )}

          {fundsWithCode.length >= 2 && overlapLoading && (
            <Panel title="Holdings Look-through"><SkeletonLoader lines={6} /></Panel>
          )}

          {fundsWithCode.length >= 2 && !overlapLoading && overlapError && (
            <Panel>
              <EmptyState title="Holdings look-through unavailable" reason={overlapError}
                hint="Overlap requires holdings disclosures for at least two of the held funds." />
            </Panel>
          )}

          {overlap && !overlapLoading && (
            <>
              <Panel
                title="Holdings Look-through"
                subtitle={overlap.holdings_as_of ? `as of ${overlap.holdings_as_of}` : undefined}
              >
                <CoverageBanner coverage={overlap.holdings_coverage} />
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <div>
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">Blended Asset-Class Exposure</div>
                    <ExposureBars exposure={assetExposure} />
                  </div>
                  <div>
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">Blended Sector Exposure</div>
                    <div className="max-h-[280px] overflow-y-auto pr-1">
                      <Suspense
                        fallback={
                          <Skeleton variant="chart" height={280} />
                        }
                      >
                        <RankedLollipop
                          items={Object.entries(sectorExposure || {}).map(([label, value]) => ({ label, value }))}
                          valueLabel="Sector weight"
                          unit="%"
                          maxItems={14}
                        />
                      </Suspense>
                    </div>
                  </div>
                </div>
                <p className="mt-3 text-[10px] leading-relaxed text-[#8A9CB5]">
                  {overlap.cap_exposure_note || 'Market-cap look-through is not reported when security-level cap data is unavailable.'}
                </p>
              </Panel>

              <Panel
                title="Fund Overlap & Stock Intersection"
                subtitle={`Avg pairwise overlap ${overlap.avg_pairwise_overlap_pct ?? '—'}% · max ${overlap.max_pairwise_overlap_pct ?? '—'}%`}
              >
                {Array.isArray(overlap.pairwise_overlaps) && overlap.pairwise_overlaps.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="matrix-table" aria-label="Pairwise fund overlap">
                      <caption className="sr-only">Pairwise fund overlap and shared holdings</caption>
                      <thead>
                        <tr>
                          <th scope="col">Fund A</th>
                          <th scope="col">Fund B</th>
                          <th scope="col" style={{ textAlign: 'right' }}>Overlap</th>
                          <th scope="col" style={{ textAlign: 'right' }}>Common</th>
                          <th scope="col">Top shared holdings</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...overlap.pairwise_overlaps]
                          .sort((a, b) => b.overlap_score_pct - a.overlap_score_pct)
                          .map((p, i) => (
                            <tr key={i}>
                              <td><span className="text-[0.8rem] text-[#E5E7EB]">{p.fund_a}</span></td>
                              <td><span className="text-[0.8rem] text-[#E5E7EB]">{p.fund_b}</span></td>
                              <td className="text-right">
                                <Badge variant={p.overlap_score_pct >= 40 ? 'red' : p.overlap_score_pct >= 20 ? 'amber' : 'green'}>
                                  {p.overlap_score_pct}%
                                </Badge>
                              </td>
                              <td className="text-right num">{p.n_common_stocks}</td>
                              <td>
                                <span className="text-[10px] text-[#94A3B8]">
                                  {p.top_common_stocks?.length ? p.top_common_stocks.join(', ') : '—'}
                                </span>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState title="No pairwise overlap" reason="Holdings data available, but no shared securities were found." />
                )}
              </Panel>

              <Panel title="Top Recurring Stocks" subtitle="Held across the most funds (portfolio-weighted)">
                {Array.isArray(overlap.top_recurring_stocks) && overlap.top_recurring_stocks.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="matrix-table" aria-label="Top recurring stocks across funds">
                      <caption className="sr-only">Top recurring stocks across funds</caption>
                      <thead>
                        <tr>
                          <th scope="col">Stock</th>
                          <th scope="col">Ticker / ISIN</th>
                          <th scope="col" style={{ textAlign: 'right' }}>Funds</th>
                          <th scope="col" style={{ textAlign: 'right' }}>Avg weight</th>
                        </tr>
                      </thead>
                      <tbody>
                        {overlap.top_recurring_stocks.map((s) => (
                          <tr key={s.ticker}>
                            <td><span className="text-[0.8rem] font-medium text-[#E5E7EB]">{s.stock_name}</span></td>
                            <td><span className="font-mono text-[10px] text-[#8A9CB5]">{s.ticker}</span></td>
                            <td className="text-right">
                              <Badge variant={s.n_funds >= 3 ? 'red' : 'amber'}>{s.n_funds}</Badge>
                            </td>
                            <td className="text-right num">{s.avg_weight_pct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState title="No recurring stocks" reason="No security appears in more than one fund's holdings." />
                )}
              </Panel>
            </>
          )}

          <p className="pb-4 text-center text-[0.65rem] text-[#8A9CB5]">
            Overlap is computed from the latest disclosed holdings per fund · partial coverage is labelled above
          </p>
        </div>
      )}
    </Shell>
  )
}
