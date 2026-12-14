import { theme } from '../../lib/theme'

export const pctColor = (pct) => {
  if (pct == null) return theme.text.muted
  if (pct >= 75) return theme.positive.base
  if (pct >= 40) return theme.warning.base
  return theme.negative.base
}

export const signColor = (v) =>
  v > 0 ? theme.positive.base : v < 0 ? theme.negative.base : theme.text.muted
