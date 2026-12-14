import React from 'react'
import { RadialBarChart, RadialBar, PolarAngleAxis } from 'recharts'

// Semi-circle gauge for a 0-100 score (IV Rank/Percentile, POP, normalized
// dealer-flow score). Shared across IV Analytics, Strategy Builder, Dealer
// Positioning instead of each rendering a bare number.
export default function RadialGauge({ value, label, size = 110, color }) {
  const pct = Math.max(0, Math.min(100, value ?? 0))
  const resolvedColor = color || (pct >= 66 ? '#DD6B20' : pct <= 33 ? 'var(--color-accent-blue)' : 'var(--color-warning)')
  const data = [{ value: pct, fill: resolvedColor }]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: size }}>
      <RadialBarChart
        width={size}
        height={size * 0.62}
        cx={size / 2}
        cy={size * 0.58}
        innerRadius={size * 0.32}
        outerRadius={size * 0.46}
        barSize={size * 0.14}
        startAngle={180}
        endAngle={0}
        data={data}
      >
        <PolarAngleAxis type="number" domain={[0, 100]} angleAxisId={0} tick={false} />
        <RadialBar background={{ fill: 'rgba(255,255,255,0.06)' }} dataKey="value" cornerRadius={6} angleAxisId={0} />
      </RadialBarChart>
      <div style={{ marginTop: '-1.6rem', fontFamily: 'var(--font-mono)', fontSize: '1rem', fontWeight: 700, color: resolvedColor }}>
        {value != null ? Math.round(pct) : '--'}
      </div>
      {label && <div style={{ marginTop: '0.2rem', fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', textAlign: 'center' }}>{label}</div>}
    </div>
  )
}
