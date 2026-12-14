import { buildVerdict, formatMetric, riskBand } from './analytics/qualityShared'
import { useQualityTier, usePeerAnalysis } from '../lib/fundQueries'

const EQUITY_TOKENS = ['equity', 'large cap', 'mid cap', 'small cap', 'flexi cap', 'focused', 'multi cap', 'sectoral', 'thematic', 'elss', 'tax sav', 'index', 'exchange traded', 'etf', 'aggressive hybrid']

const METRIC_ORDER = [
  ['cagr_3y', '3Y CAGR'],
  ['cagr_5y', '5Y CAGR'],
  ['sharpe_3y', 'Sharpe (3Y)'],
  ['sortino_3y', 'Sortino (3Y)'],
  ['max_drawdown', 'Max Drawdown'],
  ['volatility_3y', 'Volatility (3Y)'],
  ['rolling_consistency', 'Consistency'],
  ['ter_percent', 'TER'],
]

const PRINT_CSS = `
@media print {
  body * { visibility: hidden !important; }
  #fundcard-print, #fundcard-print * { visibility: visible !important; }
  #fundcard-print { position: absolute !important; left: 0; top: 0; width: 100% !important; }
  @page { size: A4 portrait; margin: 12mm; }
}
`

function taxLine(category) {
  const cat = (category || '').toLowerCase()
  if (!cat) return 'Tax treatment unavailable (category not classified).'
  if (cat.includes('elss') || cat.includes('tax sav')) return 'ELSS (equity): STCG 20%, LTCG 12.5% above ₹1.25L; 3y lock-in, 80C.'
  if (EQUITY_TOKENS.some((t) => cat.includes(t))) return 'Equity: STCG 20% (<12m), LTCG 12.5% above ₹1.25L (≥12m).'
  return 'Debt / non-equity: gains taxed at income-slab rate, no indexation.'
}

function Section({ title, children }) {
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#555', borderBottom: '1px solid #ddd', paddingBottom: 3, marginBottom: 6 }}>
        {title}
      </div>
      {children}
    </div>
  )
}

/**
 * Printable one-page fund summary. Always mounted but hidden on screen; the
 * "Download card" button on FundDetail triggers window.print(), and the print
 * stylesheet reveals only this node.
 */
