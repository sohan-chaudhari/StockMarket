/**
 * Metric — the one metric-tile shape for the whole platform (CP-04).
 *
 * Why this exists: the audit found the metric surfaces disagreeing with each
 * other — `AnalyticsMetric` rendered its label at 8px and its value at a
 * `0.85rem` fallback while the token said `0.95rem` (U-10), `ContextBar` had its
 * own inline pair, and sections such as `FiiDiiSection` hand-rolled a third.
 * The hierarchy in §10 of the UI implementation doc says there is exactly one
 * shape: label (11px uppercase muted) over value (mono, tabular), with **one
 * hero number per view** at the hero size.
 *
 * Usage:
 *   <MetricGrid>
 *     <Metric label="Net GEX" value={fmtCr(gex)} color="var(--signal-bullish)" hero />
 *     <Metric label="Call GEX" value={fmtCr(call)} />
 *   </MetricGrid>
 *
 * `hero` is a promise to the reader that this is the page's decisive number —
 * use it on **exactly one** tile per view. `sub` is for a unit/as-of note.
 */
export function Metric({ label, value, color = 'var(--text-primary-alt)', hero = false, sub, align = 'left', style }) {
  return (
    <div style={{ textAlign: align, minWidth: 0, ...style }}>
      <div style={{
        fontSize: 'var(--type-label)',
        color: 'var(--text-muted)',
        letterSpacing: '0.05em',
        textTransform: 'uppercase',
        fontWeight: 500,
        lineHeight: 1.3,
        marginBottom: hero ? '0.3rem' : '0.15rem',
        whiteSpace: 'normal',
      }}>
        {label}
      </div>
      <div style={{
        fontFamily: 'var(--font-mono)',
        fontSize: hero ? 'var(--type-hero)' : 'var(--type-metric)',
        fontWeight: hero ? 700 : 600,
        color,
        lineHeight: 1.15,
        fontVariantNumeric: 'tabular-nums',
        overflowWrap: 'anywhere',
      }}>
        {value}
      </div>
      {sub ? (
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
          {sub}
        </div>
      ) : null}
    </div>
  )
}

/**
 * MetricGrid — responsive metric row.
 *
 * Replaces the fixed `repeat(4, 1fr)` / `repeat(5, 1fr)` grids that never
 * collapsed (RS-01): below the minimum tile width the row wraps instead of
 * squeezing four 8-character numbers into a phone.
 */
export function MetricGrid({ children, min = 110, gap = '0.75rem', style }) {
  return (
    <div style={{
      display: 'grid',
      gridTemplateColumns: `repeat(auto-fit, minmax(${typeof min === 'number' ? `${min}px` : min}, 1fr))`,
      gap,
      ...style,
    }}>
      {children}
    </div>
  )
}

export default Metric
