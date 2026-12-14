import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getFundDetail } from '../api/funds'
import client from '../api/client'
import Layout from '../components/Layout'
import { listWatchlist, addToWatchlist, removeFromWatchlist } from '../lib/savedViews'
import Breadcrumbs from '../components/Breadcrumbs'
import KeyMetricsPanel from '../components/analytics/KeyMetricsPanel'
import SectorAllocationChart from '../components/analytics/SectorAllocationChart'
import QualitySummary from '../components/analytics/QualitySummary'
import TierDistributionPanel from '../components/analytics/TierDistributionPanel'
import SimilarFunds from '../components/analytics/SimilarFunds'
import ReturnsBlock from '../components/analytics/ReturnsBlock'
import PerformanceReference from '../components/fund/PerformanceReference'
import RiskSummary from '../components/fund/RiskSummary'
import GrowthOf10000 from '../components/analytics/GrowthOf10000'
import RankTrendChart from '../components/analytics/RankTrendChart'
import TaxDrawer from '../components/analytics/TaxDrawer'
import FundCard from '../components/FundCard'
import { Panel, Badge, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import ErrorState from '../components/ui/ErrorState'
import userMessage from '../lib/apiError'
import FundRail from '../components/FundRail'
import { usePeerAnalysis, useQualityTier, useQualityTierHistory } from '../lib/fundQueries'

function InfoRow({ label, value }) {
  if (value == null) return null
  return (
    <div className="flex items-center justify-between gap-4 border-b border-[rgba(255,255,255,0.04)] py-1.5 text-[0.8rem]">
      <span className="text-[#8A9CB5]">{label}</span>
      <span className="val-sm text-right">{value}</span>
    </div>
  )
}

/**
 * "Why this fund" — the LLM narrates only the computed metrics returned in
 * `grounded_on`. When the LLM is unavailable the backend returns a deterministic
 * template; the badge tells the user which one they are reading.
 */
function WhyThisFund({ schemeCode }) {
  const [open, setOpen] = useState(false)
  // React Query dedupes and caches by scheme: a remount no longer fires another
  // paid narration request. The backend also caches the diagnostic now.
  const { data: d, isLoading, isError } = useQuery({
    queryKey: ['fund-why', schemeCode],
    queryFn: () => client.get(`/funds/${schemeCode}/why`).then((r) => r.data),
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    retry: 1,
  })

  if (isLoading) return null
  if (isError || !d) {
    return (
      <Panel title="Why this fund">
        <p className="text-[0.8rem] text-[#8A9CB5]">Narration unavailable for this fund.</p>
      </Panel>
    )
  }

  const grounded = d.grounded_on || []
  return (
    <Panel
      title="Why this fund"
      subtitle="AI narrates the computed metrics — it never decides or invents a value"
      action={
        <Badge variant={d.source === 'llm' ? 'blue' : 'default'}>
          {d.source === 'llm' ? 'AI narration' : 'Deterministic'}
        </Badge>
      }
    >
      <p className="text-[0.9rem] leading-relaxed text-[#CBD2DC]">{d.explanation_text}</p>
      {grounded.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="mt-2 text-[0.7rem] text-[#7BA8D0] transition-colors hover:text-[#AEC0D8]"
            aria-expanded={open}
          >
            {open ? 'Hide grounded inputs ↑' : `Grounded on ${grounded.length} computed facts ↓`}
          </button>
          {open && (
            <ul className="mt-2 flex flex-col gap-1 border-t border-[rgba(255,255,255,0.06)] pt-2">
              {grounded.map((f, i) => (
                <li key={i} className="font-mono text-[0.7rem] leading-relaxed text-[#94A3B8]">{f}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {d.disclosure && <p className="mt-2 text-[0.7rem] leading-relaxed text-[#8A9CB5]">{d.disclosure}</p>}
    </Panel>
  )
}

function HoldingsTable({ holdings }) {
  const rows = holdings?.top_holdings || []
  const concentration = holdings?.concentration
  const disclosedWeight = rows.reduce((s, h) => s + (Number(h.weight_percent) || 0), 0)
  const partialDisclosure = rows.length > 0 && disclosedWeight < 95
  const maxW = rows.length ? Math.max(...rows.map((h) => Number(h.weight_percent) || 0), 0.01) : 1

  return (
    <Panel
      title="Top Holdings"
      subtitle={holdings?.as_of_date ? `As of ${holdings.as_of_date}` : undefined}
      action={concentration?.n_holdings != null ? <Badge variant="default">{concentration.n_holdings} holdings</Badge> : null}
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No holdings disclosed"
          reason="The latest holdings snapshot for this fund is empty."
        />
      ) : (
        <div className="flex flex-col gap-0.5">
          <div className="mb-1 flex items-center gap-3 text-[0.65rem] uppercase tracking-wider text-[#8A9CB5]">
            <span className="w-44 shrink-0">Security</span>
            <span className="flex-1">Weight</span>
          </div>
          {rows.map((h, i) => {
            const w = Number(h.weight_percent) || 0
            return (
              <div key={i} className="flex items-center gap-3 rounded px-1 py-1.5 transition-colors hover:bg-[rgba(255,255,255,0.02)]">
                <div className="w-44 min-w-0 shrink-0">
                  <div className="truncate text-[0.8rem] font-medium text-[#E5E7EB]" title={h.security_name}>{h.security_name}</div>
                  <div className="truncate text-[0.7rem] text-[#8A9CB5]">{h.sector || '—'}</div>
                </div>
                <div className="h-1.5 flex-1 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
                  <div className="h-full rounded bg-[#7BA8D0]" style={{ width: `${Math.max((w / maxW) * 100, 2)}%` }} />
                </div>
                <div className="w-16 shrink-0 text-right font-mono tabular-nums text-[0.8rem] text-[#94A3B8]">{w.toFixed(2)}%</div>
              </div>
            )
          })}
        </div>
      )}

      {concentration && (
        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[rgba(255,255,255,0.06)] pt-3 text-center">
          {[
            { val: concentration.top10_concentration != null ? `${concentration.top10_concentration.toFixed(1)}%` : '—', label: 'Top-10 Weight' },
            { val: partialDisclosure ? '—' : (concentration.effective_n_holdings != null ? Math.round(concentration.effective_n_holdings) : '—'), label: 'Effective Holdings' },
            { val: concentration.n_holdings ?? '—', label: 'Total Holdings' },
          ].map(({ val, label }) => (
            <div key={label}>
              <div className="val-md">{val}</div>
              <div className="mt-0.5 text-[0.7rem] uppercase tracking-wider text-[#8A9CB5]">{label}</div>
            </div>
          ))}
        </div>
      )}
      {partialDisclosure && (
        <p className="mt-2 text-[0.7rem] leading-relaxed text-[#8A9CB5]">
          Effective-holdings (1/HHI) is omitted: only {disclosedWeight.toFixed(1)}% of the portfolio
          is disclosed, so a concentration-based effective count would be misleading.
        </p>
      )}
    </Panel>
  )
}

export default function FundDetail() {
  const { schemeCode } = useParams()
  const [inWatch, setInWatch] = useState(false)

  useEffect(() => {
    setInWatch(listWatchlist().some((f) => String(f.scheme_code) === String(schemeCode)))
  }, [schemeCode])

  const toggleWatch = () => {
    if (!fund) return
    const isIn = listWatchlist().some((f) => String(f.scheme_code) === String(schemeCode))
    if (isIn) removeFromWatchlist(schemeCode)
    else addToWatchlist(fund)
    setInWatch(!isIn)
  }

  /* Cached by scheme code. Fund detail is point-in-time certified and rebuilt by the nightly
     pipeline, so it does not change while someone browses - which means the page used to re-fetch
     the same fund every single time the user navigated back to it. Keyed on schemeCode, so moving
     between funds still fetches each one once and then serves it from cache. */
  const {
    data: fund = null,
    isLoading: loading,
    error: queryError,
    refetch: refetchFund,
    isFetching: fetchingFund,
  } = useQuery({
    queryKey: ['fund', String(schemeCode)],
    queryFn: async () => (await getFundDetail(schemeCode)).data,
    staleTime: 10 * 60 * 1000,
  })

  // UI-08 — coordinate the FIRST PAINT on the three cohort keys.
  //
  // The page had **seven** sections each mounting its own first-load skeleton, appearing at seven
  // different moments: the audit's "several cards display separate loading indicators during the same
  // page load". Driving these three queries here means they are already settled when the spread-out
  // cohort sections mount, so the user sees **one** placeholder instead of that initial burst. The keys
  // live in `lib/fundQueries`, so the page and the sections cannot drift onto different ones.
  //
  // What this deliberately does NOT do: force every section into one blocking spinner. The audit's own
  // recommendation was a *small number* of section-level skeletons, not a global one — and reducing it
  // further by grouping the cohort sections into a single visual region would mean **reordering the
  // page's sections**, which is a layout change that needs a rendered pass. Recorded, not guessed.
  const cohortTier = useQualityTier(schemeCode)
  const cohortHistory = useQualityTierHistory(schemeCode)
  const cohortPeers = usePeerAnalysis(schemeCode)
  // Only `isLoading` (a first load) holds the gate: a background refetch, or a cohort query that has
  // already failed, must not block the page — otherwise a 422/503 cohort leaves it on a skeleton.
  const cohortLoading = cohortTier.isLoading || cohortHistory.isLoading || cohortPeers.isLoading
  // Gate only the FIRST settle. Gating every `isLoading` meant: peer query starts →
  // skeleton → cohort sections unmount → they remount and refetch → `isLoading` again →
  // skeleton … the 422 storm. Once the cohorts have settled once (success *or* error),
  // the page never unmounts them again.
  const firstLoadGate = useRef(true)
  useEffect(() => {
    if (!cohortLoading) firstLoadGate.current = false
  }, [cohortLoading])

  if (loading || (firstLoadGate.current && cohortLoading)) {
    return <PageSkeleton label="Loading fund…" lines={8} />
  }

  return (
    <Layout>
      <Breadcrumbs
        className="mb-3"
        items={[
          { label: 'Home', to: '/dashboard' },
          { label: 'Funds', to: '/screener' },
          fund?.amc_name
            ? { label: fund.amc_name, to: `/amc/${encodeURIComponent(fund.amc_name)}` }
            : null,
          { label: fund?.scheme_name || 'Scheme' },
        ]}
      />

      {queryError && (
        <ErrorState
          title="Could not load this fund"
          message={userMessage(queryError, 'Failed to load fund details.')}
          onRetry={() => refetchFund()}
          retrying={fetchingFund}
        />
      )}

      {fund && (
        <div className="lg:flex lg:items-start lg:gap-4">
          {/* Fixed left rail (does not scroll) */}
          <aside className="lg:sticky lg:top-[86px] lg:w-[360px] lg:shrink-0 lg:self-start lg:pr-1">
            <FundRail fund={fund} schemeCode={schemeCode} inWatch={inWatch} onToggleWatch={toggleWatch} />
          </aside>

          {/* Right column (scrolls) */}
          <div className="mt-4 flex min-w-0 flex-1 flex-col gap-4 lg:mt-0">

          {/* Answer-first quality hero (gauge + pillars + verdict + drivers + facts) */}
          <QualitySummary schemeCode={schemeCode} volatility3y={fund.metrics?.volatility_3y} />
          <TierDistributionPanel schemeCode={schemeCode} />
          <WhyThisFund schemeCode={schemeCode} />

          {/* Returns (grouped bars) */}
          <ReturnsBlock
            schemeCode={schemeCode}
            inceptionDate={fund.nav_start_date}
            benchmarkCode={fund.benchmark_code}
          />

          {/* UX-022/023: benchmark returns for the SAME periods (SEBI item 5) and the period the
              ranking is current to (item 9). A return with no benchmark and no date is a number a
              reader cannot interpret. */}
          <PerformanceReference
            category={fund.sebi_category}
            planType={fund.plan_type}
            className="animate-fade-in -mt-2 mb-2"
          />

          {/* UX-043: the fund's own risks in plain language (FCA: specific risk copy beats the
              generic warning), each linked to the measure it comes from. */}
          <RiskSummary fund={fund} className="mb-4" />

          {/* Growth of ₹10,000 vs benchmark */}
          <GrowthOf10000 schemeCode={schemeCode} />

          {/* Quality tier trend */}
          <RankTrendChart schemeCode={schemeCode} />

          {/* Alternatives — closest same-category funds */}
          <SimilarFunds schemeCode={schemeCode} categoryKey={fund.category_key} categoryLabel={fund.category_label} />

          {/* Key metrics — grouped (Returns / Risk / Cost) */}
          <KeyMetricsPanel schemeCode={schemeCode} metrics={fund.metrics} terPercent={fund.ter_percent} />

          {/* Portfolio style + since-inception strip removed: no market-cap/style
              classification is available from the current holdings source. */}

          {/* Sector Allocation Chart — real sector_weights */}
          <SectorAllocationChart allocation={fund.holdings?.sector_allocation} asOf={fund.holdings?.as_of_date} />

          {/* Holdings */}
          <HoldingsTable holdings={fund.holdings} />

          {/* Tax facts + exit load */}
          <TaxDrawer fund={fund} />

          {/* Fund info */}
          <Panel title="Fund Details">
            <div className="grid grid-cols-1 gap-x-6 md:grid-cols-2">
              <InfoRow label="Scheme Code" value={schemeCode} />
              <InfoRow label="Type" value={fund.scheme_type} />
              <InfoRow label="Option" value={fund.option_type} />
              <InfoRow label="Min SIP" value={fund.minimum_sip_amount ? `₹${Number(fund.minimum_sip_amount).toLocaleString('en-IN')}` : null} />
              <InfoRow label="NAV Since" value={fund.nav_start_date} />
              <InfoRow label="Benchmark" value={fund.benchmark_code} />
            </div>
          </Panel>

          {/* Printable one-page card (hidden on screen; revealed by print CSS) */}
          <FundCard schemeCode={schemeCode} fund={fund} />

          <p className="pb-4 text-center text-[0.75rem] text-[#8A9CB5]">
            Past performance does not guarantee future results. This is not financial advice.
          </p>
          </div>
        </div>
      )}
    </Layout>
  )
}
