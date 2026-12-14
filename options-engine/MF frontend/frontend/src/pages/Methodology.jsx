import { lazy, Suspense } from 'react'
import Layout from '../components/Layout'
import { Panel, Badge, PageHeader, Skeleton } from '../components/ui'
import DisclosureNote from '../components/DisclosureNote'
import { theme } from '../lib/theme'
import { ShieldCheck, Stack, Scales, Warning, Database, Clock, Palette, GitBranch, SlidersHorizontal } from '../components/icons'

/**
 * Lazy-loaded so the recharts bundle is split out of the Methodology route and
 * only fetched when the forced-distribution chart mounts.
 */
const DistributionBellCurve = lazy(() => import('../components/viz/DistributionBellCurve'))

const TIERS = [
  { tier: 'Top', engine: 'Top', band: '67.5 – 100', share: '~32.5%', color: theme.positive.base, badge: 'green', meaning: 'Best risk profile within its SEBI category.' },
  { tier: 'Good', engine: 'Good', band: '32.5 – 67.5', share: '~35%', color: theme.accent.light, badge: 'blue', meaning: 'Strong risk profile, above the category median.' },
  { tier: 'Weak', engine: 'Average', band: '10 – 32.5', share: '~22.5%', color: theme.warning.base, badge: 'amber', meaning: 'Engine tier “Average”, shown with Weak for display only (ADR-031).' },
  { tier: 'Weak', engine: 'Weak', band: '0 – 10', share: '~10%', color: theme.negative.base, badge: 'red', meaning: 'Weakest risk profile; the actionable avoid bucket.' },
]

const PILLARS = [
  { name: 'Downside / risk', weight: '30%', detail: 'Max drawdown, ulcer index, CVaR, downside deviation.' },
  { name: 'Consistency', weight: '25%', detail: 'Rolling-window hit rate and positive-period share.' },
  { name: 'Risk-adjusted', weight: '20%', detail: 'Sharpe, Sortino and Calmar over 3 years.' },
  { name: 'Cost', weight: '15%', detail: 'Total expense ratio (PIT), direct vs regular.' },
  { name: 'Data / capacity', weight: '10%', detail: 'History, coverage and capacity pressure.' },
]

/**
 * Category-native handling. Pillar WEIGHTS are universal (ADR-029 rejected
 * per-category weight fitting — only 4/39 categories beat the universal
 * rubric); only the native metric / anchor and the return-reliability claim
 * vary by family. Direct and Regular plans are always ranked separately.
 */
const CATEGORY_WEIGHTS = [
  { family: 'Debt · Hybrid', native: 'Class anchors (duration, credit) pending acquisition', claim: 'Return-reliable', claimVariant: 'green' },
  { family: 'Equity core (large / flexi)', native: 'Universal rubric', claim: 'Return-reliable', claimVariant: 'green' },
  { family: 'Mid · Small · Multi cap', native: 'Universal rubric', claim: 'Risk-only', claimVariant: 'amber' },
  { family: 'ELSS · Sectoral · Thematic', native: 'Universal rubric', claim: 'Risk-only', claimVariant: 'amber' },
  { family: 'Index · ETF', native: 'Tracking error (net of TER) — ADR-029', claim: 'Risk-only', claimVariant: 'amber' },
  { family: 'FoF · Solution', native: 'Universal rubric', claim: 'Risk-only', claimVariant: 'amber' },
]

const QUARTILES = [
  { band: 'Q1', range: '75th – 100th', label: 'Top quartile', color: theme.positive.base, note: 'green tint' },
  { band: 'Q2', range: '50th – 75th', label: 'Upper-middle', color: theme.accent.light, note: 'accent tint' },
  { band: 'Q3', range: '25th – 50th', label: 'Lower-middle', color: theme.warning.base, note: 'amber tint' },
  { band: 'Q4', range: '0 – 25th', label: 'Bottom quartile', color: theme.negative.base, note: 'red tint' },
]

