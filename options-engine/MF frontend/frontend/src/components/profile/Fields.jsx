/** Small labelled form primitives shared by the profile and goal forms. */
export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="label-md mb-1.5 block">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[0.7rem] text-[#8A9CB5]">{hint}</span> : null}
    </label>
  )
}

export function TextInput({ className = '', ...props }) {
  return <input className={`input-glass ${className}`} {...props} />
}

export function NumberInput({ className = '', ...props }) {
  return <input type="number" className={`input-glass ${className}`} {...props} />
}

export function Select({ className = '', children, ...props }) {
  return (
    <select className={`input-glass cursor-pointer ${className}`} {...props}>
      {children}
    </select>
  )
}

export function Checkbox({ label, className = '', ...props }) {
  return (
    <label className={`flex items-center gap-2 text-[0.8rem] text-[#CBD2DC] ${className}`}>
      <input type="checkbox" className="h-4 w-4 accent-[#4A7FB3]" {...props} />
      {label}
    </label>
  )
}

/** Quiet key/value row used in section read views. */
export function InfoRow({ label, children, last = false }) {
  return (
    <div
      className={`flex items-center justify-between gap-4 py-2.5 ${
        last ? '' : 'border-b border-[rgba(255,255,255,0.04)]'
      }`}
    >
      <span className="text-[0.8rem] text-[#94A3B8]">{label}</span>
      <span className="text-right text-[0.85rem] font-medium text-[#E5E7EB]">{children}</span>
    </div>
  )
}
