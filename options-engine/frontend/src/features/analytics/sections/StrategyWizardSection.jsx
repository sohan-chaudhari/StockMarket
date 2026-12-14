import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { fetchStrategyWizard } from '../../../services/analyticsApi'
import { getAuthHeaders } from '../../../services/authApi'
import AnalyticsMetric from '../AnalyticsMetric'
import RadialGauge from '../RadialGauge'
import { MetricGrid } from '../../../components/ui/Metric'

// Local fetch helper for sending the extra (currently backend-ignored)
// target_price / target_date / risk_tolerance query params, so the plumbing
// exists without editing the shared analyticsApi.js module (out of this
// agent's scope — see final report for the exact snippet to add there).
async function fetchStrategyWizardWithExtras(symbol, marketView, extraQuery) {
  const url = `/api/analytics/strategy-wizard/${symbol}?market_view=${marketView}&${extraQuery}`
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json', ...getAuthHeaders() } })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `GET ${url} failed: ${res.status}`)
  return json
}

const MARKET_VIEWS = [
  { key: 'BULLISH', label: 'Bullish' },
  { key: 'BEARISH', label: 'Bearish' },
  { key: 'NEUTRAL', label: 'Neutral' },
  { key: 'HIGH_IV', label: 'Expect Big Move' },
  { key: 'LOW_IV', label: 'Expect Range-Bound' },
]

// Standard call/put intrinsic value at a hypothetical underlying price,
// applied leg-by-leg to approximate a recommendation's P&L at the user's
// target price. This is pure client-side enrichment layered on top of the
// already-ranked recommendation list returned by the backend — the backend
// strategy-wizard endpoint does not know about target price/date/risk
// tolerance and is not asked to compute this; see note in final report.
function pnlAtTarget(legs, targetPrice) {
  if (!Array.isArray(legs) || legs.length === 0 || targetPrice == null || Number.isNaN(targetPrice)) return null
  let total = 0
  for (const leg of legs) {
    const strike = Number(leg.strike)
    const premium = Number(leg.premium)
    const qty = Number(leg.quantity) || 1
    if (!Number.isFinite(strike) || !Number.isFinite(premium)) return null
    const intrinsic = leg.option_type === 'CE'
      ? Math.max(0, targetPrice - strike)
      : Math.max(0, strike - targetPrice)
    // BUY: pay premium, receive intrinsic at expiry. SELL: receive premium, owe intrinsic.
    const legPnl = leg.side === 'SELL'
      ? (premium - intrinsic) * qty
      : (intrinsic - premium) * qty
    total += legPnl
  }
  return total
}

