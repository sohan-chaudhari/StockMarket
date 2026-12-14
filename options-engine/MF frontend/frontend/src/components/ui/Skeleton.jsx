/**
 * Skeleton — a content-shaped placeholder.
 *
 * Why this exists (UX-030): the old `SkeletonLoader` ignored its `lines` prop and always rendered
 * the same spinner, so a 6-line panel and a 1-line chip looked identical, and when a page-level
 * loader was mounted it rendered nothing at all — leaving an empty bordered box. A skeleton should
 * approximate the shape of the content that is coming (NN/g: skeleton screens scaffold a mental
 * model on a full-view region) without pretending work is happening that is not.
 *
 * `prefers-reduced-motion` is honoured globally (index.css disables the shimmer animation).
 */

export default function Skeleton({ lines = 3, className = '', variant = 'text', height }) {
  const n = Math.max(1, Math.min(Number(lines) || 1, 12))
  if (variant === 'chart') {
    // Dimension-true by default (UI-09). The loaded charts are `h-[300px]`
    // (`ReturnsBlock.jsx`, `GrowthOf10000.jsx`), so a fixed 180px placeholder made every one of
    // those sections jump ~120px the moment its data landed — the page settled over and over.
    // `height` covers the charts that are deliberately shorter (RankTrendChart 220; Methodology's
    // block 190).
    const px = Number(height) || 300
    return (
      <div className={`animate-pulse ${className}`} aria-hidden="true">
        <div className="w-full rounded-lg bg-[rgba(148,163,184,0.08)]" style={{ height: px }} />
      </div>
    )
  }
  if (variant === 'card') {
    return (
      <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${className}`} aria-hidden="true">
        {Array.from({ length: n }).map((_, i) => (
          <div key={i} className="h-16 rounded-lg bg-[rgba(148,163,184,0.07)] animate-pulse" />
        ))}
      </div>
    )
  }
  return (
    <div className={`animate-pulse ${className}`} aria-hidden="true">
      {Array.from({ length: n }).map((_, i) => (
        <div
          key={i}
          className="mb-2 h-3 rounded bg-[rgba(148,163,184,0.09)]"
          style={{ width: i === n - 1 ? '62%' : '100%' }}
        />
      ))}
    </div>
  )
}
