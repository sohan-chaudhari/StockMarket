import Loader from './Loader'

/**
 * Blurred overlay with the Leverage loading mark — shown over a panel/card while
 * it is fetching or mutating, so the surface beneath stays dimmed and premium.
 * The parent must be `position: relative`.
 */
export default function LoadingOverlay({ show, label = 'Loading', size = 46 }) {
  if (!show) return null
  return (
    <div className="leverage-overlay" aria-busy="true">
      <Loader size={size} label={label} showLabel />
    </div>
  )
}
