/**
 * Leverage — centralized visualization theme.
 * Single source of truth for chart colors so every surface shares the same
 * semantic treatment (positive green, negative red, accent blue, etc.).
 * Derived from the QuantScope design system (frontend_rahul) + Leverage tokens.
 *
 * UI-07: `font.mono` named **'JetBrains Mono'**, which this app never loads — `index.css` imports
 * Inter, Playfair Display and Space Grotesk only. Every chart that read this token therefore fell
 * through to the browser's default monospace, rendering numbers in a *different* typeface from the
 * `.val-*` / `.num` / `.recharts-text` styles, which use `var(--font-mono)`. It now names exactly what
 * the stylesheet loads, so the two token systems agree. (Making numerals truly monospaced is a
 * font-family change and would need approval — recorded, not assumed.)
 */
export const theme = {
  background: { primary: '#0A0A0A', secondary: '#131313', card: '#131313', elevated: '#1A1A1A' },
  border: {
    default: 'rgba(148,163,184,0.08)',
    light: 'rgba(148,163,184,0.04)',
    whiteLow: 'rgba(255,255,255,0.06)',
    whiteMid: 'rgba(255,255,255,0.08)',
    whiteHigh: 'rgba(255,255,255,0.1)',
  },
  text: { primary: '#E5E7EB', secondary: '#94A3B8', muted: '#8A9CB5' },
  accent: { base: '#4A7FB3', light: '#7BA8D0', bg: 'rgba(74,127,179,0.15)', bgSoft: 'rgba(74,127,179,0.08)', border: 'rgba(74,127,179,0.25)' },
  positive: { base: '#5CD68A', light: '#7FE0A6', bg: 'rgba(92,214,138,0.15)', bgSoft: 'rgba(92,214,138,0.08)', border: 'rgba(92,214,138,0.25)' },
  negative: { base: '#E89191', light: '#F2ADAD', bg: 'rgba(232,145,145,0.15)', bgSoft: 'rgba(232,145,145,0.08)', border: 'rgba(232,145,145,0.25)' },
  info: { base: '#4A7FB3', light: '#7BA8D0', bg: 'rgba(74,127,179,0.15)', bgSoft: 'rgba(74,127,179,0.08)', border: 'rgba(74,127,179,0.22)' },
  purple: { base: '#8FA6C4', light: '#AEC0D8', bg: 'rgba(143,166,196,0.12)', bgSoft: 'rgba(143,166,196,0.06)', border: 'rgba(143,166,196,0.22)' },
  warning: { base: '#C9B473', light: '#DACB96', bg: 'rgba(201,180,115,0.12)', bgSoft: 'rgba(201,180,115,0.06)', border: 'rgba(201,180,115,0.22)' },
  chartPalette: ['#4A7FB3', '#5CD68A', '#8FA6C4', '#7BA8D0', '#C9B473', '#7FE0A6', '#AEC0D8', '#E89191', '#DACB96', '#F2ADAD'],
  gradient: { accent: 'linear-gradient(135deg,#4A7FB3,#8FA6C4)', score: 'linear-gradient(90deg,#4A7FB3,#7BA8D0)' },
  font: { mono: "'Space Grotesk', ui-monospace, SFMono-Regular, Menlo, monospace" },
}

/** Positive/negative colour for a signed value. */
export function semanticColor(value, zeroValue) {
  if (value > 0) return theme.positive.base
  if (value < 0) return theme.negative.base
  return zeroValue ?? theme.text.muted
}

/** Soft filled-pill background for a signed value. */
export function semanticBg(value) {
  if (value > 0) return theme.positive.bgSoft
  if (value < 0) return theme.negative.bgSoft
  return 'rgba(255,255,255,0.04)'
}

export default theme
