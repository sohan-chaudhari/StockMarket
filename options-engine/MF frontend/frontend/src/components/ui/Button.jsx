const VARIANTS = {
  primary:
    'bg-[rgba(74,127,179,0.15)] text-[#7BA8D0] border border-[rgba(74,127,179,0.25)] ' +
    'hover:bg-[rgba(74,127,179,0.25)] hover:border-[rgba(74,127,179,0.4)]',
  ghost:
    'bg-transparent text-[#9CA3B5] border border-[rgba(255,255,255,0.08)] ' +
    'hover:bg-[rgba(255,255,255,0.04)] hover:text-[#CBD2DC]',
  subtle:
    'bg-transparent text-[#94A3B8] border border-transparent ' +
    'hover:bg-[rgba(255,255,255,0.04)] hover:text-[#E5E7EB]',
}

const SIZES = {
  sm: 'h-8 px-3 text-xs gap-1.5',
  md: 'h-9 px-4 text-sm gap-2',
  icon: 'h-8 w-8 p-0',
}

/** Single button primitive for the app. */
export function Button({ variant = 'ghost', size = 'sm', className = '', children, type = 'button', ...props }) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  )
}

export default Button
