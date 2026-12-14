import { describe, it, expect } from 'vitest'
import {
  fmtNum, fmtInr, fmtPct, fmtSigned, fmtCr, fmtCompact, fmtGreek, fmtPrice, fmtPop, EM_DASH,
} from '../utils/format'

/**
 * TB-04 acceptance: the shared formatter reproduces the conventions that already
 * shipped, exactly. These are **value snapshot** assertions — the point of
 * consolidating 215 `toFixed`/49 `toLocaleString` sites is that migrating a call
 * site changes nothing on screen, so the strings are pinned literally.
 */
describe('shared formatter matches the existing conventions', () => {
  it('renders missing values as an em dash, never zero', () => {
    for (const v of [null, undefined, NaN]) {
      expect(fmtNum(v)).toBe(EM_DASH)
      expect(fmtInr(v)).toBe(EM_DASH)
      expect(fmtPct(v)).toBe(EM_DASH)
      expect(fmtCr(v)).toBe(EM_DASH)
      expect(fmtCompact(v)).toBe(EM_DASH)
      expect(fmtGreek(v)).toBe(EM_DASH)
      expect(fmtSigned(v)).toBe(EM_DASH)
    }
  })

  it('groups digits the Indian way', () => {
    expect(fmtNum(123456)).toBe('1,23,456')
    expect(fmtNum(1234567.891, 2)).toBe('12,34,567.89')
    expect(fmtInr(123456.78)).toBe('₹1,23,456.78')
  })

  it('percentages keep their fixed decimals and only sign when asked', () => {
    expect(fmtPct(12.345, { decimals: 2 })).toBe('12.35%')
    expect(fmtPct(12.345, { decimals: 2, signed: true })).toBe('+12.35%')
    expect(fmtPct(-4.5, { decimals: 1, signed: true })).toBe('-4.5%')
    expect(fmtPct(0, { decimals: 0, signed: true })).toBe('0%')
    expect(fmtPop(54.24)).toBe('54.2%')
  })

  it('signed numbers always carry an explicit sign', () => {
    expect(fmtSigned(123456)).toBe('+1,23,456')
    expect(fmtSigned(-123456)).toBe('-1,23,456')
    expect(fmtSigned(0)).toBe('+0')
  })

  it('crore figures match the Greek-page convention byte for byte', () => {
    // This is the exact function that was duplicated across four sections.
    expect(fmtCr(-12345678)).toBe('-1.23 Cr')
    expect(fmtCr(12345678)).toBe('1.23 Cr')
    expect(fmtCr(0)).toBe('0.00 Cr')
  })

  it('compact units use L / Cr, not K / M', () => {
    expect(fmtCompact(1250000)).toBe('12.50L')
    expect(fmtCompact(12500000)).toBe('1.25Cr')
    expect(fmtCompact(1500)).toBe('1.5K')
    expect(fmtCompact(999)).toBe('999')
    expect(fmtCompact(-1250000)).toBe('-12.50L')
  })

  it('greeks respect their own precision (gamma needs 4dp)', () => {
    expect(fmtGreek(0.0028, 4)).toBe('0.0028')
    expect(fmtGreek(-13.09)).toBe('-13.09')
    expect(fmtPrice(120.5)).toBe('120.50')
  })
})
