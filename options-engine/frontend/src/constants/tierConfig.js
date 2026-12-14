export const TIERS = {
  SNIPER: { label: 'SNIPER', color: 'var(--color-accent-blue)', priority: 1 },
  STANDARD: { label: 'STANDARD', color: '#E2E8F0', priority: 2 },
  THETA: { label: 'THETA', color: 'var(--color-warning)', priority: 3 },
  'NO-TRADE': { label: 'NO-TRADE', color: 'var(--signal-bearish)', priority: 4 },
  NONE: { label: 'NONE', color: '#64748B', priority: 5 },
}

export const REGIMES = {
  STRONG_TREND: 'STRONG_TREND',
  WEAK_TREND: 'WEAK_TREND',
  CHOPPY: 'CHOPPY',
  RANGING: 'RANGING',
  LOADING: 'LOADING',
}

export const TRADE_TYPES = {
  BUY: 'BUY',
  SELL: 'SELL',
  HOLD: 'HOLD',
}
