import { describe, it, expect } from 'vitest'
import { riskFacts } from './riskFacts'

/**
 * UX-043 — the fund-specific risk statement. Every sentence must restate something the fund has
 * already done and must never predict. These tests pin both the derivation and the no-forecast rule.
 */

describe('riskFacts', () => {
  it('names concentration when it is high', () => {
    const facts = riskFacts({ metrics: { top10_concentration: 62 } })
    expect(facts.some((f) => /62\.0%/.test(f.text) && /largest holdings/.test(f.text))).toBe(true)
  })

  it('names the worst fall and explains recovery asymmetry', () => {
    const facts = riskFacts({ metrics: { max_drawdown: -34.5 } })
    expect(facts.some((f) => /34\.5%/.test(f.text) && /larger gain/.test(f.text))).toBe(true)
  })

  it('frames volatility as normal behaviour, not an error', () => {
    const facts = riskFacts({ metrics: { volatility_3y: 0.22 } })
    expect(facts.some((f) => /annualised volatility is 22\.0%/.test(f.text))).toBe(true)
  })

  it('says so honestly when nothing stands out', () => {
    const facts = riskFacts({ metrics: { top10_concentration: 20, max_drawdown: -4, volatility_3y: 0.05 } })
    expect(facts).toHaveLength(1)
    expect(facts[0].text).toMatch(/not the same as low risk/i)
  })

  it('never predicts and never invents a number it was not given', () => {
    const facts = riskFacts({ metrics: { top10_concentration: 62, max_drawdown: -34.5, volatility_3y: 0.22 } })
    const joined = facts.map((f) => f.text).join(' ')
    expect(joined).not.toMatch(/will |expect|forecast|predict|project/i)
    // Every percentage in the output traces to an input.
    const numbers = joined.match(/\d+\.\d+%/g) || []
    expect(numbers.every((n) => ['62.0%', '34.5%', '22.0%'].includes(n))).toBe(true)
  })

  it('is total — a missing or empty fund does not throw', () => {
    expect(riskFacts(null)).toHaveLength(1)
    expect(riskFacts({})).toHaveLength(1)
    expect(riskFacts({ metrics: { top10_concentration: null, max_drawdown: NaN } })).toHaveLength(1)
  })

  it('every fact points at a methodology anchor', () => {
    const facts = riskFacts({ metrics: { top10_concentration: 62, max_drawdown: -34.5, volatility_3y: 0.22 } })
    for (const f of facts) expect(f.anchor).toMatch(/^[a-z0-9-]+$/)
  })
})
