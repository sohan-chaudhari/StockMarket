/**
 * Live-site visual + structural audit for leveragequant.tech.
 *
 * Why this exists
 * ---------------
 * The dev-server audits in docs/Fronted/tools/ run against route stubs with
 * synthetic payloads. This one runs against the REAL deployed site with REAL
 * broker data and a REAL session, so what it captures is what a user sees.
 *
 * Rate-limit constraint (important)
 * ---------------------------------
 * authStore.initialize() POSTs /api/auth/refresh on every app boot, and that
 * endpoint is limited to 20/hour. A full page load per route (29 routes x 3
 * widths = 87 boots) would exhaust it and log the session out mid-run. So:
 * log in exactly once, then navigate client-side via pushState+popstate (which
 * react-router v7 honours) and resize the viewport instead of reloading.
 *
 * Privacy
 * -------
 * Screenshots contain real account data (balances, positions). Default output
 * directory is OUTSIDE the repo and gitignored-by-location; do not commit them.
 *
 * Usage
 * -----
 *   cd frontend
 *   $env:AUDIT_EMAIL="..."; $env:AUDIT_PASSWORD="..."; node scripts/audit-live.mjs
 *   node scripts/audit-live.mjs                    # public mode: auth pages only
 *   $env:AUDIT_ONLY="chain" node scripts/audit-live.mjs
 */
import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'

const BASE = process.env.AUDIT_BASE || 'https://leveragequant.tech'
const EMAIL = process.env.AUDIT_EMAIL || ''
const PASSWORD = process.env.AUDIT_PASSWORD || ''
const OUT = process.env.AUDIT_OUT || path.join(process.env.TEMP || '/tmp', 'opencode', 'audit-live')
const ONLY = process.env.AUDIT_ONLY || ''
const WIDTHS = (process.env.AUDIT_WIDTHS || 'desktop,tablet,mobile').split(',').map(s => s.trim())
const MAX_FULL_H = Number(process.env.AUDIT_MAX_FULL_H || 14000)

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 1024, height: 768 },
  mobile: { width: 390, height: 844 },
}

// Every analytics slug the dashboard resolves (AnalyticsDashboard SECTION_MAP):
// 14 canonical nav entries + 4 standalone greeks + 11 legacy deep-link aliases.
const ANALYTICS = [
  'dealer-intelligence', 'chain', 'flow-buildup', 'volatility-regime',
  'futures-oi', 'multi-strike-oi', 'screener', 'technical-signals',
  'strategy-builder', 'strategy-wizard', 'multi-straddle', 'drafts',
  'watchlist', 'expiry-calendar',
  'gex', 'dex', 'vex', 'charm',
  'greeks', 'dealer-positioning', 'key-levels', 'flow', 'oi-heatmap',
  'intraday-charts', 'fii-dii', 'iv-analytics', 'vol-surface', 'expected-move',
  'liquidity',
]

const APP_PAGES = [
  { name: 'home', path: '/' },
  { name: 'archive', path: '/archive' },
  ...ANALYTICS.map(s => ({ name: s, path: `/analytics/${s}` })),
]

const AUTH_PAGES = [
  { name: 'login', path: '/login' },
  { name: 'signup', path: '/signup' },
  { name: 'forgot-password', path: '/forgot-password' },
  { name: 'reset-password', path: '/reset-password' },
  { name: 'verify-email', path: '/verify-email' },
  { name: 'not-found', path: '/this-route-does-not-exist' },
]

/* ── in-page measurement ────────────────────────────────────────────────
   Runs inside the page. Must be self-contained (serialised across the CDP
   boundary), so no imports and no closures over script scope.            */
