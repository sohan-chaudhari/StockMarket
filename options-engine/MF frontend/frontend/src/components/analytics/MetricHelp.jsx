import { Link } from 'react-router-dom'
import { metricHelpHref } from '../../lib/metricHelp'

/**
 * MetricHelp (UX-034) — the "how is this calculated?" link that sits next to a metric name.
 *
 * It is a real anchor link, not a tooltip: a tooltip cannot be reached by keyboard or read on a
 * touch device, and the explanation is too long for one anyway.
 */
export default function MetricHelp({ metricKey, label }) {
  return (
    <Link
      to={metricHelpHref(metricKey)}
      aria-label={`How ${label || metricKey} is calculated`}
      title="How this is calculated"
      className="ml-1 text-[0.65rem] font-semibold text-[#8A9CB5] no-underline hover:text-[#7BA8D0]"
    >
      ?
    </Link>
  )
}
