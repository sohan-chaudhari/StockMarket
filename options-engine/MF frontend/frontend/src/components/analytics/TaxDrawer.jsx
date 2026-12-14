import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Panel, Badge } from '../ui'

/**
 * Tax facts for the fund's category, versioned with an as-of label.
 *
 * Figures mirror the platform's tax module (app.quant.tax_calculator, FY2024-25)
 * and are shown as static facts with a disclosure — the POST /funds/tax-impact
 * endpoint needs an investment amount and is not used for a generic fact panel.
 */
const TAX_AS_OF = 'Rules effective 23 Jul 2024 (equity LTCG 12.5% / STCG 20%)'

const EQUITY_TOKENS = ['equity', 'large cap', 'mid cap', 'small cap', 'flexi cap', 'focused', 'multi cap', 'sectoral', 'thematic', 'elss', 'tax sav', 'index', 'exchange traded', 'etf', 'aggressive hybrid']

function classifyCategory(category) {
  const cat = (category || '').toLowerCase()
  if (!cat) return 'unknown'
  if (cat.includes('elss') || cat.includes('tax sav')) return 'elss'
  if (EQUITY_TOKENS.some((t) => cat.includes(t))) return 'equity'
  return 'debt'
}

const CLASS_LABEL = {
  equity: 'Equity',
  elss: 'ELSS (equity)',
  debt: 'Debt / non-equity',
  unknown: 'Unclassified',
}

function Row({ label, value }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-xs">
      <span className="text-[#8A9CB5]">{label}</span>
      <span className="text-right text-[#CBD2DC]">{value}</span>
    </div>
  )
}

export default function TaxDrawer({ fund }) {
  const [open, setOpen] = useState(false)
  const klass = classifyCategory(fund?.sebi_category)
  const isEquity = klass === 'equity' || klass === 'elss'

  return (
    <Panel
      title="Tax & Exit Load"
      subtitle={TAX_AS_OF}
      action={
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="rounded-md border border-[rgba(255,255,255,0.08)] px-2.5 py-1 text-xs font-medium text-[#94A3B8] transition-colors hover:bg-[rgba(255,255,255,0.04)] hover:text-[#E5E7EB]"
        >
          {open ? 'Hide' : 'Show details'}
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={isEquity ? 'blue' : 'purple'}>{CLASS_LABEL[klass]}</Badge>
        <span className="text-[#94A3B8]">
          {isEquity
            ? 'Equity capital-gains treatment applies.'
            : 'Gains are taxed at your income-slab rate (post Apr-2023 rules).'}
        </span>
      </div>

      {open && (
        <div className="mt-3 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] px-3 py-2">
          <div className="divide-y divide-[rgba(255,255,255,0.04)]">
            {isEquity ? (
              <>
                <Row label="Short-term (< 12 months)" value="STCG 20%" />
                <Row label="Long-term (≥ 12 months)" value="LTCG 12.5% above ₹1,25,000 / FY" />
              </>
            ) : (
              <>
                <Row label="Short-term" value="Income slab rate" />
                <Row label="Long-term" value="Income slab rate (no indexation)" />
              </>
            )}
            {klass === 'elss' && (
              <Row label="ELSS specifics" value="3-year lock-in · ₹1.5L 80C deduction · equity LTCG" />
            )}
            <Row label="Exit load" value={fund?.exit_load || 'Not disclosed'} />
          </div>

          <div className="mt-3 border-t border-[rgba(255,255,255,0.06)] pt-2 text-[11px] leading-relaxed text-[#8A9CB5]">
            <p className="font-medium text-[#94A3B8]">Harvest note</p>
            <p className="mt-0.5">
              Equity LTCG is exempt up to ₹1,25,000 per financial year. Realising gains within the exemption (or
              booking losses to offset gains) can reduce tax drag — confirm your full-year position before acting.
            </p>
          </div>
        </div>
      )}

      <p className="mt-3 text-[10px] leading-relaxed text-[#8A9CB5]">
        Static facts as of {TAX_AS_OF}. Rates and thresholds can change; verify against the current year's rules. See{' '}
        <Link to="/methodology" className="text-[#7BA8D0] no-underline hover:underline">methodology</Link>.
        Not tax advice.
      </p>
    </Panel>
  )
}
