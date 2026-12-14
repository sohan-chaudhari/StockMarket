import { createContext, useCallback, useContext, useMemo, useState } from 'react'

/**
 * Coordinates loading indicators so only ONE full-viewport loader is visible at a time, and while
 * one is mounted the smaller Loader/Skeleton instances are suppressed (no "spinner inside a
 * spinner").
 *
 * UX-031: this used to be a boolean. That is a race — with two page loaders mounted during a
 * handoff, whichever unmounted first cleared the flag and let the other's spinners reappear. It is
 * now a **set of tokens**: each page loader registers on mount and unregisters on unmount, and
 * `pageLoading` is derived from the set being non-empty, so the state cannot be cleared early.
 */
const LoadingScopeContext = createContext({
  pageLoading: false,
  registerPageLoader: () => () => {},
})

export const useLoadingScope = () => useContext(LoadingScopeContext)

export function LoadingScopeProvider({ children }) {
  const [tokens, setTokens] = useState(() => new Set())

  const registerPageLoader = useCallback(() => {
    const token = Symbol('page-loader')
    setTokens((prev) => {
      const next = new Set(prev)
      next.add(token)
      return next
    })
    return () => {
      setTokens((prev) => {
        if (!prev.has(token)) return prev
        const next = new Set(prev)
        next.delete(token)
        return next
      })
    }
  }, [])

  const value = useMemo(
    () => ({ pageLoading: tokens.size > 0, registerPageLoader }),
    [tokens, registerPageLoader],
  )

  return (
    <LoadingScopeContext.Provider value={value}>
      {children}
    </LoadingScopeContext.Provider>
  )
}