function measure() {
  const vw = document.documentElement.clientWidth
  const vh = window.innerHeight
  const de = document.documentElement
  const isVisible = (el) => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
    if (el.offsetParent === null && cs.position !== 'fixed') return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  }
  const parseColor = (s) => {
    const m = String(s || '').match(/rgba?\(([^)]+)\)/)
    if (!m) return null
    const p = m[1].split(',').map(x => parseFloat(x))
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }
  }
  const lum = ({ r, g, b }) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const ratio = (a, b) => {
    const L1 = lum(a), L2 = lum(b)
    const hi = Math.max(L1, L2), lo = Math.min(L1, L2)
    return (hi + 0.05) / (lo + 0.05)
  }
  // Walk ancestors compositing translucent backgrounds onto an opaque base.
  const effectiveBg = (el) => {
    const stack = []
    let node = el
    while (node && node !== de) {
      const c = parseColor(getComputedStyle(node).backgroundColor)
      if (c && c.a > 0) { stack.push(c); if (c.a >= 0.999) break }
      node = node.parentElement
    }
    let base = { r: 10, g: 10, b: 10 }
    for (let i = stack.length - 1; i >= 0; i--) {
      const c = stack[i]
      base = {
        r: c.r * c.a + base.r * (1 - c.a),
        g: c.g * c.a + base.g * (1 - c.a),
        b: c.b * c.a + base.b * (1 - c.a),
      }
    }
    return base
  }
  const sel = (el) => {
    let s = el.tagName.toLowerCase()
    if (el.id) s += '#' + el.id
    const cls = (el.className && typeof el.className === 'string' ? el.className : '')
      .split(/\s+/).filter(Boolean).slice(0, 3).join('.')
    if (cls) s += '.' + cls
    return s
  }
  const snip = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 60)

  const all = Array.from(document.querySelectorAll('body *'))
  const textEls = all.filter(el => isVisible(el) && Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length > 0))

  // ── contrast ──
  const lowContrast = []
  for (const el of textEls) {
    const cs = getComputedStyle(el)
    const fg = parseColor(cs.color)
    if (!fg) continue
    if (parseFloat(cs.opacity) < 0.15) continue
    const bg = effectiveBg(el)
    const r = ratio(fg, bg)
    const size = parseFloat(cs.fontSize)
    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 700
    const large = size >= 24 || (size >= 18.66 && bold)
    const need = large ? 3 : 4.5
    if (r < need) {
      const disabled = el.closest('[disabled],[aria-disabled="true"]') !== null
      lowContrast.push({
        sel: sel(el), text: snip(el.textContent), ratio: Math.round(r * 100) / 100,
        need, size, fg: `${Math.round(fg.r)},${Math.round(fg.g)},${Math.round(fg.b)}`,
        bg: `${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}`,
        disabled,
      })
    }
  }

  // ── horizontal overflow ──
  const overflows = []
  for (const el of all) {
    if (!isVisible(el)) continue
    const r = el.getBoundingClientRect()
    if (r.right > vw + 1 || r.left < -1) {
      if (r.width < 2 || r.height < 2) continue
      overflows.push({ sel: sel(el), right: Math.round(r.right), left: Math.round(r.left), width: Math.round(r.width), text: snip(el.textContent) })
    }
  }
  overflows.sort((a, b) => b.right - a.right)

  // ── type scale + fonts + radii ──
  const fonts = {}, sizes = {}, radii = {}
  for (const el of textEls) {
    const cs = getComputedStyle(el)
    const f = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()
    fonts[f] = (fonts[f] || 0) + 1
    const s = cs.fontSize
    sizes[s] = (sizes[s] || 0) + 1
  }
  for (const el of all) {
    const cs = getComputedStyle(el)
    if (cs.borderTopLeftRadius && cs.borderTopLeftRadius !== '0px' && cs.borderWidth !== '0px') {
      const k = cs.borderTopLeftRadius
      radii[k] = (radii[k] || 0) + 1
    }
  }

  // ── controls ──
  const controls = Array.from(document.querySelectorAll('button, select, input:not([type=hidden]), textarea, [role=button]'))
    .filter(isVisible)
  const smallControls = controls.filter(el => {
    const r = el.getBoundingClientRect()
    return r.height < 26 || (el.tagName === 'BUTTON' && r.width < 20)
  }).map(el => {
    const r = el.getBoundingClientRect()
    return { sel: sel(el), h: Math.round(r.height), w: Math.round(r.width), text: snip(el.textContent || el.value || el.getAttribute('aria-label') || '') }
  })
  const tapTargets = controls.filter(el => {
    const r = el.getBoundingClientRect()
    return r.height < 24 || r.width < 24
  }).length

  // ── content sanity ──
  const bodyText = document.body.innerText || ''
  const bad = bodyText.match(/\b(NaN|undefined|null|Invalid Date|\[object Object\]|Infinity)\b/g) || []
  const badStrings = Array.from(new Set(bad))
  const dashes = (bodyText.match(/(^|\s)(—|--|–|N\/A)(\s|$)/g) || []).length
  const numbers = (bodyText.match(/[-+]?₹?\d[\d,]*\.?\d*/g) || []).length
  const skeletons = all.filter(el => {
    if (!isVisible(el)) return false
    const c = (typeof el.className === 'string' ? el.className : '') + ' ' + (el.getAttribute('style') || '')
    return /skeleton|shimmer|animate-pulse/i.test(c)
  }).length
  const brokenImgs = Array.from(document.images).filter(i => i.complete && i.naturalWidth === 0).length
  const emptyLinks = Array.from(document.querySelectorAll('a')).filter(a => isVisible(a) && (!a.getAttribute('href') || a.getAttribute('href') === '#')).length
  const disabledBtns = controls.filter(el => el.disabled || el.getAttribute('aria-disabled') === 'true')
    .map(el => snip(el.textContent || el.getAttribute('aria-label') || '')).filter(Boolean)

  // section signature, so the report can prove each shot is the right page
  const h = Array.from(document.querySelectorAll('h1,h2,h3')).filter(isVisible).map(x => snip(x.textContent)).filter(Boolean)
  const panels = Array.from(document.querySelectorAll('.panel,.glass-panel')).filter(isVisible)

  return {
    url: location.pathname,
    title: document.title,
    headings: h.slice(0, 8),
    panelCount: panels.length,
    bodyChars: bodyText.length,
    scrollW: de.scrollWidth,
    clientW: de.clientWidth,
    scrollH: de.scrollHeight,
    viewportH: vh,
    overflowPx: Math.max(0, de.scrollWidth - de.clientWidth),
    overflowCount: overflows.length,
    overflowSample: overflows.slice(0, 8),
    lowContrastCount: lowContrast.length,
    lowContrastEnabled: lowContrast.filter(x => !x.disabled).length,
    lowContrastSample: lowContrast.filter(x => !x.disabled).sort((a, b) => a.ratio - b.ratio).slice(0, 10),
    lowContrastDisabled: lowContrast.filter(x => x.disabled).length,
    tinyTextCount: textEls.filter(el => parseFloat(getComputedStyle(el).fontSize) < 11).length,
    controlCount: controls.length,
    smallControlsCount: smallControls.length,
    smallControlsSample: smallControls.slice(0, 8),
    tapTargetsUnder24: tapTargets,
    fonts, sizes, radii,
    badStrings, dashCount: dashes, numberCount: numbers,
    skeletonCount: skeletons, brokenImgs, emptyLinks, disabledBtns: disabledBtns.slice(0, 8),
  }
}

