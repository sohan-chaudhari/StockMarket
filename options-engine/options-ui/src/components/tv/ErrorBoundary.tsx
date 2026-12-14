import { Component, type ReactNode } from "react"
import { Button } from "@/components/ui/button"

/** One failing view shows a retry message instead of blanking the Options page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" className="py-10 text-center">
        <p className="t-body text-secondary-text">This view could not be drawn.</p>
        <Button variant="outline" className="mt-3" onClick={() => this.setState({ failed: false })}>
          Try again
        </Button>
      </div>
    )
  }
}
