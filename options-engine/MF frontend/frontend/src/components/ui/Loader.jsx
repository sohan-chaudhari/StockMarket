import { useLoadingScope } from './LoadingScope'

/**
 * Premium Leverage loading mark — a single thin "comet-tail" ring sweeping around
 * the Leverage mark. Minimal, monochrome, no nested rings. The one canonical
 * loading indicator across the app.
 *
 * `force` bypasses the single-loader coordinator (used by PageLoader itself).
 */
export default function Loader({ size = 44, label = 'Loading', showLabel = false, force = false, className = '' }) {
  const { pageLoading } = useLoadingScope()
  if (pageLoading && !force) return null

  const mark = Math.round(size * 0.34)
  return (
    <div role="status" aria-live="polite" className={`leverage-loader ${className}`}>
      <span className="leverage-loader__mark-wrap" style={{ width: size, height: size }}>
        <span className="leverage-loader__sweep" aria-hidden="true" />
        <img
          src="/leverage-icon.svg"
          alt=""
          aria-hidden="true"
          className="leverage-loader__mark"
          style={{ width: mark, height: mark }}
        />
      </span>
      {showLabel && label ? <span className="leverage-loader__label">{label}</span> : null}
      <span className="sr-only">{label}</span>
    </div>
  )
}
