import React from 'react'

export function Card({ title, icon: Icon, children, style, ...props }) {
  return (
    <div className="glass-panel" style={style} {...props}>
      {title && (
        <h3 style={{
          margin: '0 0 0.75rem 0', display: 'flex', alignItems: 'center',
          gap: '0.5rem', fontSize: 'var(--type-sm)', fontWeight: 600,
        }}>
          {Icon && <Icon size={16} />}
          {title}
        </h3>
      )}
      {children}
    </div>
  )
}
