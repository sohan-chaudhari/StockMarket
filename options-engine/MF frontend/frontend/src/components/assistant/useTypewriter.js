import { useEffect, useState } from 'react'

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Streaming-like reveal of `text`. When `enabled` is false or the user prefers
 * reduced motion, the full text is shown immediately (no animation).
 */
export default function useTypewriter(text, { enabled = true, charsPerTick = 3, intervalMs = 16 } = {}) {
  const full = typeof text === 'string' ? text : ''
  const reduced = prefersReducedMotion()
  const instant = !enabled || reduced
  const [count, setCount] = useState(() => (instant ? full.length : 0))

  useEffect(() => {
    if (instant || !full) {
      setCount(full.length)
      return undefined
    }
    setCount(0)
    const id = setInterval(() => {
      setCount((current) => {
        const next = Math.min(full.length, current + charsPerTick)
        if (next >= full.length) clearInterval(id)
        return next
      })
    }, intervalMs)
    return () => clearInterval(id)
  }, [full, instant, charsPerTick, intervalMs])

  return { text: full.slice(0, count), done: count >= full.length }
}
