import { useEffect } from 'react'
import Loader from './Loader'
import { useLoadingScope } from './LoadingScope'

/**
 * Full-screen page loading state — ONE Leverage loader fixed over the whole
 * viewport. Because it is `position: fixed`, if two ever mount during a boot
 * handoff they overlap exactly (no stacking, no scrollbar shift, no flicker),
 * and while mounted it suppresses every smaller loader on the page.
 */
export default function PageLoader({ label = 'Loading…', className = '' }) {
  const { registerPageLoader } = useLoadingScope()
  useEffect(() => registerPageLoader(), [registerPageLoader])

  return (
    <div className={`leverage-page-loader ${className}`} role="status" aria-busy="true" aria-live="polite">
      <Loader size={44} label={label} showLabel force />
    </div>
  )
}
