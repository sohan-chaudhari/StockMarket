import React, { useEffect, lazy, Suspense } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { SECTIONS } from './AnalyticsNavRail'
import ContextBar from './ContextBar'
import CommandPalette from './CommandPalette'
import KeyboardShortcutsOverlay from './KeyboardShortcutsOverlay'
import PageHeader from '../../components/ui/PageHeader'
import { ErrorState } from '../../components/ui/States'
import { AsOf } from '../../components/ui/Provenance'
import { getLatest, subscribeProvenance } from '../../utils/provenanceBus'
import LoadingSkeleton from './LoadingSkeleton'
import SectionErrorBoundary from './SectionErrorBoundary'
import useAnalyticsStore from '../../stores/analyticsStore'

// Each section is lazy-loaded so the initial analytics bundle carries only
// the shell (nav rail, context bar, command palette) plus whichever one
// section the route resolves to — the other ~24 sections (and the heavy
// recharts dependency they pull in) load on demand when first navigated to,
// which rollup hoists into shared chunks automatically. This is the fix for
// the single ~1.16MB entry chunk the build warned about. The nav/shell
// components above stay statically imported since they render on every page.
const DealerIntelligenceWorkspace = lazy(() => import('./DealerIntelligenceWorkspace'))
const FlowBuildupWorkspace = lazy(() => import('./FlowBuildupWorkspace'))
const VolatilityRegimeWorkspace = lazy(() => import('./VolatilityRegimeWorkspace'))
const GammaExposureSection = lazy(() => import('./sections/GammaExposureSection'))
const DeltaExposureSection = lazy(() => import('./sections/DeltaExposureSection'))
const VannaExposureSection = lazy(() => import('./sections/VannaExposureSection'))
const CharmExposureSection = lazy(() => import('./sections/CharmExposureSection'))
const StrategyBuilderSection = lazy(() => import('./sections/StrategyBuilderSection'))
const ChainAnalyticsSection = lazy(() => import('./sections/ChainAnalyticsSection'))
const ScreenerSection = lazy(() => import('./sections/ScreenerSection'))
const MultiStrikeOiSection = lazy(() => import('./sections/MultiStrikeOiSection'))
const ExpiryCalendarSection = lazy(() => import('./sections/ExpiryCalendarSection'))
const StrategyWizardSection = lazy(() => import('./sections/StrategyWizardSection'))
const MultiStraddleSection = lazy(() => import('./sections/MultiStraddleSection'))
const FuturesOiSection = lazy(() => import('./sections/FuturesOiSection'))
const TechnicalSignalsSection = lazy(() => import('./sections/TechnicalSignalsSection'))
const WatchlistSection = lazy(() => import('./sections/WatchlistSection'))
const DraftsSection = lazy(() => import('./sections/DraftsSection'))

const SECTION_COMPONENTS = {
  // Dealer Intelligence is the canonical nav entry (Key Levels + Dealer
  // Positioning + the four Greeks, merged — see DealerIntelligenceWorkspace
  // for why). 'greeks', 'dealer-positioning', and 'key-levels' are kept
  // mapped here so pre-existing deep links resolve to the full workspace
  // (a strict upgrade over what they used to show) instead of 404-ing; the
  // four gex/dex/vex/charm slugs still fall through to their standalone
  // pages, unchanged since Phase G1.
  'dealer-intelligence': DealerIntelligenceWorkspace,
  greeks: DealerIntelligenceWorkspace,
  'dealer-positioning': DealerIntelligenceWorkspace,
  'key-levels': DealerIntelligenceWorkspace,
  chain: ChainAnalyticsSection,
  gex: GammaExposureSection,
  dex: DeltaExposureSection,
  vex: VannaExposureSection,
  charm: CharmExposureSection,
  // Flow & Buildup is the canonical nav entry (Flow + OI Heatmap + Intraday
  // Charts + FII/DII, merged — see FlowBuildupWorkspace for why). The four
  // old slugs are kept mapped here so pre-existing deep links resolve to
  // the full workspace instead of 404-ing, same upgrade pattern as Dealer
  // Intelligence.
  'flow-buildup': FlowBuildupWorkspace,
  flow: FlowBuildupWorkspace,
  'oi-heatmap': FlowBuildupWorkspace,
  'intraday-charts': FlowBuildupWorkspace,
  'fii-dii': FlowBuildupWorkspace,
  // Volatility Regime is the canonical nav entry (IV Analytics + Vol
  // Surface + Expected Move + Liquidity Map, merged — see
  // VolatilityRegimeWorkspace for why). Old slugs upgrade the same way.
  'volatility-regime': VolatilityRegimeWorkspace,
  'iv-analytics': VolatilityRegimeWorkspace,
  'vol-surface': VolatilityRegimeWorkspace,
  'expected-move': VolatilityRegimeWorkspace,
  liquidity: VolatilityRegimeWorkspace,
  'strategy-builder': StrategyBuilderSection,
  'multi-strike-oi': MultiStrikeOiSection,
  screener: ScreenerSection,
  'expiry-calendar': ExpiryCalendarSection,
  'strategy-wizard': StrategyWizardSection,
  'multi-straddle': MultiStraddleSection,
  'futures-oi': FuturesOiSection,
  'technical-signals': TechnicalSignalsSection,
  watchlist: WatchlistSection,
  drafts: DraftsSection,
}

