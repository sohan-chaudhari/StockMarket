const VARIANTS = {
  green: 'bg-[rgba(92,214,138,0.15)] text-[#5CD68A] border-[rgba(92,214,138,0.25)]',
  red: 'bg-[rgba(232,145,145,0.15)] text-[#E89191] border-[rgba(232,145,145,0.25)]',
  blue: 'bg-[rgba(74,127,179,0.12)] text-[#7BA8D0] border-[rgba(74,127,179,0.2)]',
  purple: 'bg-[rgba(143,166,196,0.12)] text-[#AEC0D8] border-[rgba(143,166,196,0.18)]',
  amber: 'bg-[rgba(201,180,115,0.12)] text-[#C9B473] border-[rgba(201,180,115,0.2)]',
  default: 'bg-[rgba(176,186,201,0.08)] text-[#CBD2DC] border-[rgba(176,186,201,0.12)]',
}

export function Badge({ children, variant = 'default', className = '', size = 'sm' }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded font-medium border ${VARIANTS[variant]} ${
        size === 'sm' ? 'px-2 py-[0.15rem] text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${className}`}
    >
      {children}
    </span>
  )
}

export default Badge
