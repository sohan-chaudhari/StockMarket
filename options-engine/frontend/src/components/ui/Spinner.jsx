import React from 'react'

export function Spinner({ size = 16 }) {
  return (
    <span style={{
      display: 'inline-block',
      width: size, height: size,
      border: '2px solid rgba(255,255,255,0.1)',
      borderTopColor: 'var(--color-accent)',
      borderRadius: '50%',
      animation: 'spinner 0.6s linear infinite',
    }} />
  )
}
