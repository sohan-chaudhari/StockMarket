import React from 'react'
import VolatilityNarrativeBanner from './VolatilityNarrativeBanner'
import IVAnalyticsSection from './sections/IVAnalyticsSection'
import VolSurfaceSection from './sections/VolSurfaceSection'
import ExpectedMoveSection from './sections/ExpectedMoveSection'
import LiquiditySection from './sections/LiquiditySection'
import WorkspaceTabs, { useWorkspaceTab } from './WorkspaceTabs'

// LEVERAGE V3 decision-workspace redesign, workspace #3 of 5 (Volatility
// Regime — "is volatility cheap or expensive, and how should that shape
// sizing/pricing/execution").
//
// IV Analytics, Vol Surface, Expected Move, and Liquidity Map were 4 nav
// entries in the same "Volatility"/"Chain & Screen" split despite all
// pricing off the same underlying IV surface: IV Analytics gives the level
// (percentile) and rate-of-change (expanding/crushing), Vol Surface gives
// the shape across expiries (contango/inverted), Expected Move translates
// that IV into an actual probability-banded price range, and Liquidity
// tells you whether you can execute a view on this regime efficiently.
// One decision, one workspace.
//
// Layout: narrative pinned above a tab row, not a 4-section vertical
// stack — see DealerIntelligenceWorkspace for the reasoning.
// VolatilityNarrativeBanner runs its own independent poll of all four
// sources, so the narrative stays complete regardless of which tab is
// active. Every child component is mounted UNCHANGED, so this merge
// carries no logic risk.
const TABS = [
  { key: 'iv-analytics', label: 'IV Analytics' },
  { key: 'vol-surface', label: 'Vol Surface' },
  { key: 'expected-move', label: 'Expected Move' },
  { key: 'liquidity', label: 'Liquidity' },
]
const STORE_KEY = 'leverage_volatility_regime_tab'

export default function VolatilityRegimeWorkspace() {
  const [active, setActive] = useWorkspaceTab(STORE_KEY, 'iv-analytics')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <VolatilityNarrativeBanner />
      <div className="glass-panel panel panel--tight">
        <WorkspaceTabs tabs={TABS} active={active} onChange={setActive} ariaLabel="Volatility Regime section" />
      </div>
      {active === 'iv-analytics' && <IVAnalyticsSection />}
      {active === 'vol-surface' && <VolSurfaceSection />}
      {active === 'expected-move' && <ExpectedMoveSection />}
      {active === 'liquidity' && <LiquiditySection />}
    </div>
  )
}
