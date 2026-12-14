import { describe, it, expect } from 'vitest'
import { formatPct, formatSigned, formatCompact, toNum, formatINR, groupIndian } from './format'

describe('formatPct', () => {
  it('prefixes positive values with a plus sign', () => {
    expect(formatPct(5)).toBe('+5.00%')
    expect(formatPct(1.234)).toBe('+1.23%')
  })

  it('keeps the minus sign for negative values', () => {
    expect(formatPct(-3.5)).toBe('-3.50%')
  })

  it('renders an em dash for null / non-finite values', () => {
    expect(formatPct(null)).toBe('—')
    expect(formatPct(undefined)).toBe('—')
    expect(formatPct(NaN)).toBe('—')
    expect(formatPct(Infinity)).toBe('—')
  })
})

describe('formatSigned', () => {
  it('prefixes positive values and appends the suffix', () => {
    expect(formatSigned(2, 2, 'x')).toBe('+2.00x')
    expect(formatSigned(2)).toBe('+2.00')
  })

  it('keeps the minus sign', () => {
    expect(formatSigned(-4.5)).toBe('-4.50')
  })

  it('renders an em dash for null', () => {
    expect(formatSigned(null)).toBe('—')
  })
})

describe('formatCompact', () => {
  it('formats crore values', () => {
    expect(formatCompact(15000000)).toBe('1.50 Cr')
  })

  it('formats lakh values', () => {
    expect(formatCompact(150000)).toBe('1.50 L')
  })

  it('formats thousand values', () => {
    expect(formatCompact(1500)).toBe('1.5K')
  })

  it('formats small values without a suffix', () => {
    expect(formatCompact(250)).toBe('250')
  })

  it('renders an em dash for null', () => {
    expect(formatCompact(null)).toBe('—')
  })
})

describe('toNum', () => {
  it('returns null for null, undefined and empty string', () => {
    expect(toNum(null)).toBeNull()
    expect(toNum(undefined)).toBeNull()
    expect(toNum('')).toBeNull()
  })

  it('parses numeric strings', () => {
    expect(toNum('3.14')).toBe(3.14)
    expect(toNum('-2')).toBe(-2)
  })

  it('passes numbers through', () => {
    expect(toNum(42)).toBe(42)
  })

  it('returns null for non-numeric strings', () => {
    expect(toNum('abc')).toBeNull()
  })
})

describe('formatINR', () => {
  it('prefixes with the rupee symbol and uses Indian grouping', () => {
    expect(formatINR(1234.5)).toBe('₹1,234.50')
    expect(formatINR(100000)).toBe('₹1,00,000.00')
  })

  it('renders an em dash for null', () => {
    expect(formatINR(null)).toBe('—')
  })
})

describe('groupIndian - Indian comma placement while typing', () => {
  it('groups in the lakh/crore pattern, not thousands', () => {
    // The whole point: 25,00,000 - NOT 2,500,000.
    expect(groupIndian('2500000')).toBe('25,00,000')
    expect(groupIndian('250000')).toBe('2,50,000')
    expect(groupIndian('25000')).toBe('25,000')
    expect(groupIndian('1000')).toBe('1,000')
    expect(groupIndian('100')).toBe('100')
  })

  it('handles the crore boundary', () => {
    expect(groupIndian('10000000')).toBe('1,00,00,000')
    expect(groupIndian('123456789')).toBe('12,34,56,789')
  })

  it('keeps decimals and a trailing dot', () => {
    expect(groupIndian('2500000.5')).toBe('25,00,000.5')
    expect(groupIndian('42.')).toBe('42.')
    expect(groupIndian('42.1850')).toBe('42.1850')
  })

  it('strips commas the user pasted back in', () => {
    expect(groupIndian('25,00,000')).toBe('25,00,000')
    expect(groupIndian('1,2,3,4,5')).toBe('12,345')
  })

  it('ignores non-numeric characters', () => {
    expect(groupIndian('abc')).toBe('')
    expect(groupIndian('-500')).toBe('500')
    expect(groupIndian('')).toBe('')
    expect(groupIndian(null)).toBe('')
  })

  it('caps decimals at four places', () => {
    expect(groupIndian('42.123456789')).toBe('42.1234')
  })
})
