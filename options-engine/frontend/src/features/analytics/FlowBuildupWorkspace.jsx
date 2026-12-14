import React from 'react'
import FlowNarrativeBanner from './FlowNarrativeBanner'
import FlowSection from './sections/FlowSection'
import OIHeatmapSection from './sections/OIHeatmapSection'
import IntradayChartsSection from './sections/IntradayChartsSection'
import FiiDiiSection from './sections/FiiDiiSection'
import WorkspaceTabs, { useWorkspaceTab } from './WorkspaceTabs'

// LEVERAGE V3 decision-workspace redesign, workspace #2 of 5 (Flow &
// Buildup — "are traders and institutions building or unwinding positions,
// and in which direction").
//
// Flow, OI Heatmap, Intraday Charts, and FII/DII were 4 separate nav
// entries in 2 different groups (the first 3 in "Flow & OI", FII/DII
// stranded in "Tools" despite reading the same buildup/positioning
// question from a different data source). All four answer variations of
// "what side is the market building" — Flow gives the current aggregate
// read, OI Heatmap gives the strike-by-strike evidence behind it, Intraday
// gives the hours-long trend, and FII/DII gives the cash-market
// corroboration. One decision, one workspace.
//
// Layout: narrative pinned above a tab row, not a 4-section vertical
// stack — see DealerIntelligenceWorkspace for the reasoning (Sensibull/
// Bloomberg-style tab-switching over one long scroll). FlowNarrativeBanner
// runs its own independent poll of all three sources, so the narrative
// stays complete regardless of which tab is active. Every child component
// is mounted UNCHANGED, so this merge carries no logic risk.
const TABS = [
  { key: 'flow', label: 'Flow' },
  { key: 'oi-heatmap', label: 'OI Heatmap' },
  { key: 'intraday', label: 'Intraday' },
  { key: 'fii-dii', label: 'FII / DII' },
]
const STORE_KEY = 'leverage_flow_buildup_tab'

export default function FlowBuildupWorkspace() {
  const [active, setActive] = useWorkspaceTab(STORE_KEY, 'flow')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <FlowNarrativeBanner />
      <div className="glass-panel panel panel--tight">
        <WorkspaceTabs tabs={TABS} active={active} onChange={setActive} ariaLabel="Flow & Buildup section" />
      </div>
      {active === 'flow' && <FlowSection />}
      {active === 'oi-heatmap' && <OIHeatmapSection />}
      {active === 'intraday' && <IntradayChartsSection />}
      {active === 'fii-dii' && <FiiDiiSection />}
    </div>
  )
}
