/**
 * PageHeader — the one page-title block (UI-14).
 *
 * Six sibling pages declared the same header six different ways: an `h1` at 1.4rem, 1.35rem, 1.25rem
 * and `text-xl`; subtitles at 0.78 / 0.8 / 0.85 / 0.875rem; and three different arrangements of the
 * action row. None of those differences was a decision — they were drift. The *role* is fixed here,
 * and the styling with it.
 *
 * **No new type sizes.** This applies the app's dominant page-title style (1.4rem title, 0.8rem
 * subtitle) consistently rather than inventing a scale; the existing sizes are preserved.
 *
 * Deliberately not used everywhere: **Fund Detail** is breadcrumb-led (no `h1` by design) and the
 * **Dashboard** is hero-led. Those are the two documented exceptions, not accidents.
 *
 * @param title     the page title (rendered as the page's single `h1`)
 * @param subtitle  one line of context, in secondary text
 * @param actions   controls for the right-hand side; wrap under the title on narrow screens
 * @param children  anything that belongs under the subtitle (a disclosure note, a status line)
 */
export function PageHeader({ title, subtitle, actions, children, className = '' }) {
  return (
    <header className={`mb-6 flex flex-wrap items-start justify-between gap-4 ${className}`}>
      <div className="min-w-0">
        {title && (
          <h1 className="m-0 text-[1.4rem] font-semibold leading-tight text-[#E5E7EB]">{title}</h1>
        )}
        {subtitle && <p className="m-0 mt-1 text-[0.8rem] text-[#94A3B8]">{subtitle}</p>}
        {children}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}

export default PageHeader
