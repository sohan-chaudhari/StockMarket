import { describe, it, expect } from 'vitest'
import {
  planOf, capOf, sipOf, normalizeFundName, isGrowthVariant, variantRank,
  enrichFund, collapseVariants,
} from './screenerVariants'

describe('planOf', () => {
  it('reads plan_type, then is_direct, then the name', () => {
    expect(planOf({ plan_type: 'Direct' })).toBe('Direct')
    expect(planOf({ plan_type: 'Regular Plan' })).toBe('Regular')
    expect(planOf({ is_direct: true })).toBe('Direct')
    expect(planOf({ is_direct: false })).toBe('Regular')
    expect(planOf({ scheme_name: 'X Fund - Direct Plan - Growth' })).toBe('Direct')
    expect(planOf({ scheme_name: 'X Fund - Regular Plan - IDCW' })).toBe('Regular')
    expect(planOf({ scheme_name: 'X Fund' })).toBe(null)
  })
})

describe('capOf / sipOf', () => {
  it('returns the first present cap field', () => {
    expect(capOf({ market_cap_category: 'Large Cap' })).toBe('Large Cap')
    expect(capOf({})).toBe(null)
  })
  it('returns the first present sip field', () => {
    expect(sipOf({ min_sip: 500 })).toBe(500)
    expect(sipOf({})).toBe(null)
  })
})

describe('normalizeFundName', () => {
  it('strips plan and option suffixes to one key', () => {
    const variants = [
      'Nippon India Small Cap Fund - Direct Plan - Growth',
      'Nippon India Small Cap Fund - Direct Plan - IDCW',
      'Nippon India Small Cap Fund - Regular Plan - Growth',
      'Nippon India Small Cap Fund - Regular Plan - IDCW Payout',
    ]
    const keys = new Set(variants.map(normalizeFundName))
    expect(keys.size).toBe(1)
    expect([...keys][0]).toBe('nippon india small cap fund')
  })
  it('is case/space insensitive', () => {
    expect(normalizeFundName('  HDFC   Flexi  Cap Fund ')).toBe('hdfc flexi cap fund')
  })
})

describe('isGrowthVariant', () => {
  it('prefers growth over idcw', () => {
    expect(isGrowthVariant({ scheme_name: 'X - Growth' })).toBe(1)
    expect(isGrowthVariant({ scheme_name: 'X - IDCW' })).toBe(0)
    expect(isGrowthVariant({ scheme_name: 'X - Dividend Payout' })).toBe(0)
  })
})

describe('collapseVariants', () => {
  const mk = (name, plan, score, isDirect) => enrichFund({
    scheme_code: name, scheme_name: name, composite_score: score, is_direct: isDirect, plan_type: plan,
  })

  it('keeps exactly one row per fund, preferring Direct/Growth', () => {
    const rows = [
      mk('Fund A - Regular Plan - Growth', 'Regular', 80, false),
      mk('Fund A - Direct Plan - IDCW', 'Direct', 70, true),
      mk('Fund A - Direct Plan - Growth', 'Direct', 65, true),
      mk('Fund A - Regular Plan - IDCW', 'Regular', 90, false),
    ]
    const out = collapseVariants(rows)
    expect(out).toHaveLength(1)
    expect(out[0].scheme_name).toBe('Fund A - Direct Plan - Growth')
  })

  it('breaks ties within the same plan/option by higher score', () => {
    const rows = [
      mk('Fund B - Direct Plan - Growth', 'Direct', 50, true),
      mk('Fund B - Direct Plan - Growth', 'Direct', 90, true),
    ]
    // Two distinct scheme_codes but identical name key → keep the higher score.
    rows[1].scheme_code = 'B2'
    expect(collapseVariants(rows)[0].composite_score).toBe(90)
  })

  it('returns one row each for distinct funds', () => {
    const rows = [
      mk('Fund C - Direct Plan - Growth', 'Direct', 50, true),
      mk('Fund D - Direct Plan - Growth', 'Direct', 40, true),
    ]
    expect(collapseVariants(rows)).toHaveLength(2)
  })
})

describe('variantRank', () => {
  it('orders Direct-Growth above Regular-Growth', () => {
    const d = enrichFund({ scheme_name: 'X - Direct Plan - Growth', composite_score: 10 })
    const r = enrichFund({ scheme_name: 'X - Regular Plan - Growth', composite_score: 10 })
    expect(variantRank(d)).toBeGreaterThan(variantRank(r))
  })
})
