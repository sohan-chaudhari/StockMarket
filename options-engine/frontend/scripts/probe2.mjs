/**
 * Probe 2 — follows up three findings from the full sweep:
 *   1. every mobile route overflows by exactly 189px (shared cause?)
 *   2. a live 500 on /api/paper/signal-diagnostic
 *   3. provenance rendering as "unknown time" everywhere
 * plus runtime verification of the two header fixes.
 */
import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'

const BASE = process.env.AUDIT_BASE || 'https://leveragequant.tech'
const EMAIL = process.env.AUDIT_EMAIL
const PASSWORD = process.env.AUDIT_PASSWORD
const OUT = process.env.AUDIT_OUT || path.join(process.env.TEMP || '/tmp', 'opencode', 'audit-live')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const WIDEST = () => {
  const vw = document.documentElement.clientWidth
  const rows = []
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden') continue
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) continue
    if (r.right > vw + 1) {
      rows.push({
        tag: el.tagName.toLowerCase(),
        cls: (typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean).slice(0, 2).join('.'),
        right: Math.round(r.right), width: Math.round(r.width),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
      })
    }
  }
  rows.sort((a, b) => b.right - a.right)
  // dedupe by class so one repeated cell doesn't fill the list
  const seen = new Set(), out = []
  for (const r of rows) { const k = r.tag + r.cls; if (seen.has(k)) continue; seen.add(k); out.push(r) }
  return { vw, scrollW: document.documentElement.scrollWidth, top: out.slice(0, 10) }
}

