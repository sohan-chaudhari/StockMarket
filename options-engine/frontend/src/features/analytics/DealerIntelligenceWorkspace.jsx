import React from 'react'
import MarketNarrativeBanner from './MarketNarrativeBanner'
import KeyLevelsSection from './sections/KeyLevelsSection'
import DealerPositioningSection from './sections/DealerPositioningSection'
import DealerGreeksWorkspace from './DealerGreeksWorkspace'
import WorkspaceTabs, { useWorkspaceTab } from './WorkspaceTabs'

// LEVERAGE V3 decision-workspace redesign, workspace #1 of 5 (Dealer
// Intelligence — "will dealers' hedging push or pin price").
//
// Key Levels, Dealer Positioning, and the four Greek pages were three
// separate nav entries in two different groups (Key Levels sat alone in an
// otherwise-empty "Overview" group) despite: Key Levels being a client-side
// synthesis of GEX + Flow + OI data, Dealer Positioning's `context` object
// being the same GEX aggregate/gamma-regime/max-pain/pin-strike fields GEX
// itself renders, and all four Greeks already sharing one backend pipeline.
// They are one decision, not four pages, so they're now one workspace.
//
// Layout: the narrative banner is PINNED above a tab row rather than
// stacking all three sections vertically — both the Sensibull and Bloomberg
// reference material this pass studied favor tab-switching between related
// analyses over one long scroll for a screen meant to stay open all day.
// The narrative already gives the "what's happening" summary without
// needing every section on screen simultaneously; the tabs are the
// progressively deeper "actionable levels -> scored evidence -> per-Greek
// drilldown" reads the hierarchy called for.
//
// Every child component is mounted UNCHANGED — this file only sequences
// them — so each keeps its own polling/store slice and this workspace merge
// carries no logic risk, the same approach Phase G1 used for the Greek tabs.
const TABS = [
  { key: 'levels', label: 'Key Levels' },
  { key: 'positioning', label: 'Dealer Positioning' },
  { key: 'greeks', label: 'Dealer Greeks' },
]
const STORE_KEY = 'leverage_dealer_intel_tab'

export default function DealerIntelligenceWorkspace() {
  const [active, setActive] = useWorkspaceTab(STORE_KEY, 'levels')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <MarketNarrativeBanner />
      <div className="glass-panel panel panel--tight">
        <WorkspaceTabs tabs={TABS} active={active} onChange={setActive} ariaLabel="Dealer Intelligence section" />
      </div>
      {active === 'levels' && <KeyLevelsSection />}
      {active === 'positioning' && <DealerPositioningSection />}
      {active === 'greeks' && <DealerGreeksWorkspace />}
    </div>
  )
}
