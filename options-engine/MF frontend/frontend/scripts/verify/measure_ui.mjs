#!/usr/bin/env node
/**
 * measure_ui.mjs — read COMPUTED STYLES from the real browser.
 *
 * Why this exists
 * ---------------
 * The UI programme repeatedly had to write "this needs a rendered pass". That was only half true.
 * jsdom has no layout engine, so the *test suite* cannot answer cascade or geometry questions in the
 * browser's own terms — but a browser is installed on this machine, and Chrome can be driven
 * headlessly over the **DevTools Protocol** with **zero dependencies**: Node 22 ships `fetch` and a
 * global `WebSocket`, and Chrome is at the usual Windows path.
 *
 * So "needs a browser" stops being a limitation and becomes a script.
 *
 * What it measures, per probe:
 *   · the element's bounding box (x, y, width, height) in CSS pixels
 *   · the browser's own computed value for each requested property
 *
 * And it derives the one number the audit could not: for an icon-bearing input, whether the icon's
 * right edge passes the text's left edge (i.e. whether the icon overlaps the first character).
 *
 * Usage
 *   node scripts/verify/measure_ui.mjs                       # all preset pages
 *   node scripts/verify/measure_ui.mjs --page login
 *   node scripts/verify/measure_ui.mjs --base http://localhost:5173 --json out.json
 *
 * Requirements: a running frontend dev server (npm run dev) and Chrome.
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe') : null,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)

// ── the probes ────────────────────────────────────────────────────────────────
// `get` is a function *source* evaluated inside the page. `expect` is optional.

const TEXT_METRICS = ['padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'height', 'font-size', 'line-height', 'border-radius']

const PAGES = {
  compare: {
    path: '/compare?codes=119539,120503',
    probes: [
      {
        name: 'fund search field',
        get: "() => document.querySelector('input[role=combobox]')",
        props: [...TEXT_METRICS, 'width'],
        iconOf: 'fund search icon',
      },
      {
        name: 'fund search icon',
        get: "() => document.querySelector('input[role=combobox]')?.previousElementSibling",
        props: ['position', 'left', 'width', 'height'],
      },
      {
        name: 'selected-fund chip',
        get: "() => document.querySelector('[aria-label^=\"Remove \"]')?.closest('span')",
        props: ['padding-left', 'padding-right', 'font-size', 'border-radius', 'height'],
      },
      {
        name: 'chip remove button (x)',
        get: "() => document.querySelector('[aria-label^=\"Remove \"]')",
        props: ['width', 'height', 'padding', 'font-size'],
        target: true,
      },
      {
        name: 'selection panel',
        get: "() => document.querySelector('section.glassy')",
        props: ['width', 'max-width'],
      },
    ],
  },

  screener: {
    path: '/screener',
    probes: [
      {
        name: 'main (shell boundary)',
        get: "() => document.querySelector('main')",
        props: ['max-width', 'height', 'overflow-y', 'padding'],
        metrics: true,
      },
      {
        name: 'screener shell',
        get: "() => [...document.querySelectorAll('main div')].find(el => typeof el.className === 'string' && el.className.includes('lg:overflow-hidden'))",
        props: ['height', 'overflow-y'],
        metrics: true,
      },
      { name: 'scrollable regions', kind: 'scrollables' },
      {
        name: 'screener row action button',
        get: "() => document.querySelector('tbody tr button')",
        props: ['width', 'height'],
        target: true,
      },
    ],
  },

  login: {
    path: '/login',
    // The login page is public, so it needs no session — which makes it the honest place to prove
    // the method before reaching for authenticated routes.
    probes: [
      {
        name: 'email field',
        get: "() => document.querySelector('#login-email')",
        props: [...TEXT_METRICS, 'background-color', 'color', 'border-color', 'width'],
        iconOf: 'email icon',
      },
      {
        name: 'email icon',
        get: "() => document.querySelector('#login-email')?.previousElementSibling",
        props: ['position', 'left', 'width', 'height', 'color'],
      },
      {
        name: 'password field',
        get: "() => document.querySelector('#login-password')",
        props: [...TEXT_METRICS, 'width'],
        iconOf: 'password icon',
      },
      {
        name: 'password icon',
        get: "() => document.querySelector('#login-password')?.previousElementSibling",
        props: ['position', 'left', 'width', 'height', 'color'],
      },
      {
        name: 'password visibility toggle',
        get: "() => document.querySelector('#login-password')?.parentElement?.querySelector('button')",
        props: ['position', 'width', 'height', 'right'],
        target: true,
      },
      {
        name: 'submit button',
        get: "() => document.querySelector('form button[type=submit], button[type=submit]')",
        props: [...TEXT_METRICS, 'background-color', 'color'],
        target: true,
      },
      {
        name: 'auth page surface',
        get: "() => document.querySelector('#root .min-h-screen')",
        props: ['background-color'],
      },
      {
        name: 'auth card',
        get: "() => document.querySelector('#root .rounded-2xl')",
        props: ['background-color', 'border-color', 'border-radius', 'padding'],
      },
      {
        name: 'page title (h1)',
        get: "() => document.querySelector('h1')",
        props: ['font-size', 'font-weight', 'color'],
      },
    ],
  },
}

// ── CDP plumbing ──────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForDevtools(port, timeoutMs = 15000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (r.ok) return await r.json()
    } catch { /* not up yet */ }
    await sleep(150)
  }
  throw new Error(`Chrome DevTools did not come up on port ${port}`)
}

