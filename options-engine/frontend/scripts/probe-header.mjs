/**
 * Targeted probe for the reported header-dropdown defect:
 * "the header containing Home and everything in that dropdown is not coming
 *  as an overlay — it's coming in the scrolling of the header".
 *
 * Hypothesis: .nav-strip-groups carries overflowX:'auto' (added to stop mobile
 * page overflow), which forces overflow-y to compute to 'auto'. That turns the
 * strip into a clip box, so the absolutely-positioned dropdowns are clipped
 * instead of overlaying the page.
 *
 * The probe measures the clip, then applies the candidate fix at runtime
 * (overflow visible + flex-wrap) and re-measures, so the fix is proven against
 * the real page before any code is touched.
 */
import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'

const BASE = process.env.AUDIT_BASE || 'https://leveragequant.tech'
const EMAIL = process.env.AUDIT_EMAIL
const PASSWORD = process.env.AUDIT_PASSWORD
const OUT = process.env.AUDIT_OUT || path.join(process.env.TEMP || '/tmp', 'opencode', 'audit-live')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

/** Is the element actually the thing painted at its own rect? */
const CLIP_TEST = () => {
  const menu = document.querySelector('[role="menu"], [aria-label][id]')
  const strip = document.querySelector('.nav-strip-groups')
  const stripCS = strip ? getComputedStyle(strip) : null
  const menuEl = document.querySelector('[aria-label="Positioning"], [aria-label="Account menu"]')
  // find any visible absolutely-positioned menu panel
  const panels = Array.from(document.querySelectorAll('div[aria-label]'))
    .filter(d => { const r = d.getBoundingClientRect(); return r.height > 40 && r.width > 100 })
  const p = panels[0]
  const out = { strip: null, panel: null }
  if (stripCS) out.strip = { overflowX: stripCS.overflowX, overflowY: stripCS.overflowY, flexWrap: stripCS.flexWrap, h: Math.round(strip.getBoundingClientRect().height) }
  if (p) {
    const r = p.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const bottomY = r.bottom - 6
    const hitMid = document.elementFromPoint(cx, cy)
    const hitBottom = document.elementFromPoint(cx, bottomY)
    out.panel = {
      label: p.getAttribute('aria-label'),
      rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), height: Math.round(r.height) },
      paintedAtCentre: !!(hitMid && (p === hitMid || p.contains(hitMid))),
      paintedAtBottom: !!(hitBottom && (p === hitBottom || p.contains(hitBottom))),
      hitBottomInstead: hitBottom ? (hitBottom.tagName + '.' + String(hitBottom.className || '').split(' ')[0]) : null,
      clippedPx: (strip ? Math.round(strip.getBoundingClientRect().bottom - r.top) : null),
    }
  }
  return out
}

async function login(page) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
  await sleep(800)
  await page.fill('input[type="email"]', EMAIL)
  await page.fill('input[type="password"]', PASSWORD)
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {}),
    page.click('button[type="submit"]'),
  ])
  await sleep(2500)
  return page.evaluate(() => location.pathname)
}

async function spaNav(page, target) {
  await page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate', { state: null })) }, target)
  await sleep(1400)
  return page.evaluate(() => location.pathname)
}

async function main() {
  const runDir = path.join(OUT, 'header-probe-' + new Date().toISOString().slice(0, 19).replace(/[:]/g, ''))
  await fs.mkdir(runDir, { recursive: true })
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata', locale: 'en-IN' })).newPage()
  page.setDefaultTimeout(25000)

  const result = {}
  const landed = await login(page)
  result.loginLandedOn = landed
  if (landed === '/login') { console.log('LOGIN FAILED'); await browser.close(); return }

  // ── 1. Account menu on the home page (GlobalMarketHeader) ──
  await page.click('[aria-label="Account menu"]').catch(() => {})
  await sleep(600)
  await page.screenshot({ path: path.join(runDir, '1-home-account-menu-open.png'), clip: { x: 0, y: 0, width: 1440, height: 520 } })
  result.accountMenu = await page.evaluate(CLIP_TEST)
  await page.keyboard.press('Escape')
  await sleep(300)

  // ── 2. Analytics nav group dropdown ──
  result.navToChain = await spaNav(page, '/analytics/chain')
  await sleep(1200)
  await page.screenshot({ path: path.join(runDir, '2-analytics-header-closed.png'), clip: { x: 0, y: 0, width: 1440, height: 520 } })

  const groupBtn = page.locator('nav[aria-label="Analytics sections"] button', { hasText: 'Positioning' }).first()
  await groupBtn.click().catch(async () => {
    // fall back to any group button
    await page.locator('nav[aria-label="Analytics sections"] button').nth(1).click()
  })
  await sleep(700)
  await page.screenshot({ path: path.join(runDir, '3-analytics-dropdown-BEFORE-fix.png'), clip: { x: 0, y: 0, width: 1440, height: 620 } })
  result.dropdownBefore = await page.evaluate(CLIP_TEST)

  // also capture what the whole viewport looks like, to judge it as a user would
  await page.screenshot({ path: path.join(runDir, '4-analytics-dropdown-BEFORE-full.png') })
  result.scrollProbe = await page.evaluate(() => {
    const strip = document.querySelector('.nav-strip-groups')
    if (!strip) return null
    const before = { scrollW: strip.scrollWidth, clientW: strip.clientWidth, scrollH: strip.scrollHeight, clientH: strip.clientHeight }
    strip.scrollTop = 60
    const after = { scrollTop: strip.scrollTop }
    strip.scrollTop = 0
    return { ...before, ...after, canScrollVertically: before.scrollH > before.clientH }
  })

  // ── 3. Apply the candidate fix at runtime and re-measure ──
  result.appliedFix = await page.evaluate(() => {
    const strip = document.querySelector('.nav-strip-groups')
    if (!strip) return 'no strip'
    strip.style.overflowX = 'visible'
    strip.style.overflowY = 'visible'
    strip.style.flexWrap = 'wrap'
    return 'overflow -> visible, flexWrap -> wrap'
  })
  await sleep(500)
  await page.screenshot({ path: path.join(runDir, '5-analytics-dropdown-AFTER-fix.png'), clip: { x: 0, y: 0, width: 1440, height: 620 } })
  result.dropdownAfter = await page.evaluate(CLIP_TEST)
  result.pageOverflowAfterFix = await page.evaluate(() => ({
    overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    stripH: Math.round(document.querySelector('.nav-strip-groups')?.getBoundingClientRect().height || 0),
  }))

  // ── 4. Narrow-width behaviour (does wrap avoid page-level overflow?) ──
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(700)
  await page.screenshot({ path: path.join(runDir, '6-mobile-AFTER-fix.png') })
  result.mobileAfterFix = await page.evaluate(() => ({
    overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    stripH: Math.round(document.querySelector('.nav-strip-groups')?.getBoundingClientRect().height || 0),
  }))
  // and what mobile looks like with the current shipped CSS, for comparison
  await page.evaluate(() => {
    const strip = document.querySelector('.nav-strip-groups')
    strip.style.overflowX = 'auto'; strip.style.overflowY = ''; strip.style.flexWrap = ''
  })
  await sleep(400)
  result.mobileBeforeFix = await page.evaluate(() => ({
    overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    stripH: Math.round(document.querySelector('.nav-strip-groups')?.getBoundingClientRect().height || 0),
  }))

  await browser.close()
  await fs.writeFile(path.join(runDir, 'probe.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  console.log('\nscreenshots:', runDir)
}

main().catch(e => { console.error('FATAL', e); process.exit(1) })