// Human titles for slugs that resolve into a component but are not nav entries
// (legacy deep links kept working after the workspace merges, plus the four
// standalone Greek pages which never had a SECTIONS entry). Titles, not
// redirects — the URL stays where the user put it.
const SECTION_TITLES = {
  greeks: { label: 'Dealer Intelligence', group: 'Positioning' },
  'dealer-positioning': { label: 'Dealer Intelligence', group: 'Positioning' },
  'key-levels': { label: 'Dealer Intelligence', group: 'Positioning' },
  gex: { label: 'Gamma Exposure', group: 'Positioning' },
  dex: { label: 'Delta Exposure', group: 'Positioning' },
  vex: { label: 'Vanna Exposure', group: 'Positioning' },
  charm: { label: 'Charm Exposure', group: 'Positioning' },
  flow: { label: 'Flow & Buildup', group: 'Flow & OI' },
  'oi-heatmap': { label: 'Flow & Buildup', group: 'Flow & OI' },
  'intraday-charts': { label: 'Flow & Buildup', group: 'Flow & OI' },
  'fii-dii': { label: 'Flow & Buildup', group: 'Flow & OI' },
  'iv-analytics': { label: 'Volatility Regime', group: 'Volatility' },
  'vol-surface': { label: 'Volatility Regime', group: 'Volatility' },
  'expected-move': { label: 'Volatility Regime', group: 'Volatility' },
  liquidity: { label: 'Volatility Regime', group: 'Volatility' },
}

const kbdStyle = {
  display: 'inline-block', padding: '0.05rem 0.3rem', borderRadius: '3px',
  background: 'rgba(255,255,255,0.05)', border: '1px solid var(--color-border)',
  color: '#94A3B8', fontFamily: 'var(--font-mono)',
}

function ComingSoon({ slug }) {
  return (
    <div className="glass-panel panel panel--spacious" style={{textAlign: 'center', color: 'var(--text-muted)'}}>
      "{slug}" is on the roadmap — not built yet.
    </div>
  )
}

