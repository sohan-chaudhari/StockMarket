import { Link } from 'react-router-dom'
import { Badge } from '../ui'
import FactorBar from './FactorBar'

const LIQUIDITY_FREEDOM = { HIGH: 0, MEDIUM: 50, LOW: 100 }
const RESILIENCE = { BUY_MORE: 100, STAY: 60, SELL_PARTIAL: 25, SELL_ALL: 0 }

const clamp01 = (v) => Math.max(0, Math.min(100, Math.round(v)))

function readable(value, fallback = '—') {
  if (value == null || value === '') return fallback
  return String(value).replace(/_/g, ' ').toLowerCase()
}

/**
 * Illustrative 4-factor read derived ONLY from the stored investor_dna vector.
 * Every input (risk_score, horizon, equity_comfort, liquidity_need,
 * market_volatility_reaction) comes from the persisted profile, so what is
 * shown equals what is stored. Indicative, not a psychometric assessment.
 */
function deriveDnaRead(dna) {
  const d = dna || {}
  const horizon = Number(d.investment_horizon_years ?? 10)
  const equity = Math.max(0, Math.min(100, Number(d.equity_comfort ?? 50)))
  const riskScore = clamp01(Number(d.risk_score ?? 50))
  const liquidityFreedom = LIQUIDITY_FREEDOM[d.liquidity_need] ?? 50
  const resilience = RESILIENCE[d.market_volatility_reaction] ?? 50

  const risk_tolerance = riskScore
  const loss_aversion = clamp01(100 - resilience)
  const financial_mastery = clamp01(
    (Math.min(horizon, 20) / 20) * 50 + (equity / 100) * 30 + (liquidityFreedom / 100) * 20,
  )
  const overconfidence = clamp01(50 + (equity / 100 - Math.min(horizon, 20) / 20) * 50)

  let persona = 'Balanced Strategist'
  if (risk_tolerance >= 70 && loss_aversion < 50) persona = 'Bold Growth Seeker'
  else if (risk_tolerance >= 70 && loss_aversion >= 50) persona = 'Disciplined Growth Investor'
  else if (risk_tolerance < 40 && loss_aversion >= 60) persona = 'Capital Protector'
  else if (risk_tolerance < 40 && loss_aversion < 50) persona = 'Cautious Compounder'

  return {
    riskScore,
    horizon,
    equity,
    liquidity: d.liquidity_need,
    reaction: d.market_volatility_reaction,
    persona,
    factors: [
      { key: 'risk_tolerance', label: 'Risk tolerance', value: risk_tolerance, hint: 'Stored overall risk score' },
      { key: 'financial_mastery', label: 'Financial mastery', value: financial_mastery, hint: 'Stored horizon, equity comfort and liquidity' },
      { key: 'loss_aversion', label: 'Loss aversion', value: loss_aversion, hint: 'Derived from your stored market reaction' },
      { key: 'overconfidence', label: 'Overconfidence', value: overconfidence, hint: 'Stored equity appetite vs stored horizon' },
    ],
  }
}

export default function DnaResult({ dna }) {
  const read = deriveDnaRead(dna)

  const stored = [
    { label: 'Risk score', value: `${read.riskScore}/100` },
    { label: 'Investment horizon', value: `${read.horizon} years` },
    { label: 'Equity comfort', value: `${read.equity}%` },
    { label: 'Liquidity need', value: readable(read.liquidity) },
    { label: 'Market reaction', value: readable(read.reaction) },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border border-[rgba(74,127,179,0.25)] bg-[rgba(74,127,179,0.06)] p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="label-md">Your persona</div>
            <div className="mt-1 text-[1.05rem] font-semibold text-[#E5E7EB]">{read.persona}</div>
          </div>
          <Badge variant="blue" size="md">{read.riskScore}/100</Badge>
        </div>
        <p className="mt-2 text-[0.8rem] leading-relaxed text-[#94A3B8]">
          Read back from your saved Investor DNA — every figure below is what is stored on your profile.
        </p>
      </div>

      <div className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-4">
        <div className="label-md mb-3">Stored profile</div>
        <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
          {stored.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-3 text-[0.85rem]">
              <span className="text-[#8A9CB5]">{row.label}</span>
              <span className="font-medium text-[#E5E7EB]">{row.value}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3.5">
        {read.factors.map((f) => <FactorBar key={f.key} {...f} />)}
      </div>

      <p className="text-[0.75rem] leading-relaxed text-[#8A9CB5]">
        This 4-factor read is indicative, not a psychometric assessment. It is derived from the values
        stored in your profile and drives your fund suitability screen but never overrides the mathematics.{' '}
        <Link to="/methodology" className="text-[#7BA8D0] no-underline hover:text-[#AEC0D8]">
          How we compute it →
        </Link>
      </p>
    </div>
  )
}