async function main() {
  const runDir = path.join(OUT, 'probe2-' + new Date().toISOString().slice(0, 19).replace(/[:]/g, ''))
  await fs.mkdir(runDir, { recursive: true })
  const browser = await chromium.launch()
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata', locale: 'en-IN' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(25000)

  // capture bodies of interest
  const bodies = {}
  page.on('response', async (res) => {
    const u = res.url()
    if (/signal-diagnostic/.test(u)) {
      bodies.signalDiagnostic = { status: res.status(), body: (await res.text().catch(() => '')).slice(0, 700) }
    }
    if (/chain-analytics|dealer-positioning|eife/.test(u) && !bodies.analytics) {
      const t = await res.text().catch(() => '')
      try {
        const j = JSON.parse(t)
        bodies.analytics = { url: u.replace(BASE, ''), status: res.status(), provenance: j.provenance, topKeys: Object.keys(j).slice(0, 18), served_at: j.served_at, as_of: j.as_of, live: j.live }
      } catch { bodies.analytics = { url: u.replace(BASE, ''), status: res.status(), raw: t.slice(0, 300) } }
    }
  })

  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
  await sleep(700)
  await page.fill('input[type="email"]', EMAIL)
  await page.fill('input[type="password"]', PASSWORD)
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}), page.click('button[type="submit"]')])
  await sleep(3000)

  const result = {}

  // ── A. the SECTIONS-trigger fix, proven on the live page ──
  result.sectionsTrigger = await page.evaluate(() => {
    const el = document.querySelector('.nav-mobile-trigger')
    if (!el) return 'not found'
    const before = getComputedStyle(el).display
    el.style.removeProperty('display')          // what the code fix does
    const after = getComputedStyle(el).display
    return { inlineDisplayBefore: el.style.display || '(none)', computedBefore: before, computedAfter: after, hiddenByFix: after === 'none' }
  })

  // ── B. the divider separator fix, proven on the live page ──
  result.divider = await page.evaluate(() => {
    const el = document.querySelector('.divider-v')
    if (!el) return 'not found'
    const before = { w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, margin: getComputedStyle(el).margin }
    const parent = el.parentElement
    const textBefore = parent.textContent.replace(/\s+/g, ' ').trim()
    el.style.margin = '0 0.4rem'
    const after = { w: el.getBoundingClientRect().width, gapAdded: 0.4 * parseFloat(getComputedStyle(document.documentElement).fontSize) * 2 }
    return { before, after, parentText: textBefore, parentTextWidth: Math.round(parent.getBoundingClientRect().width) }
  })
  await page.screenshot({ path: path.join(runDir, 'A-header-divider-after-fix.png'), clip: { x: 0, y: 0, width: 900, height: 80 } })

  // ── C. the live 500 ──
  await sleep(1200)
  result.signalDiagnosticHttp = bodies.signalDiagnostic || 'not observed'

  // ── D. provenance payload ──
  result.analyticsPayload = bodies.analytics || 'not observed'
  result.provenanceTextOnPage = await page.evaluate(() => {
    const m = (document.body.innerText.match(/[^\n]*unknown time[^\n]*/g) || [])
    return { occurrences: m.length, samples: m.slice(0, 4) }
  })

  // ── E. mobile overflow root cause at 390px ──
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(900)
  result.mobileWidest = await page.evaluate(WIDEST)
  await page.screenshot({ path: path.join(runDir, 'B-mobile-390-header.png'), clip: { x: 0, y: 0, width: 579, height: 200 } }).catch(() => {})
  // hide the global header and re-measure: does the 579 collapse to 390?
  result.mobileWithoutHeader = await page.evaluate(() => {
    const h = document.querySelector('header') || document.querySelector('.global-header')
    if (!h) return 'header not found'
    h.style.display = 'none'
    return { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })
  await page.evaluate(() => { const h = document.querySelector('header') || document.querySelector('.global-header'); if (h) h.style.display = '' })

  // ── F. chain table: what fails contrast, and is it contained? ──
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => { history.pushState({}, '', '/analytics/chain'); dispatchEvent(new PopStateEvent('popstate', { state: null })) })
  await sleep(2200)
  result.chainContrast = await page.evaluate(() => {
    const parse = (s) => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 } }
    const lum = ({ r, g, b }) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
    const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b), hi = Math.max(L1, L2), lo = Math.min(L1, L2); return (hi + 0.05) / (lo + 0.05) }
    const bgOf = (el) => { let n = el, stack = []; while (n && n !== document.documentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 0.999) break } n = n.parentElement } let base = { r: 10, g: 10, b: 10 }; for (let i = stack.length - 1; i >= 0; i--) { const c = stack[i]; base = { r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a) } } return base }
    const out = []
    for (const el of document.querySelectorAll('body *')) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue
      if (!Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim())) continue
      const cs = getComputedStyle(el)
      const fg = parse(cs.color); if (!fg) continue
      const r = ratio(fg, bgOf(el))
      if (r < 4.5) out.push({ text: el.textContent.trim().slice(0, 24), ratio: Math.round(r * 100) / 100, size: cs.fontSize, cls: (typeof el.className === 'string' ? el.className : '').slice(0, 30) })
    }
    return { count: out.length, unique: out.slice(0, 8) }
  })

  // is the chain table horizontally contained (own scroller) or bleeding the page?
  result.chainTableContainment = await page.evaluate(() => {
    const t = document.querySelector('table')
    if (!t) return 'no table'
    const scrollers = []
    let n = t.parentElement
    while (n && n !== document.body) {
      const cs = getComputedStyle(n)
      if (/auto|scroll/.test(cs.overflowX)) scrollers.push({ cls: (typeof n.className === 'string' ? n.className : '').slice(0, 40), overflowX: cs.overflowX, scrollW: n.scrollWidth, clientW: n.clientWidth })
      n = n.parentElement
    }
    return { tableW: Math.round(t.getBoundingClientRect().width), scrollers, pageScrollW: document.documentElement.scrollWidth, pageClientW: document.documentElement.clientWidth }
  })

  await page.screenshot({ path: path.join(runDir, 'C-chain-header.png'), clip: { x: 0, y: 0, width: 1440, height: 200 } })

  await browser.close()
  await fs.writeFile(path.join(runDir, 'probe2.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  console.log('\nshots:', runDir)
}
main().catch(e => { console.error('FATAL', e); process.exit(1) })