export default function AnalyticsDashboard() {
  const location = useLocation()
  const navigate = useNavigate()
  // IS-03: bumping this re-mounts the section so "Retry" re-runs its fetch
  // instead of only hiding the banner.
  const [reloadKey, setReloadKey] = React.useState(0)
  // IS-04: the age of the most recent analytics response, for every view — fed by the
  // API client rather than wired into twenty section headers by hand.
  const [{ provenance }, setProvenanceTick] = React.useState(getLatest)
  React.useEffect(() => subscribeProvenance(() => setProvenanceTick(getLatest())), [])
  const slug = location.pathname.replace('/analytics/', '').replace(/\/$/, '') || 'dealer-intelligence'
  const Section = SECTION_COMPONENTS[slug]
  const error = useAnalyticsStore(s => s.error)
  const setError = useAnalyticsStore(s => s.setError)
  const current = SECTIONS.find(s => s.slug === slug)
  // Deep links that resolve into a workspace (or a standalone Greek page) but are
  // not themselves nav entries. Without this the header fell back to the raw
  // slug, so /analytics/gex was titled literally "gex" with no group
  // (found live 2026-10-30 — 15 affected URLs).
  const alias = SECTION_TITLES[slug]
  const pageTitle = current?.label || alias?.label || slug
  const pageGroup = current?.group || alias?.group
  const readySections = SECTIONS.filter(s => s.ready)
  const currentIdx = readySections.findIndex(s => s.slug === slug)

  // Error is shared store state (set by whichever section's poll last failed);
  // clear it on section switch so a stale error from the previous section
  // doesn't linger under a section that hasn't failed yet.
  useEffect(() => { setError(null) }, [slug, setError])

  // "[" / "]" step through sections in list order — a fast keyboard-only
  // way to scan the platform without reaching for the mouse, complementing
  // the "/" search shortcut in AnalyticsNavRail for jump-to-name navigation.
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return
      if (currentIdx < 0) return
      if (e.key === ']') {
        e.preventDefault()
        const next = readySections[(currentIdx + 1) % readySections.length]
        navigate(`/analytics/${next.slug}`)
      } else if (e.key === '[') {
        e.preventDefault()
        const prev = readySections[(currentIdx - 1 + readySections.length) % readySections.length]
        navigate(`/analytics/${prev.slug}`)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [currentIdx, readySections, navigate])

  return (
    <>
      <CommandPalette />
      <KeyboardShortcutsOverlay />
      <ContextBar />
      {/* SH-02: the view now has exactly one <h1>. This row used to be a
          breadcrumb caption ("Analytics / Option Chain") with no heading at all;
          the section name is promoted to the page title, the breadcrumb root
          becomes the eyebrow, and the shortcut hints stay on the right (IS-05
          moves them into the help overlay later). */}
      <PageHeader
        eyebrow="Analytics"
        title={pageTitle}
        subtitle={pageGroup ? `${pageGroup}` : undefined}
        actions={(
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.2rem' }}>
            <AsOf provenance={provenance} label="Data as of" />
            {currentIdx >= 0 ? (
          // P5: these read as debug output at 10px on a dense header. They are
          // secondary now — labelled, and dropped below 1200px where the `?`
          // overlay is the better affordance (live audit 2026-10-30).
          <div className="kbd-hints" style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)', fontFamily: 'var(--font-mono)', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
            <span aria-hidden="true" style={{ letterSpacing: '0.08em', textTransform: 'uppercase', marginRight: '0.15rem' }}>Keys</span>
            <kbd style={kbdStyle}>[</kbd> prev <span aria-hidden="true" style={{ opacity: 0.4 }}>·</span> <kbd style={kbdStyle}>]</kbd> next <span aria-hidden="true" style={{ opacity: 0.4 }}>·</span> <kbd style={kbdStyle}>/</kbd> search <span aria-hidden="true" style={{ opacity: 0.4 }}>·</span> <kbd style={kbdStyle}>?</kbd> help
          </div>
            ) : null}
          </div>
        )}
      />
      {error && (
        <div style={{ marginBottom: '0.6rem' }}>
          {/* IS-03: the dashboard banner, the per-section inline string and the
              boundary card were three error vocabularies. This one now uses the
              shared ErrorState, and its retry actually re-mounts the section
              (a key bump) instead of only hiding the message. */}
          <ErrorState
            title="Could not load this view"
            reason={error}
            onRetry={() => { setError(null); setReloadKey(k => k + 1) }}
            retryLabel="Retry"
          />
        </div>
      )}
      <SectionErrorBoundary key={`${slug}-${reloadKey}`}>
        <Suspense fallback={<LoadingSkeleton label={pageTitle ? `Loading ${pageTitle}…` : 'Loading…'} />}>
          {Section ? <Section /> : <ComingSoon slug={slug} />}
        </Suspense>
      </SectionErrorBoundary>
    </>
  )
}
