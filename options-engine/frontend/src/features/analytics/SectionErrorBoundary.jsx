import React from 'react'
import { ErrorState } from '../../components/ui/States'
import Panel from '../../components/ui/Panel'

// Guards the lazy-loaded analytics sections. Two failure modes it catches:
//  1. A dynamic import() that fails to fetch its chunk — most commonly a
//     stale cache after a redeploy, where the hashed chunk name no longer
//     exists. Without this, React.lazy would throw and white-screen the app.
//  2. A runtime render error inside a section — now shown as a localized
//     message instead of taking down the whole analytics shell.
// AnalyticsDashboard renders this with key={slug} so navigating to another
// section remounts it and clears any prior error automatically.
//
// IS-03: this card and the dashboard's inline banner were two of the three
// error vocabularies the audit found. Both now render the shared `ErrorState`,
// which states the reason, reassures that nothing was changed, and offers
// exactly one way forward (a reload here — the boundary is the last resort).
export default class SectionErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      const isChunkError = /chunk|dynamically imported module|Failed to fetch/i.test(this.state.error?.message || '')
      return (
        <Panel>
          <ErrorState
            title={isChunkError
              ? 'This section could not be loaded'
              : 'This section hit an unexpected error'}
            reason={isChunkError
              ? 'The app may have updated in the background while this tab was open.'
              : (this.state.error?.message || 'An unexpected rendering error occurred.')}
            onRetry={() => window.location.reload()}
            retryLabel="Reload"
            reassure="Your positions, orders and settings are untouched."
            inline={false}
          />
        </Panel>
      )
    }
    return this.props.children
  }
}
