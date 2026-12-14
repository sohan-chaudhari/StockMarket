import { lazy, Suspense, useState } from 'react'
import Layout from '../components/Layout'
import { SkeletonLoader } from '../components/ui'
import { theme } from '../lib/theme'

/**
 * ONE Portfolio page.
 *
 * There used to be two near-identical pages — `/portfolio` (the *model* book) and
 * `/portfolio/holdings` (what you *actually* own) — both called "Portfolio". Which one you were
 * looking at changed what every number meant, which is exactly the confusion the owner hit.
 *
 * Now there is one page with one tab bar, and each tab says what it is:
 *   My portfolio  — your own transactions (the default; this is what matters)
 *   Model plan    — what the engine recommends, clearly labelled as a model
 *   Look-through  — sector/stock exposure of the model book
 *   Performance   — the realised series vs the benchmark
 *
 * No tab re-implements another, and nothing is stated twice.
 *
 * **Code-split.** Every tab body that draws a chart pulls in Recharts, and statically importing
 * all four put the whole charting stack in the `Portfolio` chunk (~138 KB) before the page could
 * paint — even though the shell and the default tab's own data come first. Each tab is now its own
 * chunk, loaded on first open.
 */

const HoldingsWorkspace = lazy(() => import('../components/portfolio/HoldingsWorkspace'))
const PortfolioAnalytics = lazy(() => import('./PortfolioAnalytics'))
const PortfolioXray = lazy(() => import('./PortfolioXray'))
const PortfolioHistory = lazy(() => import('./PortfolioHistory'))

function TabFallback() {
  return (
    <div className="rounded-lg border p-4" style={{ borderColor: theme.border.whiteLow }}>
      <SkeletonLoader lines={6} />
    </div>
  )
}

const TABS = [
  { key: 'mine', label: 'My portfolio', hint: 'What you actually own — your transactions, valued and diagnosed' },
  { key: 'plan', label: 'Model plan', hint: 'What the engine recommends for your profile — a model, not your holdings' },
  { key: 'xray', label: 'Look-through', hint: 'The model book by sector and underlying stock' },
  { key: 'history', label: 'Performance', hint: 'The model book’s realised series against its benchmark' },
]

export default function Portfolio() {
  const [tab, setTab] = useState('mine')
  const active = TABS.find((t) => t.key === tab) ?? TABS[0]

  return (
    <Layout>
      <div className="flex flex-col gap-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[1.35rem] font-semibold leading-tight" style={{ color: theme.text.primary }}>
              Portfolio
            </h1>
            <p className="mt-1 text-[0.8rem]" style={{ color: theme.text.muted }}>{active.hint}</p>
          </div>
          <div role="tablist" aria-label="Portfolio views"
            className="flex flex-wrap gap-1 rounded-lg border p-1"
            style={{ borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.015)' }}>
            {TABS.map((t) => {
              const on = t.key === tab
              return (
                <button key={t.key} type="button" role="tab" id={`tab-${t.key}`} aria-controls={`panel-${t.key}`} aria-selected={on}
                  onClick={() => setTab(t.key)}
                  className="rounded-md px-3 py-1.5 text-[0.8rem] font-medium transition-colors"
                  style={{
                    color: on ? theme.text.primary : theme.text.muted,
                    background: on ? 'rgba(74,127,179,0.16)' : 'transparent',
                    border: `1px solid ${on ? theme.accent.border : 'transparent'}`,
                  }}>
                  {t.label}
                </button>
              )
            })}
          </div>
        </header>

        <Suspense fallback={<TabFallback />}>
          {tab === 'mine' && (
            <div role="tabpanel" id="panel-mine" aria-labelledby="tab-mine" tabIndex={0}>
              <HoldingsWorkspace />
            </div>
          )}
          {tab === 'plan' && (
            <div role="tabpanel" id="panel-plan" aria-labelledby="tab-plan" tabIndex={0}>
              <PortfolioAnalytics embedded />
            </div>
          )}
          {tab === 'xray' && (
            <div role="tabpanel" id="panel-xray" aria-labelledby="tab-xray" tabIndex={0}>
              <PortfolioXray embedded />
            </div>
          )}
          {tab === 'history' && (
            <div role="tabpanel" id="panel-history" aria-labelledby="tab-history" tabIndex={0}>
              <PortfolioHistory embedded />
            </div>
          )}
        </Suspense>
      </div>
    </Layout>
  )
}
