import React from 'react'
import PanelHeader from '../../features/analytics/PanelHeader'

/**
 * Panel — the one surface primitive (CP-01).
 *
 * Every panel in the platform is `.glass-panel`; the only thing that ever varied
 * was a hardcoded inline padding, which is why the audit counted ~60 different
 * paddings on one class. Those call sites were normalised onto a named scale
 * (84 sites, four members) so density is chosen by name:
 *
 *   padding: 'compact'  (default) 1rem                body panels
 *            'flush'             1rem 1rem 0.25rem    header + chart, no bottom gutter
 *            'tight'             0.6rem 0.75rem       inline strips inside a panel
 *            'spacious'          2rem                 empty/error blocks
 *            'none'              0
 *
 * `title`/`right` render the shared `PanelHeader`; passing `subtitle` renders the
 * reference's two-line header (title + muted descriptor), which the audit's F-02
 * asked for and no section had.
 *
 *   <Panel title="Strike-Level GEX" right={<SignalBadge …/>}>
 *     <Chart />
 *   </Panel>
 *
 * `.glass-panel` stays the implementation detail — an element that combines it
 * with `panel panel--<size>` is byte-for-byte what this component renders, which
 * is what let the 84 existing sites be normalised without a JSX rewrite.
 */

const PADDING = {
  compact: 'panel--compact',
  flush: 'panel--flush',
  tight: 'panel--tight',
  spacious: 'panel--spacious',
  none: null,
}

export default function Panel({
  title,
  subtitle,
  right,
  padding = 'compact',
  variant = 'default',      // 'default' | 'primary' | 'supporting' | 'background'
  as: Tag = 'div',
  className = '',
  style,
  headerStyle,
  children,
  ...rest
}) {
  const classes = [
    'glass-panel',
    'panel',
    PADDING[padding],
    variant !== 'default' ? `glass-panel--${variant}` : null,
    className,
  ].filter(Boolean).join(' ')

  return (
    <Tag className={classes} style={style} {...rest}>
      {(title || right || subtitle) ? (
        <div style={headerStyle}>
          <PanelHeader
            title={(
              <>
                {title}
                {subtitle ? (
                  <span style={{
                    display: 'block',
                    marginTop: '0.15rem',
                    fontSize: 'var(--type-micro)',
                    letterSpacing: '0.01em',
                    textTransform: 'none',
                    color: 'var(--text-muted)',
                    fontWeight: 400,
                  }}>
                    {subtitle}
                  </span>
                ) : null}
              </>
            )}
            right={right}
          />
        </div>
      ) : null}
      {children}
    </Tag>
  )
}
