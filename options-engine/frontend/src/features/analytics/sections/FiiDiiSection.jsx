import React, { useCallback, useEffect } from 'react'
import { ResponsiveContainer, ComposedChart, BarChart, CartesianGrid, XAxis, YAxis, Tooltip, Bar, Line, Legend, Cell } from 'recharts'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchFiiDii } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'
import InsightBanner from '../InsightBanner'
import { Metric, MetricGrid } from '../../../components/ui/Metric'

export default function FiiDiiSection() {
  const fiiDii = useAnalyticsStore(s => s.fiiDii)
  const setFiiDii = useAnalyticsStore(s => s.setFiiDii)
  const setError = useAnalyticsStore(s => s.setError)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchFiiDii()
      setFiiDii(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [setFiiDii, setError])

  useEffect(() => {
    refresh()
    // Backend only refreshes FII/DII data once per hour (fii_dii_fetch job,
    // 3600s) — polling every 5s was 720x oversampled. 120s still gives 30x
    // headroom for responsiveness.
    const stop = pollWhileVisible(refresh, 120000)
    return stop
  }, [refresh])

  if (!fiiDii) return <LoadingSkeleton label="FII / DII" />

  let cumFii = 0
  let cumDii = 0
  const chartData = [...(fiiDii.history || [])].reverse().map(r => {
    cumFii += Number(r.fii_net) || 0
    cumDii += Number(r.dii_net) || 0
    return {
      date: r.trade_date, FII: r.fii_net, DII: r.dii_net,
      'Cum FII': Math.round(cumFii * 10) / 10, 'Cum DII': Math.round(cumDii * 10) / 10,
    }
  })
  const latest = fiiDii.history?.[0]

  const breakdownFields = [
    { key: 'fii_index_futures_cr', label: 'FII Index Futures' },
    { key: 'fii_index_options_cr', label: 'FII Index Options' },
    { key: 'fii_stock_futures_cr', label: 'FII Stock Futures' },
    { key: 'fii_stock_options_cr', label: 'FII Stock Options' },
  ]
  const breakdownAvailable = latest && breakdownFields.some(f => latest[f.key] != null)
  const breakdownData = breakdownAvailable
    ? breakdownFields.map(f => ({ name: f.label, value: Number(latest[f.key]) || 0 }))
    : []

  // Sentiment synthesis: are FII and DII on the same side (conviction) or
  // opposing (mixed/net-out), plus whether the multi-day cumulative trend
  // (first vs last point already computed in chartData) is building or
  // reversing. Pure derived read of latest/chartData — no hardcoded text.
  let insightText = null
  let insightTone = 'neutral'
  let insightIcon
  if (latest) {
    const fiiNet = Number(latest.fii_net) || 0
    const diiNet = Number(latest.dii_net) || 0
    const fiiBuying = fiiNet >= 0
    const diiBuying = diiNet >= 0
    let sideText
    if (fiiBuying && diiBuying) {
      insightTone = 'bullish'; insightIcon = '📈'
      sideText = `FII (₹${fiiNet} Cr) and DII (₹${diiNet} Cr) are both net buyers — strong same-side conviction.`
    } else if (!fiiBuying && !diiBuying) {
      insightTone = 'bearish'; insightIcon = '📉'
      sideText = `FII (₹${fiiNet} Cr) and DII (₹${diiNet} Cr) are both net sellers — strong same-side conviction to the downside.`
    } else {
      insightTone = 'neutral'; insightIcon = '⚖️'
      const buyer = fiiBuying ? 'FII' : 'DII'
      const seller = fiiBuying ? 'DII' : 'FII'
      sideText = `${buyer} is buying while ${seller} is selling — opposing flows, a mixed/net-out signal.`
    }

    let trendText = ''
    if (chartData.length >= 2) {
      const first = chartData[0]
      const last = chartData[chartData.length - 1]
      const fiiDelta = (last['Cum FII'] || 0) - (first['Cum FII'] || 0)
      const diiDelta = (last['Cum DII'] || 0) - (first['Cum DII'] || 0)
      const fiiDir = fiiDelta > 0 ? 'buying' : fiiDelta < 0 ? 'selling' : 'flat'
      const diiDir = diiDelta > 0 ? 'buying' : diiDelta < 0 ? 'selling' : 'flat'
      if (fiiDir === diiDir && fiiDir !== 'flat') {
        trendText = ` Over the last ${chartData.length} sessions, both are accelerating ${fiiDir} on a cumulative basis.`
      } else {
        trendText = ` Over the last ${chartData.length} sessions, cumulative FII is ${fiiDir} while DII is ${diiDir} — a reversing/diverging multi-day trend.`
      }
    }
    insightText = sideText + trendText
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      {insightText && <InsightBanner text={insightText} tone={insightTone} icon={insightIcon} />}
      {latest && (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            FII / DII — Latest ({latest.trade_date})
          </div>
          {/* CP-04: was a hand-rolled three-up grid with a one-off hero size and
              8px labels; now the shared MetricGrid/Metric shape with exactly one
              hero (FII cash net). */}
          <MetricGrid min={130}>
            <Metric
              label="FII Cash Net"
              value={`₹${latest.fii_net} Cr`}
              hero
              color={latest.fii_net >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
            />
            <Metric
              label="DII Cash Net"
              value={`₹${latest.dii_net} Cr`}
              color={latest.dii_net >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
            />
            <Metric
              label="FII Index Futures"
              value={`₹${latest.fii_index_futures_cr} Cr`}
            />
          </MetricGrid>
        </div>
      )}

      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          FII Futures &amp; Options Breakdown — Latest{latest ? ` (${latest.trade_date})` : ''}
        </div>
        {!latest ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1.5rem' }}>No data yet.</div>
        ) : !breakdownAvailable ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1.5rem' }}>
            Breakdown data not yet available — updates hourly.
          </div>
        ) : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
              {breakdownFields.map(f => {
                const val = latest[f.key]
                return (
                  <div key={f.key}>
                    <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '2px' }}>{f.label}</div>
                    <div style={{
                      fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 700,
                      color: val == null ? 'var(--text-muted)' : val >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)',
                    }}>
                      {val == null ? '--' : `₹${val} Cr`}
                    </div>
                  </div>
                )
              })}
            </div>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={breakdownData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#8A9CB5' }} interval={0} />
                <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                <Tooltip
                  contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }}
                  formatter={v => [`₹${v} Cr`, 'Net Flow']}
                />
                <Bar dataKey="value" radius={[3, 3, 0, 0]}>
                  {breakdownData.map((d, i) => (
                    <Cell key={i} fill={d.value >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </>
        )}
      </div>

      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          FII / DII Net Cash — Daily Bars + Cumulative Flow
        </div>
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height={240}>
            <ComposedChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
              <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} />
              <YAxis yAxisId="cum" orientation="right" tick={{ fontSize: 11, fill: '#94A3B8' }} />
              <Tooltip
                contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)' }}
                formatter={(v, name) => [`₹${v} Cr`, name]}
              />
              <Legend wrapperStyle={{ fontSize: 'var(--type-label)' }} />
              <Bar dataKey="FII" fill="#4FD1C5" radius={[3, 3, 0, 0]} />
              <Bar dataKey="DII" fill="#DD6B20" radius={[3, 3, 0, 0]} />
              <Line yAxisId="cum" dataKey="Cum FII" stroke="#4FD1C5" strokeWidth={1.5} strokeDasharray="5 3" dot={false} />
              <Line yAxisId="cum" dataKey="Cum DII" stroke="#DD6B20" strokeWidth={1.5} strokeDasharray="5 3" dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '2rem' }}>No history yet — accumulates daily.</div>
        )}
      </div>
    </div>
  )
}
