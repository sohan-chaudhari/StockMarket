/** Canvas charts can't read CSS variables, so rulebook tokens are resolved at runtime (no hardcoded hex). */
export const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export function alpha(color: string, a: number) {
  const h = color.replace("#", "")
  if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(h)) return color
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h, 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}