export default function FundCard({ schemeCode, fund }) {
  // Shared cached queries — the same `quality-tier` / `peer-analysis` reads are issued by
  // QualitySummary and KeyMetricsPanel; all of them now resolve from one request each.
  const qt = useQualityTier(schemeCode).data ?? null
  const peer = usePeerAnalysis(schemeCode).data ?? null

  if (!fund) return null

  const verdict = buildVerdict(qt)
  const risk = riskBand(fund.metrics?.volatility_3y)
  const sectors = Object.entries(fund.holdings?.sector_allocation?.sector_weights || {})
    .map(([name, weight]) => ({ name, weight: Number(weight) || 0 }))
    .filter((s) => s.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
  const asOf = fund.metrics_computed_at ? new Date(fund.metrics_computed_at).toLocaleDateString('en-IN') : '—'

  return (
    <>
      <style>{PRINT_CSS}</style>
      <div id="fundcard-print" className="hidden print:block" style={{ background: '#fff', color: '#111', fontFamily: 'Inter, Arial, sans-serif', fontSize: 12, lineHeight: 1.45, padding: 8 }}>
        {/* Identity */}
        <div style={{ borderBottom: '2px solid #111', paddingBottom: 8 }}>
          <div style={{ fontSize: 9, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#666' }}>Leverage · Fund summary</div>
          <h1 style={{ margin: '4px 0 2px', fontSize: 19, fontWeight: 700 }}>{fund.scheme_name}</h1>
          <div style={{ color: '#444' }}>
            {fund.amc_name || 'Unknown AMC'} · {fund.sebi_category || 'Unclassified'} {fund.plan_type ? `· ${fund.plan_type}` : ''}
          </div>
          <div style={{ fontSize: 10, color: '#666', marginTop: 2 }}>
            Scheme {schemeCode}
          </div>
        </div>

        {/* Verdict */}
        <Section title="Verdict">
          <div style={{ fontSize: 13, fontWeight: 600 }}>{verdict || 'Quality classification unavailable.'}</div>
          <div style={{ fontSize: 11, color: '#444', marginTop: 4 }}>
            {qt?.tier_display && <span>Tier: {qt.tier_display}{qt.tier_score != null ? ` (${Number(qt.tier_score).toFixed(1)})` : ''}</span>}
            {risk && <span> · Risk band (3Y vol): {risk.label} ({risk.pct.toFixed(1)}%)</span>}
            {peer?.composite_rank != null && (
              <span> · Peer rank: #{peer.composite_rank} of {peer.n_peers}
                {peer.composite_percentile != null ? ` (${Number(peer.composite_percentile).toFixed(0)}th pct)` : ''}
              </span>
            )}
          </div>
        </Section>

        {/* Key metrics */}
        <Section title={`Key metrics · as of ${asOf} · source FUND_METRICS_CACHE`}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }} aria-label="Key fund metrics">
            <caption className="sr-only">Key fund metrics with as-of date and source</caption>
            <tbody>
              {METRIC_ORDER.map(([key, label], i) => {
                if (i % 2 !== 0) return null
                const next = METRIC_ORDER[i + 1]
                return (
                  <tr key={key} style={{ borderBottom: '1px solid #eee' }}>
                    <td style={{ padding: '3px 4px', color: '#555' }}>{label}</td>
                    <td style={{ padding: '3px 4px', fontWeight: 600, fontFamily: 'monospace' }}>{formatMetric(key, fund.metrics?.[key])}</td>
                    {next && <td style={{ padding: '3px 4px', color: '#555' }}>{next[1]}</td>}
                    {next && <td style={{ padding: '3px 4px', fontWeight: 600, fontFamily: 'monospace' }}>{formatMetric(next[0], fund.metrics?.[next[0]])}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Section>

        {/* Peer rank */}
        <Section title="Peer rank">
          {peer?.composite_rank != null ? (
            <div>
              #{peer.composite_rank} of {peer.n_peers} in {peer.category_name || fund.sebi_category}
              {peer.composite_percentile != null ? ` · ${Number(peer.composite_percentile).toFixed(0)}th percentile` : ''}
              {peer.as_of_date ? ` · as of ${peer.as_of_date}` : ''}
            </div>
          ) : (
            <div style={{ color: '#666', fontStyle: 'italic' }}>Data unavailable (peer ranking not certified for this fund).</div>
          )}
        </Section>

        {/* Sector split */}
        <Section title="Top sector weights">
          {sectors.length > 0 ? (
            <div>
              {sectors.map((s) => (
                <span key={s.name} style={{ display: 'inline-block', marginRight: 12 }}>
                  {s.name} <strong>{s.weight.toFixed(2)}%</strong>
                </span>
              ))}
            </div>
          ) : (
            <div style={{ color: '#666', fontStyle: 'italic' }}>Data unavailable (no portfolio-level sector weights).</div>
          )}
        </Section>

        {/* Tax + exit load */}
        <Section title={`Tax & exit load (${taxLine(fund.sebi_category).split(':')[0]})`}>
          <div>{taxLine(fund.sebi_category)}</div>
          <div style={{ marginTop: 2 }}>Exit load: {fund.exit_load || 'Not disclosed'}.</div>
        </Section>

        {/* Disclaimer */}
        <div style={{ marginTop: 14, borderTop: '1px solid #ddd', paddingTop: 6, fontSize: 9, color: '#666' }}>
          Quality descriptor — not a forecast of returns and not a SEBI-registered rating. Past performance does
          not guarantee future results. Data from AMFI, NSE TRI and fund disclosures. This is not investment or tax
          advice. Generated {new Date().toLocaleDateString('en-IN')}.
        </div>
      </div>
    </>
  )
}
