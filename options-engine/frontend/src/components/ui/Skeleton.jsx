import React from 'react'

export function Skeleton({ width = '100%', height = '1rem', style }) {
  return (
    <div
      className="skeleton skeleton-text"
      style={{ width, height, ...style }}
    />
  )
}
