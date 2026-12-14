import React, { useEffect, useState } from 'react'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { fetchExpiryCalendar } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'

const INDICES = ['NIFTY', 'BANKNIFTY', 'FINNIFTY']

const labelStyle = {
  fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em',
  textTransform: 'uppercase', marginBottom: '0.6rem',
}

function formatDte(days, isToday) {
  if (isToday) return 'TODAY'
  if (days < 1) return `${Math.round(days * 24)}h`
  return `${days.toFixed(1)}d`
}

function IndexExpiryCard({ symbol, expiries }) {
  return (
    <div className="glass-panel panel panel--compact" style={{flex: 1, minWidth: 0}}>
      <div style={labelStyle}>{symbol}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {(expiries || []).map((e, i) => {
          const near = e.is_today || e.days_to_expiry <= 1
          return (
            <div
              key={e.date}
              style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                padding: '0.4rem 0.5rem', borderRadius: '6px',
                background: e.is_today ? 'rgba(74, 127, 179, 0.1)' : i % 2 === 0 ? 'rgba(255,255,255,0.02)' : 'transparent',
                border: e.is_today ? '1px solid rgba(74, 127, 179, 0.35)' : '1px solid transparent',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: '#E2E8F0' }}>
                  {e.date}
                </span>
                <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8' }}>{e.weekday}</span>
              </div>
              <span
                style={{
                  fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 700,
                  color: e.is_today ? 'var(--color-accent-blue)' : near ? 'var(--color-warning)' : '#94A3B8',
                }}
              >
                {formatDte(e.days_to_expiry, e.is_today)}
              </span>
            </div>
          )
        })}
        {(!expiries || expiries.length === 0) && (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1rem' }}>
            No upcoming expiries.
          </div>
        )}
      </div>
    </div>
  )
}

function daysAway(dateStr) {
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  d.setHours(0, 0, 0, 0)
  return Math.round((d - today) / 86400000)
}

function weekdayOf(dateStr) {
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-IN', { weekday: 'short' })
}

function HolidayList({ holidays }) {
  return (
    <div className="glass-panel panel panel--compact">
      <div style={labelStyle}>NSE Holidays</div>
      {holidays && holidays.length > 0 ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '0.4rem' }}>
          {holidays.map(h => {
            const away = daysAway(h.date)
            const weekday = weekdayOf(h.date)
            return (
              <div
                key={h.date}
                style={{
                  fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0',
                  background: away != null && away >= 0 && away <= 14 ? 'rgba(201,180,115,0.08)' : 'rgba(255,255,255,0.02)',
                  border: away != null && away >= 0 && away <= 14 ? '1px solid rgba(201,180,115,0.25)' : '1px solid transparent',
                  borderRadius: '6px', padding: '0.35rem 0.5rem',
                  display: 'flex', flexDirection: 'column', gap: '2px',
                }}
              >
                <span>{h.date}{weekday ? ` (${weekday})` : ''}</span>
                {away != null && (
                  <span style={{ fontSize: 'var(--type-micro)', color: away < 0 ? 'var(--text-muted)' : away === 0 ? 'var(--color-accent-blue)' : '#94A3B8' }}>
                    {away < 0 ? 'past' : away === 0 ? 'today' : `in ${away}d`}
                  </span>
                )}
                {h.name && <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>{h.name}</span>}
              </div>
            )
          })}
        </div>
      ) : (
        <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1rem' }}>
          No holiday data available.
        </div>
      )}
    </div>
  )
}

export default function ExpiryCalendarSection() {
  const [data, setData] = useState(null)
  const setError = useAnalyticsStore(s => s.setError)

  useEffect(() => {
    fetchExpiryCalendar()
      .then(res => {
        setData(res)
        setError(null)
      })
      .catch(e => setError(e.message))
  }, [setError])

  if (!data) return <LoadingSkeleton label="F&O Expiry Calendar" />

  const expiries = data.expiries || {}
  const holidays = data.holidays || []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
        {INDICES.map(symbol => (
          <IndexExpiryCard key={symbol} symbol={symbol} expiries={expiries[symbol]} />
        ))}
      </div>
      <HolidayList holidays={holidays} />
    </div>
  )
}
