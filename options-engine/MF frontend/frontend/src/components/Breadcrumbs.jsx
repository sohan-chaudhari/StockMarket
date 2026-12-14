import { Link } from 'react-router-dom'
import { CaretRight } from './icons'

/**
 * Small token-styled breadcrumb trail.
 * `items` is an ordered list of `{ label, to? }`; the last item is the current
 * page and is rendered as plain text with `aria-current="page"`.
 */
export default function Breadcrumbs({ items = [], className = '' }) {
  const crumbs = items.filter((item) => item && item.label)
  if (crumbs.length === 0) return null

  return (
    <nav
      aria-label="Breadcrumb"
      className={`flex items-center flex-wrap gap-1 text-[0.75rem] text-[#8A9CB5] ${className}`}
    >
      <ol className="m-0 flex list-none flex-wrap items-center gap-1 p-0">
        {crumbs.map((item, i) => {
          const last = i === crumbs.length - 1
          const linkable = !last && item.to
          return (
            <li key={`${item.label}-${i}`} className="flex items-center gap-1">
              {i > 0 && (
                <CaretRight size={12} className="shrink-0 text-[#3F4A5A]" aria-hidden="true" />
              )}
              {linkable ? (
                <Link
                  to={item.to}
                  className="text-[#94A3B8] no-underline transition-colors hover:text-[#7BA8D0]"
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  className={
                    last
                      ? 'max-w-[280px] truncate font-medium text-[#E5E7EB]'
                      : 'text-[#94A3B8]'
                  }
                  aria-current={last ? 'page' : undefined}
                >
                  {item.label}
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
