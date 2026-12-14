import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { OptionsProvider } from "@/options/OptionsProvider"
import { OptionsWorkspace } from "@/options/OptionsWorkspace"
import { Shell } from "@/preview-shell/Shell"

/** Static preview: the Options workspace inside a replica of the main site's chrome. */
export function App() {
  return (
    <TooltipProvider delayDuration={200}>
      <OptionsProvider>
        <Shell>
          <OptionsWorkspace />
        </Shell>
      </OptionsProvider>
      <Toaster position="bottom-right" offset={{ bottom: 60, right: 60 }} />
    </TooltipProvider>
  )
}

export default App
