import { useState, useEffect } from 'react'
import client from '../../api/client'
import DisclosureNote from '../DisclosureNote'
import Loader from '../ui/Loader'
import DistributionBellCurve from '../viz/DistributionBellCurve'
import { theme } from '../../lib/theme'

const TIER_COLOR = {
  Top: theme.positive.base,
  Good: theme.accent.light,
  Average: theme.warning.base,
  Weak: theme.negative.base,
  AVOID: theme.negative.base,
  INSUFFICIENT_DATA: theme.text.muted,
  // Legacy tier-2.x names (historical rows only)
  Elite: theme.positive.base,
  Excellent: theme.positive.light,
}

const PILLAR_LABEL = {
  downside: 'Downside / risk',
  consistency: 'Consistency',
  risk_adjusted: 'Risk-adjusted',
  cost: 'Cost',
  data_capacity: 'Data / capacity',
}

function PillarBar({ label, value }) {
  const na = value == null
  const pct = na ? 0 : Math.min(100, Math.max(0, value))
  const color = na ? theme.text.muted : pct >= 70 ? theme.positive.base : pct >= 50 ? theme.accent.light : pct >= 35 ? theme.warning.base : theme.negative.base
  return (
    <div style={{ marginBottom: '0.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>{label}</span>
        <span style={{ fontSize: '0.75rem', fontWeight: 600, fontFamily: 'var(--font-mono)', color }}>
          {na ? 'n/a' : value.toFixed(1)}
        </span>
      </div>
      <div style={{ height: '4px', borderRadius: '2px', background: 'rgba(255,255,255,0.06)' }}>
        <div style={{ height: '4px', borderRadius: '2px', background: color, width: `${pct}%` }} />
      </div>
    </div>
  )
}

function TierChip({ tier }) {
  const color = TIER_COLOR[tier] || TIER_COLOR.INSUFFICIENT_DATA
  return (
    <span
      role="status"
      aria-label={`Quality tier: ${tier}`}
      style={{
        display: 'inline-flex', alignItems: 'center', padding: '0.3rem 0.9rem',
        borderRadius: '6px', fontSize: '1.05rem', fontWeight: 700,
        fontFamily: 'var(--font-mono)', color,
        background: 'rgba(255,255,255,0.04)', border: `1px solid ${color}`,
      }}
    >
      {tier}
    </span>
  )
}

/**
 * Category-relative fund quality tier + tenure + closure-risk overlay (ADR-028).
 * A quality descriptor, not a return forecast; not a SEBI rating.
 */
export default function QualityTierCard({ schemeCode }) {
  const [data, setData] = useState(null)
  const [status, setStatus] = useState('loading')

  useEffect(() => {
    let alive = true
    setStatus('loading')
    client.get(`/funds/${schemeCode}/quality-tier`)
      .then((r) => { if (alive) { setData(r.data); setStatus('ok') } })
      .catch((e) => {
        if (!alive) return
        setStatus(e?.response?.status === 503 ? 'unavailable' : 'error')
      })
    return () => { alive = false }
  }, [schemeCode])

  const card = {
    border: '1px solid var(--color-border, rgba(255,255,255,0.1))',
    borderRadius: '10px', padding: '1rem', marginBottom: '1rem',
    background: 'var(--color-bg-elevated, rgba(255,255,255,0.02))',
  }

  if (status === 'loading') {
    return <div style={card}><Loader size={26} label="Loading quality tier…" /></div>
  }
  if (status === 'unavailable') {
    return <div style={card}><span style={{ color: 'var(--color-text-secondary)' }}>Quality tier temporarily unavailable (data not certified).</span></div>
  }
  if (status === 'error' || !data) {
    return <div style={card}><span style={{ color: 'var(--color-text-secondary)' }}>Quality tier unavailable.</span></div>
  }

  const pillars = data.pillars || {}
  const tenure = data.tenure || {}
  const closure = data.closure_risk
  const shownTier = data.tier_display || data.tier
  const grouped = data.tier_display && data.tier_display !== data.tier

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <TierChip tier={shownTier} />
          {grouped && (
            <span style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)' }}
                  title="Underlying engine tier (4-tier ranking)">
              engine: {data.tier}
            </span>
          )}
          {data.tier_score != null && (
            <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', fontFamily: 'var(--font-mono)' }}>
              score {data.tier_score}
            </span>
          )}
          {data.is_capped && (
            <span style={{ fontSize: '0.7rem', color: theme.warning.base }} title="Capped by absolute quality gate">capped</span>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
          {closure?.flag && (
            <span
              title={`${closure.disclosure || ''} Probability ${closure.probability} over ${closure.horizon_days} days.`}
              style={{
                padding: '0.2rem 0.6rem', borderRadius: '5px', fontSize: '0.72rem', fontWeight: 700,
                color: closure.flag === 'AT_RISK' ? theme.negative.base : theme.warning.base,
                border: `1px solid ${closure.flag === 'AT_RISK' ? theme.negative.base : theme.warning.base}`,
              }}
            >
              {closure.flag === 'AT_RISK' ? 'At risk of closure' : 'Closure watch'}
            </span>
          )}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.5rem 1.5rem', marginTop: '0.9rem' }}>
        <div>
          {Object.keys(PILLAR_LABEL).map((k) => (
            <PillarBar key={k} label={PILLAR_LABEL[k]} value={pillars[k]} />
          ))}
        </div>
        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
          {tenure.recommended_tenure_days && (
            <p style={{ margin: '0 0 0.4rem' }}>
              Suggested minimum holding period ≈ <b>{Math.round(tenure.recommended_tenure_days / 365.25 * 10) / 10}y</b> — from risk and tier stability.
            </p>
          )}
          {tenure.certifiability && (
            <p style={{ margin: '0 0 0.4rem' }}>
              Stability certifiability: <b>{tenure.certifiability.reason}</b>.
            </p>
          )}
          {closure && (
            <p style={{ margin: 0 }}>
              Closure model {closure.model_name} AUC {closure.auc}
              {closure.auc_ci_low != null ? ` (95% CI ${closure.auc_ci_low}–${closure.auc_ci_high})` : ''}.
            </p>
          )}
        </div>
      </div>

      {data.tier_score != null && (
        <div style={{ marginTop: '0.9rem' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
            Where this fund sits in the forced distribution (tier score 0–100; the engine's <em>Average</em> band is folded into <em>Weak</em> for display)
          </div>
          <DistributionBellCurve
            percentile={data.tier_score}
            bands={[
              { key: 'Weak', label: 'Weak', from: 0, to: 32.5, color: theme.negative.base },
              { key: 'Good', label: 'Good', from: 32.5, to: 67.5, color: theme.accent.base },
              { key: 'Top', label: 'Top', from: 67.5, to: 100, color: theme.positive.base },
            ]}
          />
        </div>
      )}

      {data.veto_flags?.length > 0 && (
        <p style={{ margin: '0.6rem 0 0', fontSize: '0.75rem', color: theme.negative.base }}>
          {data.avoid_note} Flags: {data.veto_flags.join(', ')}.
        </p>
      )}

      <div style={{ marginTop: '0.7rem' }}>
        <DisclosureNote asOf={data.as_of_date} source="AMFI, NSE TRI, fund disclosures" />
      </div>

      <details style={{ marginTop: '0.7rem' }}>
        <summary style={{ cursor: 'pointer', fontSize: '0.72rem', color: 'var(--color-text-secondary)' }}>Disclosures</summary>
        <p style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)', margin: '0.4rem 0 0' }}>{data.disclaimer}</p>
        <p style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)', margin: '0.3rem 0 0' }}>{data.tier_note}</p>
        {data.tier_display_note && (
          <p style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)', margin: '0.3rem 0 0' }}>{data.tier_display_note}</p>
        )}
        {closure?.disclosure && (
          <p style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)', margin: '0.3rem 0 0' }}>{closure.disclosure}</p>
        )}
        <p style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)', margin: '0.3rem 0 0' }}>{data.standard_warning}</p>
      </details>
    </div>
  )
}