const RATING_DRIVERS = [
  { step: '1 · Raw metric', detail: 'The native value as stored (for example max drawdown as a decimal).' },
  { step: '2 · Direction', detail: '“Lower is better” metrics are inverted so a higher percentile is always the better outcome.' },
  { step: '3 · Percentile', detail: 'Ranked within the same SEBI category and plan (Direct and Regular separately) → pᵢ on 0–100.' },
  { step: '4 · Pillar', detail: 'Coverage-weighted mean of the pillar’s metric percentiles; missing metrics are excluded, never zeroed.' },
  { step: '5 · Weight', detail: 'Tier score = Σ(wₖ × pillarₖ) over available pillars, renormalised to the available weight.' },
  { step: '6 · Contribution', detail: 'Driver contribution = wₖ × pillarₖ — this is the decomposition shown per fund.' },
]

const DRIVER_EXAMPLE = [
  { pillar: 'Downside / risk', weight: 30, pct: 80, contribution: 24.0 },
  { pillar: 'Consistency', weight: 25, pct: 70, contribution: 17.5 },
  { pillar: 'Risk-adjusted', weight: 20, pct: 60, contribution: 12.0 },
  { pillar: 'Cost', weight: 15, pct: 50, contribution: 7.5 },
  { pillar: 'Data / capacity', weight: 10, pct: 40, contribution: 4.0 },
]

const UNAVAILABLE_REASONS = [
  { code: 'NOT_APPLICABLE', phrase: 'Not applicable' },
  { code: 'NOT_REPORTED', phrase: 'Not reported' },
  { code: 'INSUFFICIENT_HISTORY', phrase: 'Insufficient history' },
  { code: 'BELOW_MIN_PEERS', phrase: 'Fewer than 8 peers' },
  { code: 'STALE_SOURCE', phrase: 'Source stale' },
  { code: 'UNVERIFIED', phrase: 'Unverified' },
]

import { sectionSlug } from '../lib/metricHelp'

//: UX-034: every section gets a stable anchor so a metric shown elsewhere can link straight to its
//: explanation instead of leaving the user to search the page.
function Section({ icon: Icon, title, children }) {
  return (
    <Panel className="mb-4">
      <div id={sectionSlug(title)} className="mb-2 flex scroll-mt-24 items-center gap-2">
        {Icon ? <Icon size={15} className="text-[#7BA8D0]" aria-hidden="true" /> : null}
        <h2 className="text-sm font-semibold text-[#E5E7EB]">{title}</h2>
      </div>
      <div className="text-xs leading-relaxed text-[#94A3B8]">{children}</div>
    </Panel>
  )
}

function Swatch({ color, label, note }) {
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
      <span
        aria-hidden="true"
        className="inline-block h-3 w-3 shrink-0 rounded-sm border"
        style={{ background: color, borderColor: 'rgba(255,255,255,0.15)' }}
      />
      <span>
        <b className="text-[#E5E7EB]">{label}</b>
        {note ? <span className="text-[#8A9CB5]"> — {note}</span> : null}
      </span>
    </span>
  )
}

