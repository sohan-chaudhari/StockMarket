import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { OptionsProvider } from "@/options/OptionsProvider"
import { OptionsWorkspace } from "@/options/OptionsWorkspace"
import { ChainPanel, SheetBridge, isChainPanel } from "@/options/embed/EmbedChrome"

/**
 * The Options section as embedded in the main site (see options/embed/EmbedChrome.tsx).
 * Synthetic data only: no backend calls.
 */
export function App() {
  return (
    <TooltipProvider delayDuration={200}>
      <OptionsProvider>
        {isChainPanel ? (
          <ChainPanel />
        ) : (
          <div className="min-h-svh bg-background">
            <main className="min-w-0 px-2">
              <OptionsWorkspace />
            </main>
            <SheetBridge />
          </div>
        )}
      </OptionsProvider>
      <Toaster position="bottom-right" offset={{ bottom: 16, right: 16 }} />
    </TooltipProvider>
  )
}

export default App
