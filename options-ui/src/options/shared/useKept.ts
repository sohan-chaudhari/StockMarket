import { useState, type Dispatch, type SetStateAction } from "react"

const kept = new Map<string, unknown>()

/** useState that survives the view being unmounted, so switching tabs does not reset filters. */
export function useKept<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial instanceof Function ? initial() : initial))
  kept.set(key, value)
  return [value, setValue]
}