export default function Methodology() {
  return (
    <Layout dataAsOf="latest certified snapshot">
      <div className="animate-fade-in">
        <PageHeader
          title="Methodology &amp; Disclosures"
          subtitle="How the quality tier, its pillars and the closure-risk overlay are built — and what they do not claim."
        >
          <DisclosureNote className="mt-2" source="AMFI, NSE TRI, fund disclosures" />
        </PageHeader>

        <Section icon={ShieldCheck} title="What the quality tier is">
          <p>
            The tier is a <b className="text-[#E5E7EB]">category-relative risk screen</b>. It ranks a
            fund against the other funds in the <em>same SEBI category</em> on observable risk, cost and
            consistency — the kind of evidence that is stable and learnable.
          </p>
          <p className="mt-2">
            It is <b className="text-[#E5E7EB]">not a forecast of returns</b>. A higher tier does not
            imply higher future performance, it is not a SEBI rating, and it is not investment advice.
            Past performance does not guarantee future results.
          </p>
        </Section>

        <Section icon={Stack} title="Forced distribution">
          <p className="mb-3">
            Tiers use a pre-registered <b className="text-[#E5E7EB]">forced distribution</b>, so every
            sufficiently large category yields roughly the same share per tier. A fund can move tiers
            simply because its peers changed. Never compare tiers across categories.
          </p>
          <div className="mb-3">
            <Suspense
              fallback={
                <Skeleton variant="chart" height={190} />
              }
            >
              <DistributionBellCurve />
            </Suspense>
          </div>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">
                Quality tier forced distribution, engine tier and display grouping
              </caption>
              <thead>
                <tr>
                  <th scope="col">Display tier</th>
                  <th scope="col">Engine tier</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Score band</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Share</th>
                  <th scope="col">Meaning</th>
                </tr>
              </thead>
              <tbody>
                {TIERS.map((t) => (
                  <tr key={t.engine}>
                    <td>
                      <Badge variant={t.badge}>{t.tier}</Badge>
                    </td>
                    <td className="num">{t.engine}</td>
                    <td className="num text-right" style={{ color: t.color }}>{t.band}</td>
                    <td className="num text-right">{t.share}</td>
                    <td>{t.meaning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3">
            The engine ranks four tiers (Top / Good / Average / Weak); the UI groups them as
            Top / Good / Weak, where <b className="text-[#E5E7EB]">Average folds into Weak for display only</b>.
            The underlying engine tier is always shown when it differs.
          </p>
        </Section>

        <Section icon={SlidersHorizontal} title="Badge &amp; threshold bands">
          <p className="mb-3">
            The tier is decided by <b className="text-[#E5E7EB]">cumulative score cut-offs</b> on the
            0–100 tier score — <code>10 / 32.5 / 67.5</code> — with a <b className="text-[#E5E7EB]">2.5-point
            hysteresis</b> at each edge so funds do not flap between tiers on tiny changes. The same
            bands drive the forced-distribution chart above.
          </p>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">Tier score cut-offs and the quartile colour bands</caption>
              <thead>
                <tr>
                  <th scope="col">Tier (engine)</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Cumulative cut-off</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Forced share</th>
                  <th scope="col">Display badge</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="font-medium text-[#E5E7EB]">Weak</td>
                  <td className="num text-right">0 – 10</td>
                  <td className="num text-right">10%</td>
                  <td><Badge variant="red">Weak</Badge></td>
                </tr>
                <tr>
                  <td className="font-medium text-[#E5E7EB]">Average</td>
                  <td className="num text-right">10 – 32.5</td>
                  <td className="num text-right">22.5%</td>
                  <td><Badge variant="amber">Weak</Badge> <span className="text-[#8A9CB5]">(folded)</span></td>
                </tr>
                <tr>
                  <td className="font-medium text-[#E5E7EB]">Good</td>
                  <td className="num text-right">32.5 – 67.5</td>
                  <td className="num text-right">35%</td>
                  <td><Badge variant="blue">Good</Badge></td>
                </tr>
                <tr>
                  <td className="font-medium text-[#E5E7EB]">Top</td>
                  <td className="num text-right">67.5 – 100</td>
                  <td className="num text-right">32.5%</td>
                  <td><Badge variant="green">Top</Badge></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mb-3 mt-3">
            Screening, peer and comparison tables additionally use <b className="text-[#E5E7EB]">quartile
            cut-offs</b> computed on the currently filtered universe. Shading is direction-aware: for a
            “lower is better” metric the quartile is inverted so green always means better.
          </p>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">Quartile bands used for conditional cell shading</caption>
              <thead>
                <tr>
                  <th scope="col">Band</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Percentile</th>
                  <th scope="col">Meaning</th>
                  <th scope="col">Cell tint</th>
                </tr>
              </thead>
              <tbody>
                {QUARTILES.map((q) => (
                  <tr key={q.band}>
                    <td className="font-medium text-[#E5E7EB]">{q.band}</td>
                    <td className="num text-right">{q.range}</td>
                    <td>{q.label}</td>
                    <td className="num" style={{ color: q.color }}>{q.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section icon={Scales} title="The pillars">
          <p className="mb-3">
            Each fund is scored on five fixed pillars, direction-adjusted and normalised to a
            percentile <em>within its peer group</em>. Missing pillars are renormalised; if too little is
            available the fund is <b className="text-[#E5E7EB]">INSUFFICIENT_DATA</b> — missing is never
            treated as bad.
          </p>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">Quality tier pillars and weights</caption>
              <thead>
                <tr>
                  <th scope="col">Pillar</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Weight</th>
                  <th scope="col">Inputs</th>
                </tr>
              </thead>
              <tbody>
                {PILLARS.map((p) => (
                  <tr key={p.name}>
                    <td className="font-medium text-[#E5E7EB]">{p.name}</td>
                    <td className="num text-right">{p.weight}</td>
                    <td>{p.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section icon={GitBranch} title="Category weights">
          <p className="mb-3">
            Pillar <b className="text-[#E5E7EB]">weights are universal</b> — the same
            <code> 30 / 25 / 20 / 15 / 10 </code> across every category. Per-category weight fitting was
            tested out-of-sample and <b className="text-[#E5E7EB]">rejected</b>: only 4 of 39 categories
            beat the universal rubric, so the reversals are beta/theme/structure, not a rubric-weight
            issue (ADR-029). Only the <em>native metric</em> and the <em>return-reliability claim</em>
            vary by family.
          </p>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">
                Category families: universal pillar weights, native metric and return-reliability claim
              </caption>
              <thead>
                <tr>
                  <th scope="col">Category family</th>
                  <th scope="col">Pillar weights (risk / consistency / risk-adj / cost / data)</th>
                  <th scope="col">Category-native metric</th>
                  <th scope="col">Return claim</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORY_WEIGHTS.map((c) => (
                  <tr key={c.family}>
                    <td className="font-medium text-[#E5E7EB]">{c.family}</td>
                    <td className="num">30 / 25 / 20 / 15 / 10</td>
                    <td>{c.native}</td>
                    <td><Badge variant={c.claimVariant}>{c.claim}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3">
            Direct and Regular plans are ranked separately (different cost structures). A fund below the
            minimum peer count (8) or history gate is <b className="text-[#E5E7EB]">INSUFFICIENT_DATA</b>,
            never forced into a tier.
          </p>
        </Section>

        <Section icon={Stack} title="How a rating is driven">
          <p className="mb-3">
            Every tier decomposes into raw metric → percentile → weighted contribution. The chain is
            fully deterministic: the same inputs and engine version always produce the same output.
          </p>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">Rating-driver pipeline: raw metric to weighted contribution</caption>
              <thead>
                <tr>
                  <th scope="col">Step</th>
                  <th scope="col">What happens</th>
                </tr>
              </thead>
              <tbody>
                {RATING_DRIVERS.map((r) => (
                  <tr key={r.step}>
                    <td className="font-medium text-[#E5E7EB]">{r.step}</td>
                    <td>{r.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mb-2 mt-3">
            <b className="text-[#E5E7EB]">Illustrative arithmetic</b> (pre-registered weights × example
            percentiles — not any fund’s data):
          </p>
          <div className="overflow-x-auto">
            <table className="matrix-table">
              <caption className="sr-only">Illustrative rating-driver decomposition</caption>
              <thead>
                <tr>
                  <th scope="col">Pillar</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Weight wₖ</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Percentile pₖ</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Contribution wₖ × pₖ</th>
                </tr>
              </thead>
              <tbody>
                {DRIVER_EXAMPLE.map((d) => (
                  <tr key={d.pillar}>
                    <td className="font-medium text-[#E5E7EB]">{d.pillar}</td>
                    <td className="num text-right">{d.weight}%</td>
                    <td className="num text-right">{d.pct}</td>
                    <td className="num text-right">{d.contribution.toFixed(1)}</td>
                  </tr>
                ))}
                <tr>
                  <td className="font-medium text-[#E5E7EB]">Tier score</td>
                  <td className="num text-right">100%</td>
                  <td className="num text-right">—</td>
                  <td className="num text-right" style={{ color: theme.positive.base }}>65.0</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Section>

        <Section icon={Palette} title="Legend — colours &amp; badges">
          <p className="mb-3">
            Every colour and badge in the app maps to one meaning below. Colour is never the only
            signal — each carries text or an accessible label.
          </p>

          <div className="mb-3">
            <div className="label-md mb-1.5 text-[#CBD2DC]">Quality tier badges</div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="green">Top</Badge>
              <Badge variant="blue">Good</Badge>
              <Badge variant="amber">Weak (Average)</Badge>
              <Badge variant="red">Weak</Badge>
              <Badge variant="default">INSUFFICIENT_DATA</Badge>
            </div>
          </div>

          <div className="mb-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div className="label-md mb-0.5 text-[#CBD2DC] sm:col-span-2">Quartile shading (direction-aware)</div>
            {QUARTILES.map((q) => (
              <Swatch key={q.band} color={q.color} label={`${q.band} · ${q.label}`} note={q.range} />
            ))}
          </div>

          <div className="mb-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div className="label-md mb-0.5 text-[#CBD2DC] sm:col-span-2">Percentile bands</div>
            <Swatch color={theme.positive.base} label="≥ 75th" note="strong" />
            <Swatch color={theme.warning.base} label="40th – 74th" note="mid" />
            <Swatch color={theme.negative.base} label="< 40th" note="weak" />
          </div>

          <div className="mb-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div className="label-md mb-0.5 text-[#CBD2DC] sm:col-span-2">Semantic signed values</div>
            <Swatch color={theme.positive.base} label="Positive +" note="gain / better" />
            <Swatch color={theme.negative.base} label="Negative −" note="loss / worse" />
            <Swatch color={theme.text.muted} label="Zero 0" note="neutral (a real 0 is preserved)" />
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="label-md text-[#CBD2DC]">Closure overlay:</span>
            <Badge variant="red">At risk of closure</Badge>
            <Badge variant="amber">Closure watch</Badge>
          </div>

          <div className="mb-3">
            <div className="label-md mb-1.5 text-[#CBD2DC]">“Data unavailable” reasons</div>
            <div className="overflow-x-auto">
              <table className="matrix-table">
                <caption className="sr-only">Data-unavailable reason codes and phrases</caption>
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">Shown as</th>
                  </tr>
                </thead>
                <tbody>
                  {UNAVAILABLE_REASONS.map((r) => (
                    <tr key={r.code}>
                      <td className="num">{r.code}</td>
                      <td>{r.phrase}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div className="label-md mb-0.5 text-[#CBD2DC] sm:col-span-2">Source tiers</div>
            <Swatch color={theme.accent.base} label="Primary" note="AMFI · NSE TRI · fund disclosures" />
            <Swatch color={theme.warning.base} label="Secondary" note="badged, never PIT for scoring" />
          </div>
        </Section>

        <Section icon={Warning} title="Closure-risk overlay">
          <p>
            Separate from the tier, a calibrated boosted-tree model estimates the probability that a
            fund is liquidated or merged. It is surfaced as a flag — <b className="text-[#E5E7EB]">At risk
            of closure</b> or <b className="text-[#E5E7EB]">Closure watch</b> — with its horizon and model
            estimate.
          </p>
          <p className="mt-2">
            The overlay <b className="text-[#E5E7EB]">never changes the tier</b> and is a model estimate,
            not a certainty. A closure flag is a risk observation, not a recommendation to sell.
          </p>
        </Section>

        <Section icon={Database} title="Data sources">
          <ul className="m-0 list-disc space-y-1 pl-4">
            <li><b className="text-[#E5E7EB]">AMFI</b> — NAV history, scheme master and lifecycle events (source of truth for prices and identity).</li>
            <li><b className="text-[#E5E7EB]">NSE TRI</b> — total-return benchmark indices for category-relative measures.</li>
            <li><b className="text-[#E5E7EB]">Fund disclosures</b> — TER, AUM and portfolio holdings from AMC/AMFI documents.</li>
            <li><b className="text-[#E5E7EB]">Secondary</b> — sector weights (yfinance), clearly badged and never used as PIT for scoring.</li>
          </ul>
        </Section>

        <Section icon={ShieldCheck} title="Honesty rules">
          <ul className="m-0 list-disc space-y-1 pl-4">
            <li>Missing facts render as <b className="text-[#E5E7EB]">“Data unavailable”</b> with a reason — never a fabricated <code>0</code> and never a bare dash.</li>
            <li>A genuine <code>0</code> is preserved and shown as <code>0</code>.</li>
            <li>Every figure carries its <b className="text-[#E5E7EB]">as-of date</b> and source where available; hovering a value shows its provenance.</li>
            <li>If the store is not certified for a point in time, endpoints <b className="text-[#E5E7EB]">fail closed</b> (HTTP 503) rather than show stale or uncertified output.</li>
          </ul>
        </Section>

        <Section icon={Clock} title="Point-in-time (PIT) discipline">
          <p>
            Everything is reconstructed from the data available <em>at that date</em>, with no look-ahead.
            The same inputs and the same engine version always produce the same output — every
            recommendation is reproducible and auditable.
          </p>
          <p className="mt-2">
            Engine and dataset versions (for example <code>tier-3.0.0</code>, <code>pit-2.0.0</code>) are
            recorded alongside each result so a tier can always be traced back to its evidence.
          </p>
        </Section>
      </div>
    </Layout>
  )
}