export default function StrategyWizardSection() {
  const symbol = useMarketStore(s => s.symbol)
  const setError = useAnalyticsStore(s => s.setError)
  const navigate = useNavigate()

  const [selectedView, setSelectedView] = useState(null)
  const [recommendations, setRecommendations] = useState([])
  const [busy, setBusy] = useState(false)

  // Section 6 gap: target price / risk tolerance. Sent to the backend as
  // extra query params (harmless — the endpoint currently ignores unknown
  // params) so the plumbing is ready if the backend is ever enhanced to use
  // them. The actual filtering/enrichment seen in this UI today is 100%
  // client-side, computed from the `legs` / `breakevens` / `max_loss_unlimited`
  // fields already present in each recommendation.
  //
  // A "Target Date" field used to sit alongside these two, but had zero
  // effect anywhere — not even client-side (unlike price/risk-tolerance,
  // which do drive real UI changes below) — because no recommendation
  // carries any expiry/date field to compare it against
  // (recommend_strategies() in strategy_wizard.py has no such field).
  // Removed rather than left as a control that visibly does nothing.
  const [targetPrice, setTargetPrice] = useState('')
  const [riskTolerance, setRiskTolerance] = useState('')

  const selectView = async (viewKey) => {
    setSelectedView(viewKey)
    setBusy(true)
    try {
      const params = new URLSearchParams()
      if (targetPrice !== '') params.set('target_price', targetPrice)
      if (riskTolerance !== '') params.set('risk_tolerance', riskTolerance)
      const extra = params.toString()
      const data = extra
        ? await fetchStrategyWizardWithExtras(symbol, viewKey, extra)
        : await fetchStrategyWizard(symbol, viewKey)
      setRecommendations(data.recommendations || data.results || [])
      setError(null)
    } catch (e) {
      setError(e.message)
      setRecommendations([])
    } finally {
      setBusy(false)
    }
  }

  const targetPriceNum = targetPrice !== '' ? Number(targetPrice) : null

  // Client-side re-ranking/filtering layer — does not call the backend again.
  const displayedRecommendations = useMemo(() => {
    let list = recommendations.map(rec => ({
      ...rec,
      _pnlAtTarget: targetPriceNum != null ? pnlAtTarget(rec.legs, targetPriceNum) : null,
      _deemphasize: riskTolerance === 'Low' && rec.max_loss_unlimited === true,
    }))
    return list
  }, [recommendations, targetPriceNum, riskTolerance])

  // Auto-default to NEUTRAL view on first mount so the Wizard shows
  // recommendations immediately instead of an empty "select your view" state.
  const autoFetchRef = useRef(false)
  useEffect(() => {
    if (autoFetchRef.current) return
    if (!symbol) return
    autoFetchRef.current = true
    selectView('NEUTRAL')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Strategy Wizard
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
          {MARKET_VIEWS.map(v => (
            <button
              key={v.key}
              onClick={() => selectView(v.key)}
              disabled={busy}
              style={{
                fontSize: 'var(--type-label)', padding: '0.4rem 0.75rem', borderRadius: '6px',
                background: selectedView === v.key ? 'rgba(74,127,179,0.18)' : 'rgba(255,255,255,0.04)',
                border: selectedView === v.key ? '1px solid rgba(74,127,179,0.4)' : '1px solid var(--color-border)',
                color: selectedView === v.key ? 'var(--color-accent-blue)' : '#94A3B8',
                cursor: busy ? 'default' : 'pointer', fontFamily: 'var(--font-mono)',
              }}>
              {v.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
          <label style={labelStyle}>
            Target Price
            <input
              type="number"
              placeholder="e.g. 24500"
              value={targetPrice}
              onChange={e => setTargetPrice(e.target.value)}
              style={inputStyle}
            />
          </label>
          <label style={labelStyle}>
            Risk Tolerance
            <select value={riskTolerance} onChange={e => setRiskTolerance(e.target.value)} style={inputStyle}>
              <option value="" style={{ background: 'var(--color-bg-primary)', color: '#E2E8F0' }}>--</option>
              <option value="Low" style={{ background: 'var(--color-bg-primary)', color: '#E2E8F0' }}>Low</option>
              <option value="Medium" style={{ background: 'var(--color-bg-primary)', color: '#E2E8F0' }}>Medium</option>
              <option value="High" style={{ background: 'var(--color-bg-primary)', color: '#E2E8F0' }}>High</option>
            </select>
          </label>
        </div>
        <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', marginTop: '0.4rem', maxWidth: '640px' }}>
          These refine the list below on the client (P&amp;L-at-target column, low-risk de-emphasis) using data
          already in each recommendation. The backend ranking itself is still by category + probability of
          profit only — target price/risk tolerance are also sent as query params for a future backend
          enhancement, but no server-side logic uses them yet.
        </div>
      </div>

      {!selectedView && (
        <div className="glass-panel panel panel--compact" style={{color: 'var(--text-muted)', fontSize: 'var(--type-sm)'}}>
          Select your market view to get strategy recommendations.
        </div>
      )}

      {busy && (
        <div className="glass-panel panel panel--compact" style={{color: 'var(--text-muted)', fontSize: 'var(--type-sm)'}}>
          Analyzing strategies…
        </div>
      )}

      {!busy && selectedView && recommendations.length === 0 && (
        <div className="glass-panel panel panel--compact" style={{color: 'var(--text-muted)', fontSize: 'var(--type-sm)'}}>
          No materializable strategies found for this view right now.
        </div>
      )}

      {!busy && displayedRecommendations.map((rec, i) => (
        <div key={`${rec.template_name}-${i}`} className="glass-panel panel panel--compact"
          style={{ opacity: rec._deemphasize ? 0.45 : 1 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.6rem' }}>
            <div>
              <div style={{ fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0' }}>{rec.template_name}</div>
              <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', marginTop: '0.2rem', maxWidth: '520px' }}>{rec.description}</div>
              {rec._deemphasize && (
                <div style={{ fontSize: 'var(--type-micro)', color: 'var(--color-warning)', marginTop: '0.2rem' }}>
                  De-emphasized: unlimited max loss, outside your Low risk tolerance
                </div>
              )}
            </div>
            <button
              onClick={() => navigate('/analytics/strategy-builder', {
                state: { wizardImport: rec.legs, wizardName: rec.template_name },
              })}
              style={{
                fontSize: 'var(--type-label)', padding: '0.35rem 0.7rem', borderRadius: '6px',
                whiteSpace: 'nowrap', flexShrink: 0, marginLeft: '0.75rem',
                background: 'rgba(74,127,179,0.12)', border: '1px solid rgba(74,127,179,0.3)',
                color: 'var(--color-accent-blue)', cursor: 'pointer', fontFamily: 'var(--font-mono)',
              }}>
              Go to Builder
            </button>
          </div>

          <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <RadialGauge value={rec.probability_of_profit} label="POP" />
            <MetricGrid min={150} style={{ flex: 1, minWidth: '340px' }}>
              <AnalyticsMetric
                label="Max Profit"
                value={rec.max_profit_unlimited ? 'UNLIMITED' : rec.max_profit}
                color="var(--signal-bullish)"
              />
              <AnalyticsMetric
                label="Max Loss"
                value={rec.max_loss_unlimited ? 'UNLIMITED' : rec.max_loss}
                color="var(--signal-bearish)"
              />
              <AnalyticsMetric label="Net Premium" value={rec.net_premium} />
              <AnalyticsMetric label="Breakevens" value={(rec.breakevens || []).join(', ') || '--'} />
              {typeof rec.iv_fit_score === 'number' && rec.iv_fit_score !== 0 && (
                <AnalyticsMetric
                  label="IV Regime Fit"
                  value={rec.iv_fit_score > 0 ? `+${rec.iv_fit_score.toFixed(1)}` : rec.iv_fit_score.toFixed(1)}
                  color={rec.iv_fit_score > 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
                />
              )}
              {rec._pnlAtTarget != null && (
                <AnalyticsMetric
                  label="P&L at Your Target"
                  value={Math.round(rec._pnlAtTarget * 100) / 100}
                  color={rec._pnlAtTarget >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
                />
              )}
            </MetricGrid>
          </div>

          {(rec.legs || []).length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.7rem', paddingTop: '0.6rem', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
              {rec.legs.map((leg, li) => (
                <span key={li} style={{
                  fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', padding: '0.2rem 0.5rem', borderRadius: '4px',
                  background: leg.side === 'SELL' ? 'rgba(232,145,145,0.10)' : 'rgba(92,214,138,0.10)',
                  color: leg.side === 'SELL' ? 'var(--signal-bearish)' : 'var(--signal-bullish)',
                  border: `1px solid ${leg.side === 'SELL' ? 'rgba(232,145,145,0.25)' : 'rgba(92,214,138,0.25)'}`,
                }}>
                  {leg.side} {leg.strike}{leg.option_type} × {leg.quantity}
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

const labelStyle = {
  display: 'flex', flexDirection: 'column', gap: '0.25rem',
  fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase',
}
const inputStyle = {
  fontSize: 'var(--type-label)', padding: '0.3rem 0.4rem', borderRadius: '4px', width: '140px',
  background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', color: '#E2E8F0',
  fontFamily: 'var(--font-mono)', textTransform: 'none',
}
