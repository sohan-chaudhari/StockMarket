import { useState, useEffect, useRef } from 'react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'
import client from '../api/client'
import { useApiQuery } from '../lib/query'
import Layout from '../components/Layout'
import GoalTimeline from '../components/GoalTimeline'
import AmountInput from '../components/inputs/AmountInput'
import SipInput from '../components/inputs/SipInput'
import { Panel, Button, Badge, MetricCard, SkeletonLoader } from '../components/ui'
import userMessage from '../lib/apiError'
import { theme } from '../lib/theme'
import { toNum } from '../lib/format'

const GOAL_TYPES = [
  { value: 'RETIREMENT', label: 'Retirement' },
  { value: 'EDUCATION', label: 'Education' },
  { value: 'HOME_PURCHASE', label: 'Home Purchase' },
  { value: 'EMERGENCY_FUND', label: 'Emergency Fund' },
  { value: 'CUSTOM', label: 'Custom Goal' },
]

const FEASIBILITY_VARIANT = {
  feasible: 'green',
  aggressive: 'amber',
  infeasible: 'red',
}

function inr(v) {
  if (v == null) return '—'
  const n = Number(v)
  if (n >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`
  if (n >= 100000) return `₹${(n / 100000).toFixed(2)} L`
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
}

function Field({ label, value, onChange, type = 'number', step = '1', min, suffix }) {
  return (
    <div>
      <label className="label-md mb-1.5 block">{label}</label>
      <div className="relative">
        <input type={type} step={step} min={min} className="input-glass" value={value} onChange={e => onChange(e.target.value)} />
        {suffix && (
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[0.75rem] text-[#8A9CB5]">{suffix}</span>
        )}
      </div>
    </div>
  )
}

function ValueField({ label, children }) {
  return (
    <div>
      <label className="label-md mb-1.5 block">{label}</label>
      {children}
    </div>
  )
}

export default function GoalPlanner() {
  const [form, setForm] = useState({
    goal_type: 'RETIREMENT',
    target_corpus_today: 10000000,
    years_to_goal: '25',
    existing_investment: 0,
    expected_cagr: '12',
    inflation_rate: '6',
    monthly_sip: '',
    start_date: new Date().toISOString().split('T')[0],
  })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // UX-028: the planner started from hard-coded defaults, so the user re-entered a target, a horizon
  // and a corpus the platform already knew. It now pre-fills from the primary goal (the same
  // `['investor-profile']` cache the dashboard and Goals page use) — and only once, so it never
  // overwrites something the user has typed.
  const profileQuery = useApiQuery(['investor-profile'], '/investor/profile', undefined, {
    staleTime: 5 * 60 * 1000,
  })
  const prefilledRef = useRef(false)
  useEffect(() => {
    if (prefilledRef.current) return
    const data = profileQuery.data
    if (!data) return
    prefilledRef.current = true
    const goals = Array.isArray(data.goals) ? data.goals : []
    const goal = goals.find((g) => g.is_primary) || goals[0]
    if (!goal) return
    setForm((f) => ({
      ...f,
      target_corpus_today: goal.target_amount ?? f.target_corpus_today,
      years_to_goal: goal.years_remaining != null
        ? String(Math.round(Number(goal.years_remaining)))
        : f.years_to_goal,
      existing_investment: goal.current_corpus ?? f.existing_investment,
      monthly_sip: goal.monthly_sip_allocation ?? f.monthly_sip,
      goal_type: goal.goal_type || f.goal_type,
    }))
  }, [profileQuery.data])

  const set = (k) => (v) => setForm(f => ({ ...f, [k]: v }))

  async function run() {
    setLoading(true)
    setError('')
    setResult(null)
    try {
      const body = {
        goal_type: form.goal_type,
        target_corpus_today: toNum(form.target_corpus_today) ?? 0,
        years_to_goal: toNum(form.years_to_goal) ?? 0,
        existing_investment: toNum(form.existing_investment) ?? 0,
        expected_cagr: (toNum(form.expected_cagr) ?? 0) / 100,
        inflation_rate: (toNum(form.inflation_rate) ?? 0) / 100,
      }
      if (form.monthly_sip !== '' && form.monthly_sip != null) body.monthly_sip = toNum(form.monthly_sip) ?? 0
      const r = await client.post('/funds/goal-plan', body)
      setResult(r.data)
    } catch (err) {
      setError(userMessage(err, 'Goal plan computation failed'))
    } finally {
      setLoading(false)
    }
  }

  const sensChart = result?.sensitivity?.map(row => ({
    cagr: `${Number(row.cagr_pct).toFixed(0)}%`,
    sip: Math.round(row.required_monthly_sip),
  })) ?? []

  const horizonDate = (() => {
    const start = new Date(form.start_date)
    if (Number.isNaN(start.getTime())) return null
    const years = parseFloat(form.years_to_goal || '0')
    if (!Number.isFinite(years) || years <= 0) return null
    return new Date(start.getTime() + years * 365.25 * 24 * 3600 * 1000)
  })()

  return (
    <Layout>
      <div className="mb-6">
        <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">Goal Planner</h1>
        <p className="text-[0.8rem] text-[#94A3B8] mt-1">
          Compute inflation-adjusted corpus, required SIP/lumpsum, and sensitivity analysis
        </p>
      </div>

      {/* Goal type selector */}
      <Panel title="Goal Type" className="animate-fade-in mb-4">
        <div className="flex flex-wrap gap-2">
          {GOAL_TYPES.map(g => (
            <Button
              key={g.value}
              variant={form.goal_type === g.value ? 'primary' : 'ghost'}
              onClick={() => set('goal_type')(g.value)}
            >
              {g.label}
            </Button>
          ))}
        </div>
      </Panel>

      {/* Parameters */}
      <Panel title="Parameters" className="animate-fade-in mb-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <ValueField label="Target Corpus Today (₹)">
            <AmountInput
              id="goal-target-corpus"
              value={form.target_corpus_today}
              onChange={set('target_corpus_today')}
              placeholder="1,00,00,000"
            />
          </ValueField>
          <Field label="Years to Goal" value={form.years_to_goal} onChange={set('years_to_goal')} min="1" />
          <ValueField label="Existing Investment (₹)">
            <AmountInput
              id="goal-existing-investment"
              value={form.existing_investment}
              onChange={set('existing_investment')}
              placeholder="0"
            />
          </ValueField>
          <Field label="Started Investing On" value={form.start_date} onChange={set('start_date')} type="date" />
          <Field label="Expected CAGR" value={form.expected_cagr} onChange={set('expected_cagr')} step="0.1" suffix="%" />
          <Field label="Inflation Rate" value={form.inflation_rate} onChange={set('inflation_rate')} step="0.1" suffix="%" />
          <ValueField label="Monthly SIP (optional)">
            <SipInput
              id="goal-monthly-sip"
              value={form.monthly_sip}
              onChange={set('monthly_sip')}
            />
          </ValueField>
        </div>

        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" size="md" onClick={run} disabled={loading}>
            {loading ? 'Computing…' : 'Compute Goal Plan'}
          </Button>
          {form.monthly_sip && (
            <span className="text-[0.7rem] text-[#8A9CB5]">SIP provided → will compute required CAGR</span>
          )}
        </div>
        {error && <p className="mt-2 text-[0.75rem] text-[#E89191]">{error}</p>}
      </Panel>

      {loading && !result && (
        <Panel className="animate-fade-in"><SkeletonLoader lines={4} /></Panel>
      )}

      {result && (
        <>
          {/* Key results */}
          <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <MetricCard
              index={0}
              label="Inflation-Adjusted Target"
              value={inr(result.inflation_adjusted_corpus)}
              changeLabel={`in ${result.years_to_goal} years`}
              color="blue"
            />
            <MetricCard
              index={1}
              label="Required Monthly SIP"
              value={inr(result.required_monthly_sip)}
              changeLabel={`at ${result.expected_cagr_pct}% CAGR`}
              color="green"
            />
            <MetricCard
              index={2}
              label="Lumpsum Alternative"
              value={inr(result.required_lumpsum_today)}
              changeLabel="invest once today"
            />
            {result.required_cagr_for_given_sip_pct != null && (
              <MetricCard
                index={3}
                label="Required CAGR for SIP"
                value={`${result.required_cagr_for_given_sip_pct.toFixed(2)}%`}
                changeLabel="to meet goal with given SIP"
                color={result.required_cagr_for_given_sip_pct > 15 ? 'amber' : 'green'}
              />
            )}
          </div>

          {/* Feasibility */}
          {result.feasibility_note && (
            <Panel className="animate-fade-in mb-4">
              <div className="flex items-center gap-3">
                <Badge variant={FEASIBILITY_VARIANT[result.feasibility] || 'default'} size="md">
                  {result.feasibility}
                </Badge>
                <span className="text-[0.85rem] leading-relaxed text-[#94A3B8]">{result.feasibility_note}</span>
              </div>
            </Panel>
          )}

          {/* Goal timeline: invested → today → horizon */}
          {horizonDate && (
            <GoalTimeline
              className="animate-fade-in mb-4"
              startDate={form.start_date}
              horizonDate={horizonDate}
              status={result.feasibility}
            />
          )}

          {/* Sensitivity chart */}
          {sensChart.length > 0 && (
            <Panel title="Sensitivity" subtitle="Monthly SIP required at different return rates" className="animate-fade-in mb-4">
              <div role="img" aria-label="Goal sensitivity bar chart: monthly SIP required at different return rates">
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={sensChart} margin={{ top: 4, right: 8, left: 8, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
                    <XAxis dataKey="cagr" tickLine={false} />
                    <YAxis tickLine={false} axisLine={false} tickFormatter={v => inr(v)} width={68} />
                    <Tooltip formatter={v => inr(v)} />
                    <Bar dataKey="sip" name="Monthly SIP" fill={theme.accent.base} radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          )}

          {/* Sensitivity table */}
          {result.sensitivity?.length > 0 && (
            <Panel title="Sensitivity Table" bodyFlush className="animate-fade-in">
              <div className="overflow-x-auto">
                <table className="matrix-table" aria-label="Goal sensitivity: CAGR, monthly SIP and lumpsum alternative">
                  <caption className="sr-only">Goal sensitivity: CAGR, monthly SIP and lumpsum alternative</caption>
                  <thead>
                    <tr>
                      {['CAGR', 'Monthly SIP', 'Lumpsum Alt'].map((h, i) => (
                        <th key={h} scope="col" style={{ textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.sensitivity.map((row, i) => (
                      <tr key={i}>
                        <td className="num font-semibold text-[#E5E7EB]">{Number(row.cagr_pct).toFixed(0)}%</td>
                        <td className="num text-right" style={{ color: theme.accent.light, fontWeight: 600 }}>{inr(row.required_monthly_sip)}</td>
                        <td className="num text-right text-[#94A3B8]">{inr(row.lumpsum_today)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
    </Layout>
  )
}
