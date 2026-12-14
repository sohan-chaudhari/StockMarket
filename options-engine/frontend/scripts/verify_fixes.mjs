/**
 * Verifies the S1–S11 / P1–P10 fixes against the REAL components, locally.
 *
 * The UI is served by the Vite dev server and every `/api/**` call is answered
 * with either the synthetic fixtures in docs/Fronted/fixtures/payloads.mjs or a
 * purpose-built status stub. That is enough to assert structure, colour and
 * layout — which is what these fixes are — without a backend or a login.
 *
 * Every assertion states what it measured, so a failure is diagnosable rather
 * than a bare boolean.
 *
 * Usage:
 *   cd frontend && npm run dev -- --port 5180      (in another terminal)
 *   node scripts/verify_fixes.mjs
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { FIXTURES, FIXTURE_NOTE } from '../../docs/Fronted/fixtures/payloads.mjs'

const require = createRequire(path.resolve(process.cwd(), 'package.json'))
const { chromium } = require('playwright')

const BASE = process.env.BASE_URL || 'http://localhost:5180'
const OUT = process.env.OUT_DIR || path.join(process.env.TEMP || '/tmp', 'opencode', 'verify-fixes')
fs.mkdirSync(OUT, { recursive: true })

const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

const STATUS_BODY = {
  nifty: 22936.75, change: 51.6, change_pct: 0.22, vix: 15.1,
  market_status: 'CLOSED', active_expiry: '03NOV2026', regime: 'TRENDING_BULLISH',
}
const INSTRUMENTS_BODY = { symbol: 'NIFTY', supported: ['NIFTY'], expiries: ['03NOV2026', '10NOV2026'] }

const results = []
function check(id, title, pass, detail) {
  results.push({ id, title, pass, detail })
  const mark = pass ? 'PASS' : 'FAIL'
  console.log(`${mark}  ${id.padEnd(5)} ${title}${detail ? `\n        ${detail}` : ''}`)
}

async function newPage(browser, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, timezoneId: 'Asia/Kolkata', locale: 'en-IN' })
  const page = await ctx.newPage()
  await page.route('**/api/**', async (route) => {
    const url = route.request().url()
    if (url.includes('/api/auth/refresh')) {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ access_token: 'fixture-session', user: { email: 'fixture@local', user_id: 'fixture', role: 'viewer' } }),
      })
    }
    if (/\/api\/status$/.test(url)) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-ui-fixture': 'synthetic' }, body: JSON.stringify(STATUS_BODY) })
    }
    if (/\/api\/instruments/.test(url)) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-ui-fixture': 'synthetic' }, body: JSON.stringify(INSTRUMENTS_BODY) })
    }
    const hit = FIXTURES.find((f) => f.match.test(url))
    if (hit) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-ui-fixture': 'synthetic' }, body: JSON.stringify(hit.body) })
    }
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: `${FIXTURE_NOTE} (unmapped)` }) })
  })
  page.setDefaultTimeout(30000)
  return { ctx, page }
}

async function visit(page, route, wait = 2600) {
  await page.goto(BASE + route, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(wait)
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none !important;transition:none !important}' }).catch(() => {})
  await page.waitForTimeout(200)
}

async function shot(page, name, fullPage = false) {
  await page.screenshot({ path: path.join(OUT, name + '.png'), fullPage }).catch(() => {})
}

const CONTRAST_FN = `(() => {
  const parse = (s) => { const m = String(s).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 } };
  const lum = ({ r, g, b }) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) };
  const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b), hi = Math.max(L1, L2), lo = Math.min(L1, L2); return (hi + 0.05) / (lo + 0.05) };
  const bgOf = (el) => { let n = el, stack = []; while (n && n !== document.documentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 0.999) break } n = n.parentElement } let base = { r: 10, g: 10, b: 10 }; for (let i = stack.length - 1; i >= 0; i--) { const c = stack[i]; base = { r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a) } } return base };
  const out = [];
  for (const el of document.querySelectorAll('td')) {
    const t = (el.textContent || '').trim();
    if (!/^[▲▼]\\s*-?\\d+%$/.test(t)) continue;
    const cs = getComputedStyle(el);
    out.push({ text: t, ratio: Math.round(ratio(parse(cs.color), bgOf(el)) * 100) / 100 });
  }
  return out;
})()`

async function main() {
  const browser = await chromium.launch()

  // ── S5: auth shell ───────────────────────────────────────────────────────
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/login')
    await shot(page, 'S5-login-1440')
    const info = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img')).map(i => ({ src: i.getAttribute('src') || '', alt: i.alt, visible: i.getBoundingClientRect().width > 0 }))
      const teal = []
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el)
        if (/79,\s*209,\s*197/.test(cs.backgroundColor) || /79,\s*209,\s*197/.test(cs.color)) {
          teal.push(el.tagName + ':' + (el.textContent || '').trim().slice(0, 24))
        }
      }
      // whole page, not a prefix — the footer sits at the bottom of the card
      return { imgs, teal, text: document.body.innerText }
    })
    check('S5a', 'auth login page shows the brand lockup', info.imgs.some(i => i.visible && /Leverage/i.test(i.src)), `imgs=${JSON.stringify(info.imgs)}`)
    check('S5b', 'no auth element uses the call-teal as an accent tint', info.teal.length === 0, info.teal.length ? `offenders: ${JSON.stringify(info.teal.slice(0, 5))}` : 'zero occurrences of 79,209,197')
    check('S5c', 'auth card carries the legal/product footer', /Not investment advice/i.test(info.text), '')

    await visit(page, '/signup')
    await shot(page, 'S5-signup-1440')
    const cta = await page.evaluate(() => {
      const b = document.querySelector('button[type="submit"]')
      return b ? { bg: getComputedStyle(b).backgroundColor, disabled: b.disabled } : null
    })
    const isBlueFamily = cta && (() => {
      const m = String(cta.bg).match(/rgba?\(([^)]+)\)/)
      if (!m) return false
      const [r, g, b] = m[1].split(',').map(Number)
      return b > r && b > g   // accent #4A7FB3 is blue-dominant; call teal is green/blue but g>r and b~g
    })()
    check('S5d', 'signup primary CTA is the accent hue, not teal', !!isBlueFamily, `bg=${cta && cta.bg}, disabled=${cta && cta.disabled}`)

    // where the logo sits relative to the headline (informational: the SVG may
    // carry its own internal padding, which is an asset property, not layout)
    const align = await page.evaluate(() => {
      const img = document.querySelector('.auth-brand img')
      const head = document.querySelector('.auth-brand p')
      return { imgLeft: img ? Math.round(img.getBoundingClientRect().left) : null, headLeft: head ? Math.round(head.getBoundingClientRect().left) : null }
    })
    console.log(`        info: brand logo left=${align.imgLeft}px, headline left=${align.headLeft}px`)
    await ctx.close()
  }
  {
    const { ctx, page } = await newPage(browser, PHONE)
    await visit(page, '/login')
    await shot(page, 'S5-login-390')
    const m = await page.evaluate(() => {
      const aside = document.querySelector('.auth-brand')
      const inline = document.querySelector('.auth-lockup-inline')
      return {
        asideHidden: !aside || getComputedStyle(aside).display === 'none' || aside.getBoundingClientRect().width === 0,
        inlineVisible: !!inline && inline.getBoundingClientRect().width > 0,
        overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
    check('S5e', 'phone auth drops the brand panel and shows the inline lockup instead', m.asideHidden && m.inlineVisible, JSON.stringify(m))
    check('S5f', 'phone auth page does not scroll sideways', m.overflowPx === 0, `overflowPx=${m.overflowPx}`)
    await ctx.close()
  }

  // ── S1 + S4 + P1 + P2: chain on a phone and on desktop ───────────────────
  {
    const { ctx, page } = await newPage(browser, PHONE)
    await visit(page, '/analytics/chain', 3400)
    await shot(page, 'S4-chain-390', true)
    const phone = await page.evaluate(() => {
      const rows = document.querySelectorAll('tbody tr')
      const first = rows[0]
      // Column headers only: the CALLS / PUTS bands are <th colSpan>, not columns.
      const headers = Array.from(document.querySelectorAll('thead th'))
        .filter(th => !th.hasAttribute('colspan'))
        .map(th => th.innerText.trim())
        .filter(Boolean)
      return {
        overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cellsPerRow: first ? first.querySelectorAll('td').length : 0,
        headers,
        bodyText: document.body.innerText,
        // the panel is the scroll container around the table
        panelOverflow: (() => {
          const t = document.querySelector('table')
          if (!t) return null
          const panel = t.closest('.panel') || t.parentElement
          return panel ? Math.max(0, panel.scrollWidth - panel.clientWidth) : null
        })(),
      }
    })
    check('S1', 'no horizontal page scroll at 390px on the chain', phone.overflowPx === 0, `overflowPx=${phone.overflowPx}`)
    check('S4a', 'phone chain keeps 5 columns (OI · LTP · Strike · LTP · OI)', phone.cellsPerRow === 5, `cellsPerRow=${phone.cellsPerRow}`)
    check('S4b', 'phone chain headers are the reduced set', JSON.stringify(phone.headers) === JSON.stringify(['OI', 'LTP', 'Strike', 'LTP', 'OI']), `headers=${JSON.stringify(phone.headers)}`)
    check('S4c', 'phone chain fits without an internal sideways scroll', phone.panelOverflow === 0, `panel scrollWidth-clientWidth = ${phone.panelOverflow}`)
    check('P1', 'no negative-zero percentages in the chain', !/-0%/.test(phone.bodyText), (phone.bodyText.match(/-0%/g) || []).length + ' occurrences')
    check('S7', 'no "unknown time" provenance text', !/unknown time/i.test(phone.bodyText), '')
    await ctx.close()
  }
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/analytics/chain', 3400)
    await shot(page, 'P2-chain-1440')
    const pct = await page.evaluate(CONTRAST_FN)
    const worst = pct.length ? Math.min(...pct.map(p => p.ratio)) : null
    check('P2', 'chain change-cell text meets 4.5:1', worst == null ? false : worst >= 4.5, worst == null ? 'no change cells found' : `${pct.length} cells, worst ratio ${worst}`)
    const asOf = await page.evaluate(() => (document.body.innerText.match(/as of/gi) || []).length)
    check('S7b', 'data age stated once, not twice', asOf <= 1, `${asOf} "as of" occurrences`)
    await ctx.close()
  }

  // ── S8: legacy deep link title ───────────────────────────────────────────
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/analytics/gex', 2600)
    await shot(page, 'S8-gex-1440')
    const h = await page.evaluate(() => {
      const h1 = document.querySelector('h1')
      return { h1: h1 ? h1.innerText.trim() : null }
    })
    check('S8', 'legacy deep link /analytics/gex is titled "Gamma Exposure"', h.h1 === 'Gamma Exposure', `h1=${JSON.stringify(h.h1)}`)
    await ctx.close()
  }

  // ── S10 + P6 + S9: screener ──────────────────────────────────────────────
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/analytics/screener', 3200)
    await shot(page, 'S10-screener-1440')
    const s = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('label > span')).map(x => x.innerText.trim())
      const cells = Array.from(document.querySelectorAll('tbody tr:first-child td')).map(td => ({
        text: td.innerText.trim(), align: getComputedStyle(td).textAlign,
      }))
      return { labels, cells, bodyText: document.body.innerText,
        filter: !!document.querySelector('input[aria-label="Filter strategy templates"]') }
    })
    check('S10', 'buildup badges show words, not enum identifiers', /Long buildup|Short buildup/i.test(s.bodyText) && !/LONG_BUILDUP|SHORT_BUILDUP/.test(s.bodyText), '')
    check('P6', 'every advanced filter has a visible label', s.labels.filter(l => /IV|OI|pain|vol/i.test(l)).length >= 6, `labels=${JSON.stringify(s.labels.slice(0, 8))}`)
    const rightAligned = s.cells.filter(c => c.align === 'right').length
    check('S9', 'numeric screener cells are right-aligned', rightAligned >= 6, `${rightAligned}/${s.cells.length} right-aligned: ${JSON.stringify(s.cells.slice(0, 4))}`)
    await ctx.close()
  }

  // ── P7 + P8: strategy builder ────────────────────────────────────────────
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/analytics/strategy-builder', 3200)
    await shot(page, 'P7-builder-1440')
    const b = await page.evaluate(() => {
      const filter = document.querySelector('input[aria-label="Filter strategy templates"]')
      const grids = Array.from(document.querySelectorAll('div'))
        .filter(d => getComputedStyle(d).gridTemplateColumns && getComputedStyle(d).gridTemplateColumns !== 'none')
        .map(d => getComputedStyle(d).gridTemplateColumns)
      return { hasFilter: !!filter, grids }
    })
    check('P7', 'templates are filterable', b.hasFilter, '')
    const legGrids = b.grids.filter(g => g.split(' ').length === 6)
    check('P8', 'leg header and leg row share one column template', legGrids.length >= 2 && new Set(legGrids).size === 1, `grids=${JSON.stringify(legGrids)}`)
    await ctx.close()
  }

  // ── P9: IV rank vs percentile ────────────────────────────────────────────
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/analytics/volatility-regime', 3200)
    await shot(page, 'P9-volregime-1440')
    const t = await page.evaluate(() => document.body.innerText)
    check('P9', 'IV rank and percentile are distinguished in the UI', /low–high range/i.test(t) && /of days below today/i.test(t), '')
    await ctx.close()
  }

  // ── P3: one type scale ───────────────────────────────────────────────────
  {
    const { ctx, page } = await newPage(browser, DESKTOP)
    await visit(page, '/', 3200)
    await shot(page, 'P3-home-1440')
    const sizes = await page.evaluate(() => {
      const set = new Set()
      for (const el of document.querySelectorAll('body *')) {
        if (!Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim())) continue
        set.add(getComputedStyle(el).fontSize)
      }
      return Array.from(set).sort((a, b) => parseFloat(a) - parseFloat(b))
    })
    check('P3', 'home uses at most 12 distinct font sizes', sizes.length <= 12, `${sizes.length}: ${sizes.join(', ')}`)

    // ── S6: closed-market state ────────────────────────────────────────────
    const homeText = await page.evaluate(() => document.body.innerText)
    check('S6', 'closed market is stated, with the next open', /market closed/i.test(homeText) && /09:15 IST/i.test(homeText), '')

    // ── S1 on home ─────────────────────────────────────────────────────────
    const ovf = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    check('S1b', 'no horizontal page scroll at 1440 on home', ovf === 0, `overflowPx=${ovf}`)
    await ctx.close()
  }
  {
    const { ctx, page } = await newPage(browser, PHONE)
    await visit(page, '/', 3200)
    await shot(page, 'S1-home-390', true)
    const m = await page.evaluate(() => {
      const header = document.querySelector('.global-header')
      return {
        overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        headerWidth: header ? Math.round(header.getBoundingClientRect().width) : null,
        accountVisible: !!document.querySelector('[aria-label="Account menu"]')?.getBoundingClientRect().width,
      }
    })
    check('S1c', 'no horizontal page scroll at 390px on home', m.overflowPx === 0, `overflowPx=${m.overflowPx}, headerWidth=${m.headerWidth}`)
    check('S1d', 'account menu still reachable on a phone', m.accountVisible, `accountVisible=${m.accountVisible}`)
    await ctx.close()
  }

  await browser.close()

  const failed = results.filter(r => !r.pass)
  fs.writeFileSync(path.join(OUT, '_verify.json'), JSON.stringify({ base: BASE, results }, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.log('FAILED: ' + failed.map(f => f.id).join(', '))
    console.log('screenshots + report:', OUT)
    process.exitCode = 1
  } else {
    console.log('screenshots + report:', OUT)
  }
}

main().catch((e) => { console.error('FATAL', e); process.exit(1) })
