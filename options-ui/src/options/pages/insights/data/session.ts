/** Synthetic 5-minute history of today's session, ending exactly on the chain's current numbers. */
import { blackScholes, intradaySeries, type ChainRow, type Expiry, type Leg, type OptType, type Underlying } from "@/data/mock"

/** Deterministic generator: same seed, same numbers on every load. */
export function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

export interface Path {
  oi: number[]
  ltp: number[]
  volume: number[] // cumulative
}

export interface StrikePath {
  strike: number
  ce: Path
  pe: Path
}

export interface Session {
  times: number[]
  spot: number[]
  strikes: StrikePath[]
  callOi: number[]
  putOi: number[]
  pcrOi: number[]
  pcrVol: number[]
}

export function buildSession(u: Underlying, exp: Expiry, chain: ChainRow[]): Session {
  const bars = intradaySeries(u)
  const n = bars.length
  const times = bars.map((b) => b.time)
  const spot = bars.map((b) => b.value)
  const rand = seeded(Math.round(u.spot * 3) + exp.days * 31)

  const path = (type: OptType, strike: number, leg: Leg): Path => {
    const open = leg.oi - leg.oiChg
    const shape = 0.6 + rand() * 1.2
    let drift = 0
    const oi: number[] = []
    const ltp: number[] = []
    const volume: number[] = []
    for (let i = 0; i < n; i++) {
      const p = i / (n - 1)
      drift += (rand() - 0.5) * leg.oi * 0.012
      const noise = drift * Math.sin(Math.PI * p)
      oi.push(i === n - 1 ? leg.oi : Math.max(0, Math.round(open + leg.oiChg * p ** shape + noise)))
      const T = (exp.days + (n - 1 - i) / n) / 365
      ltp.push(i === n - 1 ? leg.ltp : Math.max(0.05, blackScholes(type, spot[i], strike, T, leg.iv / 100).price))
      // busier at the open and the close
      // never 0, so the first reading already has a call/put volume ratio
      const done = Math.min(1, Math.max(1 / n, p + 0.12 * Math.sin(2 * Math.PI * p) * (0.8 + rand() * 0.4)))
      volume.push(i === n - 1 ? leg.volume : Math.round(leg.volume * done))
    }
    return { oi, ltp, volume }
  }

  const strikes = chain.map((r) => ({ strike: r.strike, ce: path("CE", r.strike, r.ce), pe: path("PE", r.strike, r.pe) }))
  const total = (side: "ce" | "pe", key: "oi" | "volume") => times.map((_, i) => strikes.reduce((s, k) => s + k[side][key][i], 0))
  const callOi = total("ce", "oi")
  const putOi = total("pe", "oi")
  const callVol = total("ce", "volume")
  const putVol = total("pe", "volume")
  return {
    times,
    spot,
    strikes,
    callOi,
    putOi,
    pcrOi: callOi.map((c, i) => putOi[i] / Math.max(c, 1)),
    pcrVol: callVol.map((c, i) => putVol[i] / Math.max(c, 1)),
  }
}
