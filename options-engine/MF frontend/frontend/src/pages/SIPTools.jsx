import { useState } from 'react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import client from '../api/client'
import Layout from '../components/Layout'
import AmountInput from '../components/inputs/AmountInput'
import SipInput from '../components/inputs/SipInput'
import { Panel, Button, MetricCard } from '../components/ui'
import { theme } from '../lib/theme'
import userMessage from '../lib/apiError'
import { toNum } from '../lib/format'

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

const SEBI_CATEGORIES = [
  'Large Cap Fund', 'Mid Cap Fund', 'Small Cap Fund', 'Flexi Cap Fund',
  'Multi Cap Fund', 'ELSS', 'Index Fund', 'ETF', 'Balanced Advantage Fund',
  'Aggressive Hybrid Fund', 'Conservative Hybrid Fund',
  'Short Duration Fund', 'Medium Duration Fund', 'Corporate Bond Fund',
  'Credit Risk Fund', 'Liquid Fund', 'Overnight Fund', 'Gilt Fund',
]

const TAX_BRACKETS = ['5', '10', '20', '30']

function SIPStepUp() {
  const [form, setForm] = useState({
    initial_monthly_sip: 10000,
    annual_return_pct: '12',
    investment_horizon_years: '20',
    step_up_pct: '10',
  })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const set = k => v => setForm(f => ({ ...f, [k]: v }))

  async function run() {
    setLoading(true); setError(''); setResult(null)
    try {
      const r = await client.post('/funds/sip-stepup', {
        initial_monthly_sip: toNum(form.initial_monthly_sip) ?? 0,
        annual_return_pct: toNum(form.annual_return_pct) ?? 0,
        investment_horizon_years: toNum(form.investment_horizon_years) ?? 0,
        step_up_pct: toNum(form.step_up_pct) ?? 0,
      })
      setResult(r.data)
    } catch (err) { setError(userMessage(err, 'Computation failed')) }
    finally { setLoading(false) }
  }

  const chartData = result?.yearly_snapshots?.map(y => ({
    year: `Y${y.year}`, stepup: Math.round(y.corpus_stepup), flat: Math.round(y.corpus_flat),
  })) ?? []

  return (
    <div className="flex flex-col gap-4">
      <Panel title="SIP Step-Up Calculator" subtitle="Annual step-up SIP increases your monthly SIP each year, significantly boosting terminal corpus." className="animate-fade-in">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <ValueField label="Initial Monthly SIP (₹)">
            <SipInput
              id="stepup-initial-sip"
              value={form.initial_monthly_sip}
              onChange={set('initial_monthly_sip')}
            />
          </ValueField>
          <Field label="Expected Return" value={form.annual_return_pct} onChange={set('annual_return_pct')} step="0.5" suffix="%" />
          <Field label="Horizon (Years)" value={form.investment_horizon_years} onChange={set('investment_horizon_years')} min="1" />
          <Field label="Annual Step-Up" value={form.step_up_pct} onChange={set('step_up_pct')} step="1" suffix="%" />
        </div>
        <div className="mt-4">
          <Button variant="primary" size="md" onClick={run} disabled={loading}>
            {loading ? 'Computing…' : 'Calculate'}
          </Button>
        </div>
        {error && <p className="mt-2 text-[0.75rem] text-[#E89191]">{error}</p>}
      </Panel>

      {result && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <MetricCard index={0} label="Step-Up Corpus" value={inr(result.final_corpus_stepup)} color="green" />
            <MetricCard index={1} label="Flat SIP Corpus" value={inr(result.final_corpus_flat)} />
            <MetricCard index={2} label="Step-Up Benefit" value={inr(result.stepup_benefit)} color="green" />
            <MetricCard
              index={3}
              label="Benefit %"
              value={result.stepup_benefit_pct != null ? `${result.stepup_benefit_pct.toFixed(1)}%` : '—'}
              color="blue"
            />
          </div>

          {chartData.length > 0 && (
            <Panel title="Corpus Growth Over Time" className="animate-fade-in">
              <div role="img" aria-label="Corpus growth line chart: step-up SIP versus flat SIP over time">
                <ResponsiveContainer width="100%" height={220}>
                  <LineChart data={chartData} margin={{ top: 4, right: 8, left: 8, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
                    <XAxis dataKey="year" interval={Math.max(0, Math.floor(chartData.length / 8) - 1)} tickLine={false} />
                    <YAxis tickLine={false} axisLine={false} tickFormatter={v => inr(v)} width={68} />
                    <Tooltip formatter={v => inr(v)} />
                    <Legend />
                    <Line type="monotone" dataKey="stepup" name="Step-Up SIP" stroke={theme.accent.base} strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="flat" name="Flat SIP" stroke={theme.text.muted} strokeWidth={1.5} dot={false} strokeDasharray="4 4" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

function TaxImpact() {
  const [form, setForm] = useState({
    investment_amount: 100000,
    final_value: 150000,
    holding_months: '18',
    category_name: 'Large Cap Fund',
    investor_tax_bracket_pct: '30',
    other_ltcg_gains_this_fy: 0,
  })
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const set = k => v => setForm(f => ({ ...f, [k]: v }))

  async function run() {
    setLoading(true); setError(''); setResult(null)
    try {
      const r = await client.post('/funds/tax-impact', {
        investment_amount: toNum(form.investment_amount) ?? 0,
        final_value: toNum(form.final_value) ?? 0,
        holding_months: toNum(form.holding_months) ?? 0,
        category_name: form.category_name,
        investor_tax_bracket_pct: toNum(form.investor_tax_bracket_pct) ?? 0,
        other_ltcg_gains_this_fy: toNum(form.other_ltcg_gains_this_fy) ?? 0,
      })
      setResult(r.data)
    } catch (err) { setError(userMessage(err, 'Tax computation failed')) }
    finally { setLoading(false) }
  }

  return (
    <div className="flex flex-col gap-4">
      <Panel title="Tax Impact Calculator" subtitle="India FY2024-25: Equity LTCG 12.5% (gains > ₹1.25L), STCG 20%, Debt slab rate (Finance Act 2023)." className="animate-fade-in">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <ValueField label="Investment Amount (₹)">
            <AmountInput
              id="tax-investment-amount"
              value={form.investment_amount}
              onChange={set('investment_amount')}
              placeholder="1,00,000"
            />
          </ValueField>
          <ValueField label="Redemption Value (₹)">
            <AmountInput
              id="tax-final-value"
              value={form.final_value}
              onChange={set('final_value')}
              placeholder="1,50,000"
            />
          </ValueField>
          <Field label="Holding Period (months)" value={form.holding_months} onChange={set('holding_months')} min="1" />
          <div>
            <label className="label-md mb-1.5 block">Fund Category</label>
            <select className="input-glass cursor-pointer" value={form.category_name} onChange={e => set('category_name')(e.target.value)}>
              {SEBI_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className="label-md mb-1.5 block">Tax Bracket</label>
            <select className="input-glass cursor-pointer" value={form.investor_tax_bracket_pct} onChange={e => set('investor_tax_bracket_pct')(e.target.value)}>
              {TAX_BRACKETS.map(b => <option key={b} value={b}>{b}%</option>)}
            </select>
          </div>
          <ValueField label="Other LTCG This FY (₹)">
            <AmountInput
              id="tax-other-ltcg"
              value={form.other_ltcg_gains_this_fy}
              onChange={set('other_ltcg_gains_this_fy')}
              placeholder="0"
            />
          </ValueField>
        </div>
        <div className="mt-4">
          <Button variant="primary" size="md" onClick={run} disabled={loading}>
            {loading ? 'Computing…' : 'Calculate Tax'}
          </Button>
        </div>
        {error && <p className="mt-2 text-[0.75rem] text-[#E89191]">{error}</p>}
      </Panel>

      {result && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <MetricCard index={0} label="Gain Type" value={result.gain_type} />
            <MetricCard index={1} label="Gross Gain" value={inr(result.gross_gain)} />
            <MetricCard
              index={2}
              label="Tax Payable"
              value={inr(result.tax_amount)}
              changeLabel={`${result.effective_tax_rate_pct?.toFixed(1)}% effective`}
              color="red"
            />
            <MetricCard index={3} label="Post-Tax Gain" value={inr(result.net_gain)} color="green" />
          </div>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
            <MetricCard
              index={0}
              label="Pre-Tax Return"
              value={result.pre_tax_return_pct != null ? `${result.pre_tax_return_pct.toFixed(2)}%` : '—'}
            />
            <MetricCard
              index={1}
              label="Post-Tax Return"
              value={result.post_tax_return_pct != null ? `${result.post_tax_return_pct.toFixed(2)}%` : '—'}
              color="green"
            />
            {result.ltcg_exemption_used != null && (
              <MetricCard index={2} label="₹1.25L Exemption Used" value={inr(result.ltcg_exemption_used)} />
            )}
          </div>

          <p className="pb-4 text-center text-[0.7rem] text-[#8A9CB5]">
            India FY2024-25 · Equity LTCG: 12.5% on gains {'>'}₹1.25L (held {'>'}12m) · STCG: 20% · Debt: slab rate (Finance Act 2023)
          </p>
        </>
      )}
    </div>
  )
}

const TOOLS = [
  { id: 'stepup', label: 'SIP Step-Up' },
  { id: 'tax', label: 'Tax Impact' },
]

export default function SIPTools() {
  const [active, setActive] = useState('stepup')

  return (
    <Layout>
      <div className="mb-6">
        <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">SIP & Tax Tools</h1>
        <p className="text-[0.8rem] text-[#94A3B8] mt-1">Calculators for investment planning and tax optimization</p>
      </div>

      <div className="tabs" role="tablist" aria-label="SIP and tax tools">
        {TOOLS.map(t => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-controls={`panel-${t.id}`}
            aria-selected={active === t.id}
            className={`tab-btn ${active === t.id ? 'active' : ''}`}
            onClick={() => setActive(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* UX-032: both calculators stay mounted (only the inactive one is hidden), so switching tabs
          no longer discards what the user typed or computed. Neither fetches on mount, so this costs
          nothing. */}
      <div role="tabpanel" id="panel-stepup" aria-labelledby="tab-stepup" tabIndex={0} hidden={active !== 'stepup'}>
        <SIPStepUp />
      </div>
      <div role="tabpanel" id="panel-tax" aria-labelledby="tab-tax" tabIndex={0} hidden={active !== 'tax'}>
        <TaxImpact />
      </div>
    </Layout>
  )
}