/** A minimal CDP client: send(method, params) → result, over one WebSocket. */
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  const pending = new Map()
  const events = new Map()
  const subs = new Map()
  let id = 0

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? '')})`))
      else resolve(msg.result)
      return
    }
    if (msg.method) {
      const waiters = events.get(msg.method) || []
      events.set(msg.method, [])
      for (const w of waiters) w(msg.params)
      for (const fn of (subs.get(msg.method) || [])) fn(msg.params)
    }
  })

  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('CDP socket failed')))
  })

  const on = (method) => new Promise((resolve) => {
    const waiters = events.get(method) || []
    waiters.push(resolve)
    events.set(method, waiters)
  })

  return {
    ready,
    on,
    /** Persistent subscription (unlike `on`, which resolves once). */
    subscribe: (method, fn) => {
      const list = subs.get(method) || []
      list.push(fn)
      subs.set(method, list)
    },
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const msgId = ++id
      pending.set(msgId, { resolve, reject })
      ws.send(JSON.stringify({ id: msgId, method, params }))
    }),
    close: () => ws.close(),
  }
}

/** The expression evaluated in the page: waits for each element, returns box + computed values. */
function buildExpression(probes) {
  return `(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const waitFor = async (get, ms = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { const el = eval('(' + get + ')')(); if (el) return el; } catch (e) { /* not rendered yet */ }
      await sleep(60);
    }
    return null;
  };
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(),
    cls: (typeof el.className === 'string' ? el.className : '').trim().split(/\\s+/).slice(0, 3).join(' '),
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    overflowY: getComputedStyle(el).overflowY,
  });
  const probes = ${JSON.stringify(probes)};
  const out = [];
  for (const p of probes) {
    if (p.kind === 'scrollables') {
      // Derived rather than selected: every element that can ACTUALLY scroll right now. This is the
      // honest way to answer "is there one scroll region or two?".
      const regions = [...document.querySelectorAll('*')]
        .filter((el) => {
          const oy = getComputedStyle(el).overflowY;
          return (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1;
        })
        .map(describe);
      out.push({ name: p.name, kind: 'scrollables', found: true, regions });
      continue;
    }
    let el = null;
    try { el = await waitFor(p.get); } catch (e) { /* fall through */ }
    if (!el) { out.push({ name: p.name, found: false }); continue; }
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const computed = {};
    for (const prop of p.props) computed[prop] = cs.getPropertyValue(prop).trim();
    out.push({
      name: p.name,
      found: true,
      tag: el.tagName.toLowerCase(),
      rect: { x: +r.x.toFixed(2), y: +r.y.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) },
      computed,
      scroll: p.metrics ? { clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, overflowY: cs.overflowY } : undefined,
      target: p.target ? { meets24: r.width >= 24 && r.height >= 24 } : undefined,
    });
  }
  const de = document.documentElement;
  // NOTE: deliberately no refresh call here. A refresh ROTATES the token, and this backend treats a
  // second use of a rotated token as a replay and revokes EVERY token for the user — so probing the
  // session from the page destroys the session being measured. The href already reports whether the
  // app authenticated (it stays on the requested route) or bounced to /login.
  return JSON.stringify({
    rows: out,
    href: location.href,
    bodyText: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').slice(0, 240),
    pageScrolls: de.scrollHeight > de.clientHeight + 1,
    pageScrollHeight: de.scrollHeight,
    viewportHeight: de.clientHeight,
  });
})()`
}

// ── main ──────────────────────────────────────────────────────────────────────

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const base = arg('base', 'http://localhost:5173').replace(/\/$/, '')
const only = arg('page', null)
const jsonOut = arg('json', null)
const cookieArg = arg('cookie', null)
const apiBase = arg('api', 'http://localhost:5000/api/v1')
const port = Number(arg('port', '9222'))

const chrome = CHROME_CANDIDATES.find((p) => existsSync(p))
if (!chrome) {
  console.error('No Chrome/Edge found. Checked:\n  ' + CHROME_CANDIDATES.join('\n  '))
  process.exit(2)
}

const profile = mkdtempSync(join(tmpdir(), 'leverage-measure-'))
const child = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,       // a dedicated profile: an existing Chrome would absorb the call
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  // A fresh headless profile has third-party-cookie blocking ON, which silently drops the refresh
  // cookie on the cross-origin call to the API (localhost:5173 → localhost:5000) and makes every
  // authenticated route look like "the page did not render". The app's own browser profile has the
  // cookie, so disabling the feature is what makes the harness match reality.
  '--disable-features=BlockThirdPartyCookies,ThirdPartyStoragePartitioning,PartitionedCookies',
  '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore' })

const results = {}
let exitCode = 0
try {
  await waitForDevtools(port)

  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0]
  const cdp = connect(pageTarget.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')

  // Observe (never re-issue) the app's own auth traffic. A refresh ROTATES the token and this backend
  // revokes every token for the user on a replay, so the only safe way to diagnose the session is to
  // watch what the app asks and what the server answers.
  const authTrace = []
  cdp.subscribe('Network.requestWillBeSent', (p) => {
    const u = p.request?.url || ''
    if (u.includes('/auth/')) {
      const cookieHeader = Object.entries(p.request?.headers || {})
        .find(([k]) => k.toLowerCase() === 'cookie')
      authTrace.push({ event: 'request', url: u.replace(/^http:\/\/localhost:\d+/, ''), cookie: cookieHeader ? 'sent' : 'ABSENT', origin: p.request?.headers?.Origin || p.request?.headers?.origin || '-' })
    }
  })
  cdp.subscribe('Network.responseReceived', (p) => {
    const u = p.response?.url || ''
    if (u.includes('/auth/')) {
      authTrace.push({ event: 'response', url: u.replace(/^http:\/\/localhost:\d+/, ''), status: p.response.status })
    }
  })

  // Land on the app origin BEFORE setting a cookie: a cookie written while the page is `about:blank`
  // is not reliably stored — `Network.getCookies` then reports an EMPTY jar for the API origin, and
  // every authenticated route silently looks like "the page did not render" rather than "the session
  // was absent". That cost a full debugging cycle; it is worth the extra navigation.
  const warmLoad = cdp.on('Page.loadEventFired')
  await cdp.send('Page.navigate', { url: `${base}/` })
  await Promise.race([warmLoad, sleep(10000)])
  await sleep(400)

  // Install a session cookie so the AUTHENTICATED routes render. The access token is in-memory by
  // design (ADR-066), so the only seedable credential is the httpOnly refresh cookie — mint one with
  // `backend/scripts/verify/mint_session.py`, which validates it against the running backend first.
  if (cookieArg) {
    await cdp.send('Network.enable')
    const eq = cookieArg.indexOf('=')
    const name = cookieArg.slice(0, eq)
    const value = cookieArg.slice(eq + 1)
    // Scoped by URL, not by domain+path: the URL form has CDP derive both, which is what actually
    // lands in the jar. Attributes mirror the backend exactly (settings.py): SameSite=Strict,
    // not Secure in development, persistent rather than a session cookie.
    const res = await cdp.send('Network.setCookie', {
      name,
      value,
      url: `${apiBase}/auth/refresh`,
      httpOnly: true,
      sameSite: 'Strict',
      secure: false,
      expires: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
    })
    if (cookieArg) {
      const jar = await cdp.send('Network.getCookies', { urls: [`${apiBase}/auth/refresh`] })
      console.log(res.success
        ? `session cookie "${name}" installed (${value.length} chars); jar for ${apiBase} now holds ${(jar.cookies || []).length}`
        : `cookie NOT installed: ${JSON.stringify(res)}`)
    }
  }

  const pages = only ? { [only]: PAGES[only] } : PAGES
  if (only && !PAGES[only]) throw new Error(`unknown page preset: ${only}`)

  for (const [key, spec] of Object.entries(pages)) {
    const url = `${base}${spec.path}`
    const loaded = cdp.on('Page.loadEventFired')
    await cdp.send('Page.navigate', { url })
    await Promise.race([loaded, sleep(15000)])
    await sleep(600)                            // let React paint the first frame

    const { result } = await cdp.send('Runtime.evaluate', {
      expression: buildExpression(spec.probes),
      awaitPromise: true,
      returnByValue: true,
    })
    const payload = result.value ? JSON.parse(result.value) : { rows: [] }
    const rows = payload.rows || []

    // Is the session cookie actually in the jar FOR THE API ORIGIN? Storage and sending are different
    // questions, and conflating them is what made this look like "the page did not render".
    let cookieJar = null
    if (cookieArg) {
      try {
        const jar = await cdp.send('Network.getCookies', { urls: [`${apiBase}/auth/refresh`] })
        cookieJar = (jar.cookies || []).map((c) => ({
          name: c.name, domain: c.domain, path: c.path, sameSite: c.sameSite, secure: c.secure,
          session: c.session, size: (c.value || '').length,
        }))
      } catch (e) { cookieJar = [{ error: String(e).slice(0, 120) }] }
    }

    // Derive the number the audit could not: does the icon reach the text?
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]))
    for (const p of spec.probes) {
      if (!p.iconOf) continue
      const field = byName[p.name]
      const icon = byName[p.iconOf]
      if (!field?.found || !icon?.found) continue
      const textLeft = field.rect.x + parseFloat(field.computed['padding-left'] || '0')
      const iconRight = icon.rect.x + icon.rect.width
      field.iconOverlap = {
        textLeft: +textLeft.toFixed(2),
        iconRight: +iconRight.toFixed(2),
        overlaps: iconRight > textLeft,
        clearance: +(textLeft - iconRight).toFixed(2),
      }
    }

    results[key] = {
      url, rows, pageScrolls: payload.pageScrolls, viewportHeight: payload.viewportHeight,
      href: payload.href, bodyText: payload.bodyText, session: payload.session,
      cookies: cookieJar, authTrace: authTrace.splice(0, authTrace.length),
    }
  }

  cdp.close()
} catch (err) {
  console.error('measurement failed:', err.message)
  exitCode = 1
} finally {
  try { child.kill() } catch { /* already gone */ }
  await sleep(300)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* best effort */ }
}

// ── report ────────────────────────────────────────────────────────────────────

if (Object.keys(results).length) {
  for (const [key, { url, rows, pageScrolls, viewportHeight, href, bodyText, session, cookies, authTrace }] of Object.entries(results)) {
    console.log('='.repeat(96))
    console.log(`PAGE ${key}  ${url}`)
    if (cookies) console.log(`  cookie jar for ${apiBase}: ${JSON.stringify(cookies)}`)
    if (authTrace && authTrace.length) {
      console.log('  auth traffic the APP made:')
      for (const t of authTrace) console.log(`      ${JSON.stringify(t)}`)
    }
    console.log(`  session (refresh from the page): ${JSON.stringify(session)}`)
    console.log(`  landed on: ${href}`)
    console.log(`  viewport ${viewportHeight}px · the document ${pageScrolls ? 'SCROLLS' : 'does not scroll'}`)
    if (bodyText) console.log(`  text: ${bodyText}`)
    console.log('='.repeat(96))
    for (const r of rows) {
      if (r.kind === 'scrollables') {
        console.log(`  ${r.name}: ${r.regions.length} region(s) that can actually scroll`)
        for (const g of r.regions) {
          console.log(`      <${g.tag} class="${g.cls}"> overflowY=${g.overflowY} client=${g.clientHeight} scroll=${g.scrollHeight}`)
        }
        continue
      }
      if (!r.found) { console.log(`  ${r.name.padEnd(28)} NOT FOUND`); continue }
      console.log(`  ${r.name.padEnd(28)} ${String(r.rect.width).padStart(7)} x ${String(r.rect.height).padStart(6)} px   x=${r.rect.x}`)
      const shown = Object.entries(r.computed).filter(([, v]) => v !== '' && v !== 'normal')
      if (shown.length) console.log(`      ${shown.map(([k, v]) => `${k}=${v}`).join('  ')}`)
      if (r.scroll) {
        console.log(`      SCROLL: client=${r.scroll.clientHeight} scroll=${r.scroll.scrollHeight} ` +
          `overflowY=${r.scroll.overflowY} → ${r.scroll.scrollHeight > r.scroll.clientHeight + 1 ? 'scrolls' : 'does not scroll'}`)
      }
      if (r.target) console.log(`      TARGET: ${r.target.meets24 ? 'meets 24x24 (SC 2.5.8)' : 'UNDERSIZED'}`)
      if (r.iconOverlap) {
        const o = r.iconOverlap
        console.log(`      ICON/TEXT: text starts at x=${o.textLeft}, icon ends at x=${o.iconRight} → ` +
          `${o.overlaps ? 'OVERLAP' : 'clear'} (clearance ${o.clearance}px)`)
      }
    }
    console.log('')
  }
  if (jsonOut) { writeFileSync(jsonOut, JSON.stringify(results, null, 2)); console.log(`wrote ${jsonOut}`) }
}

process.exit(exitCode)
