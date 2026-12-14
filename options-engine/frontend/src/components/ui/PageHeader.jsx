/**
 * PageHeader — the one visible page title for a view (SH-02).
 *
 * Why this exists: the audit's A-03 found **zero `<h1>` elements anywhere in the
 * application**, so a screen-reader user never heard what page they were on, and
 * the visual hierarchy had no top level either (every view started straight into
 * a panel caption). The reference gives each page a single `<h1>` at `1.4rem/600`
 * with an optional subtitle and a right-hand actions slot.
 *
 * Rules of use:
 *  - exactly ONE PageHeader per view (it renders the `<h1>`);
 *  - `eyebrow` is for breadcrumb-ish context ("Analytics"), not for the title;
 *  - `actions` sits right and wraps under the title on narrow viewports;
 *  - never use it inside a panel — panels use `PanelHeader`.
 *
 *   <PageHeader eyebrow="Analytics" title="Option Chain" subtitle="Chain & Screen"
 *               actions={<button …/>} />
 */
export default function PageHeader({ eyebrow, title, subtitle, actions, style }) {
  return (
    <header
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        gap: '0.75rem 1rem',
        flexWrap: 'wrap',
        marginBottom: '0.75rem',
        ...style,
      }}
    >
      <div style={{ minWidth: 0 }}>
        {eyebrow ? (
          <div style={{
            fontSize: 'var(--type-micro)',
            color: 'var(--text-muted)',
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            fontWeight: 500,
            marginBottom: '0.2rem',
          }}>
            {eyebrow}
          </div>
        ) : null}
        <h1 style={{
          margin: 0,
          fontFamily: 'var(--font-heading)',
          fontSize: '1.4rem',
          fontWeight: 600,
          lineHeight: 1.2,
          letterSpacing: '-0.01em',
          color: 'var(--color-text-primary)',
        }}>
          {title}
        </h1>
        {subtitle ? (
          <p style={{
            margin: '0.25rem 0 0',
            fontSize: 'var(--type-sm)',
            color: 'var(--text-muted)',
            lineHeight: 1.4,
          }}>
            {subtitle}
          </p>
        ) : null}
      </div>
      {actions ? <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>{actions}</div> : null}
    </header>
  )
}
