import { useState } from 'react'
import { Eye, EyeSlash } from '../icons'

/**
 * A password field with a show/hide eye.
 *
 * Extracted rather than duplicated: the eye appeared in three different forms across the auth
 * pages (a checkbox on signup, a hand-rolled toggle on login, and nothing at all on reset and
 * delete). One component means one behaviour and one place to fix it.
 *
 * The toggle is a real button with `aria-label` and `aria-pressed`, so it is reachable and
 * announced - not a decorative icon that only responds to a mouse.
 */
export default function PasswordInput({
  id,
  value,
  onChange,
  autoComplete = 'current-password',
  className = '',
  placeholder = '••••••••',
  ...rest
}) {
  const [visible, setVisible] = useState(false)

  return (
    <div className="relative">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={onChange}
        autoComplete={autoComplete}
        placeholder={placeholder}
        // Room for the toggle, so the text never runs underneath it.
        className={`w-full rounded-md border bg-[#0B0F14] py-2 pl-3 pr-10 text-[0.85rem] text-[#E5E7EB]
                    outline-none transition-all duration-300 focus:border-[#4A7FB3] ${className}`}
        {...rest}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        tabIndex={-1}
        className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center
                   rounded text-[#8A9CB5] transition-colors hover:text-[#CBD2DC]"
      >
        {visible ? <EyeSlash size={15} /> : <Eye size={15} />}
      </button>
    </div>
  )
}
