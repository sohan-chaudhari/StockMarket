import { Link } from 'react-router-dom'
import { Panel } from '../ui'
import { riskFacts } from '../../lib/riskFacts'

/**
 * RiskSummary (UX-043) — the fund's *own* risks, stated in plain language, each linked to the
 * methodology that explains the measure.
 *
 * The audit's evidence is the FCA's behavioural research: generic "capital is at risk" wording is read
 * as white noise, while specific, plainly-worded risk statements improved understanding across the
 * board. This does not replace the regulatory disclaimer — it makes it useful.
 */
export default function RiskSummary({ fund, className = '' }) {
  const facts = riskFacts(fund)

  return (
    <Panel
      title="What could go wrong here"
      subtitle="This fund's own numbers — historical behaviour, not a forecast"
      className={`animate-fade-in ${className}`}
    >
      <ul className="flex flex-col gap-2">
        {facts.map((f) => (
          <li key={f.text} className="flex gap-2 text-[0.8rem] leading-relaxed text-[#CBD2DC]">
            <span aria-hidden="true" className="mt-[0.35rem] h-1.5 w-1.5 shrink-0 rounded-full bg-[#C9B473]" />
            <span>
              {f.text}{' '}
              <Link
                to={`/methodology#${f.anchor}`}
                className="text-[0.75rem] text-[#7BA8D0] no-underline hover:text-[#AEC0D8]"
              >
                how this is measured
              </Link>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[0.7rem] text-[#8A9CB5]">
        Past behaviour does not predict future results. This is a description of the fund, not
        investment advice.
      </p>
    </Panel>
  )
}