/* ── helpers ─────────────────────────────────────────────────────────── */
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const slugFile = (s) => s.replace(/[^a-z0-9._-]+/gi, '-').toLowerCase()

async function spaNav(page, target) {
  const ok = await page.evaluate((p) => {
    try {
      window.history.pushState({}, '', p)
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      return true
    } catch { return false }
  }, target).catch(() => false)
  if (!ok) return false
  await sleep(700)
  const now = await page.evaluate(() => location.pathname)
  return now === target
}

async function settle(page, ms = 900) {
  await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {})
  await sleep(ms)
}

async function shoot(page, file, { fullPage }) {
  try {
    if (fullPage) {
      const h = await page.evaluate(() => document.documentElement.scrollHeight)
      if (h > MAX_FULL_H) {
        await page.screenshot({ path: file, clip: { x: 0, y: 0, width: VIEWPORTS.desktop.width, height: MAX_FULL_H } })
        return { file, croppedFrom: h }
      }
      await page.screenshot({ path: file, fullPage: true })
      return { file }
    }
    await page.screenshot({ path: file })
    return { file }
  } catch (e) {
    try { await page.screenshot({ path: file }); return { file, note: 'full-page failed, viewport shot taken' } } catch { return { file: null, error: String(e.message).slice(0, 120) } }
  }
}

