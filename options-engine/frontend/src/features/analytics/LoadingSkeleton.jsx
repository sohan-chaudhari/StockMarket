import React from 'react'
import { Skeleton } from '../../components/ui/States'
import Panel from '../../components/ui/Panel'

// Pulsing placeholder shown while a section's first fetch is in flight.
//
// IS-02: this used to be a **second** loading vocabulary — its own inline
// `@keyframes skel-pulse` plus hand-sized blocks — alongside `ui/Skeleton`'s
// shimmer and the plain "Loading…" strings. It now composes the shared
// `Skeleton` primitive, so there is one animation, one bar height and one
// radius across every panel. The public API (`label`) is unchanged, which is
// what allows the ~20 existing call sites to keep working.
export default function LoadingSkeleton({ label }) {
  return (
    <Panel aria-busy="true" aria-live="polite">
      {label && (
        <div style={{
          fontSize: 'var(--type-label)', color: 'var(--text-muted)',
          letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: '0.6rem',
        }}>
          {label}
        </div>
      )}
      <Skeleton variant="text" lines={3} />
      <div style={{ marginTop: '0.6rem' }}>
        <Skeleton variant="card" height="130px" radius="8px" />
      </div>
    </Panel>
  )
}
