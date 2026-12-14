import Skeleton from './Skeleton'

/**
 * SkeletonLoader — the inline placeholder used inside Panels and sections.
 *
 * UX-030: it now honours `lines` (it used to ignore it and always render the same spinner), and it
 * renders a content-shaped skeleton rather than nothing when a page-level loader is present. Kept
 * under the same name so every existing call site upgrades automatically.
 */
export default function SkeletonLoader({ className = '', label = 'Loading', lines = 3, variant = 'text', height }) {
  return (
    <div className={`py-3 ${className}`} aria-busy="true">
      <span className="sr-only" role="status" aria-live="polite">{label}</span>
      <Skeleton lines={lines} variant={variant} height={height} />
    </div>
  )
}
