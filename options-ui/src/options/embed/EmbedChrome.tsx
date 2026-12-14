/**
 * How the Options app fits into the main site (frontend/).
 *
 * - options.html shows the site's own header, ticker, nav, right tool strip (Calendar, Alerts,
 *   Paper Trade, Option Chain), slide-over sheet and unrealized-P&L bar, and loads this app in a
 *   frame for the page itself (Overview / Straddle & Strangle / Paper Trading / Insights).
 * - The site's Option Chain sheet, on every page, loads this app again with ?panel=chain and
 *   shows only the chain panel (ChainPanelApp), so the chain looks the same everywhere.
 * - When the page asks for its chain / calendar panel (setSheet), SheetBridge opens the site's
 *   sheet instead of a second panel inside the frame.
 */
import { useEffect } from "react"
import { ErrorBoundary } from "@/components/tv/ErrorBoundary"
import { useOptions } from "@/options/context"
import { ChainView } from "@/options/pages/chain/ChainView"
import { RailSheet } from "@/options/panels/RailSheet"

type HostSheet = { open: (panel: string, opts?: { tab?: string }) => void; close: () => void }

function hostSheet(): HostSheet | null {
  try {
    if (window.parent === window) return null
    return (window.parent as unknown as { LEVERAGE_SHEET?: HostSheet }).LEVERAGE_SHEET ?? null
  } catch {
    return null
  }
}

/** True when this frame is the chain panel inside the site's slide-over sheet. */
export const isChainPanel = new URLSearchParams(window.location.search).get("panel") === "chain"

/** Page mode: hand chain / calendar panel requests to the site's sheet; standalone, keep the app's own panel. */
export function SheetBridge() {
  const { sheet, setSheet, sheetTab } = useOptions()
  const host = hostSheet()
  useEffect(() => {
    if (!host || !sheet) return
    host.open(sheet === "chain" ? "option-chain" : "calendar", { tab: sheetTab })
    setSheet(null)
  }, [host, sheet, sheetTab, setSheet])
  return host ? null : <RailSheet />
}

/** Panel mode: only the chain panel, filling the frame. A link to a full page opens it on the Options page. */
export function ChainPanel() {
  useEffect(() => {
    const on = () => {
      const h = window.location.hash
      if (!h || /^#\/?(chain|today)?(\/|$)/.test(h)) return
      window.top!.location.href = new URL("../options.html" + h, window.location.href).href
    }
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && hostSheet()?.close()   // Esc closes the site's sheet
    window.addEventListener("hashchange", on)
    window.addEventListener("keydown", esc)
    return () => {
      window.removeEventListener("hashchange", on)
      window.removeEventListener("keydown", esc)
    }
  }, [])
  return (
    <div className="flex h-svh min-h-0 flex-col overflow-hidden bg-transparent px-2">
      <ErrorBoundary>
        <ChainView variant="panel" />
      </ErrorBoundary>
    </div>
  )
}
