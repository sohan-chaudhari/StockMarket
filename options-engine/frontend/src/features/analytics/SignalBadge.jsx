import React from 'react'

// Signal-direction colors — deliberately NOT the instrument-side teal/orange
// used for call/put identity elsewhere (StrikeProfileChart, OI bars, etc).
// Before this fix, a "bullish" badge and a "call" data series both rendered
// in the same teal, and "bearish"/"put" shared the same orange — a real
// ambiguity flagged in the UI/UX audit (e.g. a negative Net GEX badge and a
// put's OI bar were visually identical in hue despite meaning unrelated
// things). This component is used platform-wide for regime/signal/buildup
// badges, so fixing it here corrects the ambiguity everywhere at once.
const TONE_COLORS = {
  bullish: '#5CD68A',
  bearish: '#E89191',
  neutral: '#8A9CB5',
  warn: '#D69E2E',
}

function toneFor(text) {
  const t = String(text || '').toUpperCase()
  // Compound OI-buildup terms first: "SHORT_COVERING" and "LONG_UNWINDING"
  // contain "SHORT"/"LONG" but mean the OPPOSITE of the generic substring
  // match below (short covering is bullish, long unwinding is bearish) —
  // checking these first avoids misclassifying them.
  if (t.includes('SHORT_COVERING')) return 'bullish'
  if (t.includes('LONG_UNWINDING')) return 'bearish'
  if (t.includes('BULL') || t.includes('LONG') || t.includes('BUY') || t === 'HIGH') return 'bullish'
  if (t.includes('BEAR') || t.includes('SHORT') || t.includes('SELL') || t === 'LOW') return 'bearish'
  if (t.includes('NEUTRAL') || t === '--' || !t) return 'neutral'
  return 'warn'
}

export default function SignalBadge({ text, tone }) {
  const resolvedTone = tone || toneFor(text)
  const color = TONE_COLORS[resolvedTone] || TONE_COLORS.neutral
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
      padding: '0.25rem 0.6rem', borderRadius: '999px',
      background: `${color}1A`, border: `1px solid ${color}55`,
      color, fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 700,
      letterSpacing: '0.04em', textTransform: 'uppercase',
    }}>
      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: color }} />
      {text || '--'}
    </span>
  )
}