/* ── main ────────────────────────────────────────────────────────────── */
async function main() {
  const authed = Boolean(EMAIL && PASSWORD)
  const runDir = path.join(OUT, new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))
  await fs.mkdir(runDir, { recursive: true })

  const browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: VIEWPORTS.desktop,
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: false,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(25000)

  const netErrors = []
  const consoleErrors = []
  let bucket = 'boot'
  page.on('response', (r) => {
    const u = r.url()
    if (r.status() >= 400 && !/\.(png|jpg|svg|woff2?|ico)(\?|$)/i.test(u)) {
      netErrors.push({ route: bucket, status: r.status(), url: u.replace(BASE, '').slice(0, 140) })
    }
  })
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push({ route: bucket, text: m.text().slice(0, 200) })
  })
  page.on('pageerror', (e) => consoleErrors.push({ route: bucket, text: 'PAGEERROR: ' + String(e.message).slice(0, 200) }))

  const report = { base: BASE, mode: authed ? 'authenticated' : 'public', startedAt: new Date().toISOString(), routes: [], netErrors, consoleErrors, warnings: [] }

  // ── login (exactly one app boot that costs a refresh call) ──
  if (authed) {
    bucket = 'login'
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
    await settle(page, 600)
    await page.fill('input[type="email"]', EMAIL)
    await page.fill('input[type="password"]', PASSWORD)
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {}),
      page.click('button[type="submit"]'),
    ])
    await settle(page, 1800)
    const afterLogin = await page.evaluate(() => ({ path: location.pathname, hasTokenish: !!document.querySelector('[aria-label="Account menu"]') }))
    report.login = afterLogin
    if (afterLogin.path === '/login') {
      const msg = await page.evaluate(() => (document.body.innerText || '').slice(0, 400))
      report.warnings.push('LOGIN FAILED — still on /login. Page text: ' + msg.replace(/\s+/g, ' ').slice(0, 300))
      await fs.writeFile(path.join(runDir, 'login-failed.png'), await page.screenshot())
      await browser.close()
      await fs.writeFile(path.join(runDir, 'metrics.json'), JSON.stringify(report, null, 2))
      console.log(JSON.stringify({ ok: false, runDir, warning: report.warnings[0] }, null, 2))
      return
    }
  }

  const pages = (authed ? APP_PAGES : AUTH_PAGES).filter(p => !ONLY || p.name.includes(ONLY) || p.path.includes(ONLY))
  const widths = WIDTHS.filter(w => VIEWPORTS[w])

  for (const vpName of widths) {
    const vp = VIEWPORTS[vpName]
    const dir = path.join(runDir, vpName)
    await fs.mkdir(dir, { recursive: true })
    await page.setViewportSize(vp)

    // mobile is the expensive pass — canonical routes only, aliases add nothing new
    const list = vpName === 'mobile' ? pages.filter(p => !/^(gex|dex|vex|charm|greeks|dealer-positioning|key-levels|flow|oi-heatmap|intraday-charts|fii-dii|iv-analytics|vol-surface|expected-move|liquidity)$/.test(p.name)) : pages

    for (const p of list) {
      bucket = `${vpName}:${p.name}`
      const row = { viewport: vpName, name: p.name, path: p.path }
      try {
        if (!authed) {
          await page.goto(BASE + p.path, { waitUntil: 'domcontentloaded' })
          await settle(page, 900)
        } else if (p.path === '/') {
          // first authed route after login is already here
          if ((await page.evaluate(() => location.pathname)) !== '/') {
            if (!(await spaNav(page, '/'))) { await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await settle(page) }
          }
          await sleep(700)
        } else {
          const navigated = await spaNav(page, p.path)
          if (!navigated) {
            report.warnings.push(`SPA nav failed for ${p.path} — fell back to a full load (costs one refresh call)`)
            await page.goto(BASE + p.path, { waitUntil: 'domcontentloaded' })
          }
          await settle(page, 1100)
        }

        row.metrics = await page.evaluate(measure)
        const base = slugFile(p.name)
        row.fullShot = (await shoot(page, path.join(dir, `${base}--full.png`), { fullPage: true }))?.file
        if (vpName === 'desktop') {
          await page.evaluate(() => window.scrollTo(0, 0))
          await sleep(250)
          await page.evaluate(() => { document.body.style.zoom = '' })
          row.foldShot = (await shoot(page, path.join(dir, `${base}--fold.png`), { fullPage: false }))?.file
        }
        const m = row.metrics
        console.log(`${vpName.padEnd(8)} ${p.name.padEnd(22)} ovf=${String(m.overflowPx).padStart(4)}px lowContrast=${String(m.lowContrastEnabled).padStart(3)} smallCtl=${String(m.smallControlsCount).padStart(2)} h=${m.scrollH}px  ${m.headings[0] ? '“' + m.headings[0].slice(0, 46) + '”' : ''}`)
      } catch (e) {
        row.error = String(e.message).slice(0, 240)
        console.log(`${vpName.padEnd(8)} ${p.name.padEnd(22)} ERROR ${row.error}`)
      }
      report.routes.push(row)
    }
  }

  // 2x hero shots of the desktop fold for real visual judgement
  if (authed && widths.includes('desktop')) {
    const heroDir = path.join(runDir, 'desktop-2x')
    await fs.mkdir(heroDir, { recursive: true })
    const heroes = ['home', 'dealer-intelligence', 'chain', 'screener', 'strategy-builder', 'volatility-regime', 'flow-buildup']
    const heroPages = await context.newPage()
    await heroPages.setViewportSize(VIEWPORTS.desktop)
    for (const name of heroes) {
      const p = APP_PAGES.find(x => x.name === name)
      if (!p) continue
      try {
        await heroPages.goto(BASE + p.path, { waitUntil: 'domcontentloaded' })
        await settle(heroPages, 1200)
        await heroPages.screenshot({ path: path.join(heroDir, `${slugFile(name)}--2x.png`), scale: 'device' })
      } catch { /* best effort */ }
    }
    await heroPages.close()
  }

  await browser.close()
  await fs.writeFile(path.join(runDir, 'metrics.json'), JSON.stringify(report, null, 2))

  // ── roll-up ──
  const byRoute = report.routes.filter(r => r.metrics)
  const worst = (k, n = 8) => byRoute.slice().sort((a, b) => (b.metrics[k] || 0) - (a.metrics[k] || 0)).slice(0, n)
  console.log('\n===== SUMMARY =====')
  console.log('run dir:', runDir)
  console.log('routes captured:', byRoute.length, ' errors:', report.routes.filter(r => r.error).length)
  console.log('\nHorizontal overflow (worst):')
  for (const r of worst('overflowPx')) console.log(`  ${String(r.metrics.overflowPx).padStart(5)}px  ${r.viewport}:${r.name}`)
  console.log('\nLow-contrast enabled text (worst):')
  for (const r of worst('lowContrastEnabled')) console.log(`  ${String(r.metrics.lowContrastEnabled).padStart(4)}  ${r.viewport}:${r.name}`)
  console.log('\nAPI/HTTP errors:', netErrors.length)
  for (const e of netErrors.slice(0, 10)) console.log(`  ${e.status} ${e.route} ${e.url}`)
  console.log('\nConsole errors:', consoleErrors.length)
  const suspicious = byRoute.filter(r => (r.metrics.badStrings || []).length)
  if (suspicious.length) {
    console.log('\nPages rendering NaN/undefined/null strings:')
    for (const r of suspicious) console.log(`  ${r.viewport}:${r.name} -> ${r.metrics.badStrings.join(', ')}`)
  }
  if (report.warnings.length) { console.log('\nWarnings:'); report.warnings.forEach(w => console.log('  - ' + w)) }
  console.log('\nmetrics.json + screenshots:', runDir)
}

main().catch((e) => { console.error('FATAL', e); process.exit(1) })
