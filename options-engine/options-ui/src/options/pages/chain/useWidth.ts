import { useCallback, useEffect, useRef, useState } from "react"

/** Width of an element, so columns follow the box they are in (page or side panel), not the window. */
export function useWidth() {
  const [width, setWidth] = useState(0)
  const ro = useRef<ResizeObserver | null>(null)
  const setEl = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect()
    ro.current = null
    if (!el) return
    setWidth(Math.round(el.getBoundingClientRect().width))
    const obs = new ResizeObserver(() => setWidth(Math.round(el.getBoundingClientRect().width)))
    obs.observe(el)
    ro.current = obs
  }, [])
  useEffect(() => () => ro.current?.disconnect(), [])
  return [setEl, width] as const
}
