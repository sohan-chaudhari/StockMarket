/**
 * Canonical surface/panel. Uses the shared `.glassy` treatment (solid border,
 * hover = lift only) so every card in the app has one look.
 */
export function Panel({ title, subtitle, action, children, className = '', bodyClassName = '', bodyFlush = false, hover = false, id }) {
  const hasHeader = Boolean(title || subtitle || action)
  return (
    <section id={id} className={`glassy rounded-xl ${hover ? 'card-hover' : ''} ${className}`}>
      {hasHeader && (
        <div className="flex items-start justify-between gap-4 px-5 pt-3.5 pb-2.5">
          <div className="min-w-0">
            {title && <h3 className="text-[0.95rem] font-semibold text-[#E5E7EB] leading-tight">{title}</h3>}
            {subtitle && <p className="text-[0.8rem] text-[#94A3B8] mt-0.5">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {/* `bodyFlush` is a real prop (UI-22). Thirteen call sites previously reached for
          `bodyFlush` to defeat this padding — an escalation of force against the component
          rather than a variant of it, and invisible to anyone reading the Panel API. */}
      <div className={`${bodyFlush ? '' : 'px-5 pb-5'} ${!hasHeader && !bodyFlush ? 'pt-5' : ''} ${bodyClassName}`}>
        {children}
      </div>
    </section>
  )
}

export default Panel
