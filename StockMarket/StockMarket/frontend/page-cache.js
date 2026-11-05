/* ─────────────────────────────────────────────────────────────────────────
   ONE CSRF TOKEN PER PAGE.

   Three different scripts ask for /api/csrf-token on a single page load
   (index.html's bootstrap, stock-logic.js, and the page's own helper), and the
   nginx access log showed exactly that: three /api/csrf-token requests within a
   second. The token is identical for the session, so the first request is kept
   and every later caller -- including concurrent ones -- is served from it.

   Deliberately narrow: only /api/csrf-token is touched, everything else passes
   straight through to the original fetch. Any failure clears the cache so a
   stale token can never wedge a page.
   ───────────────────────────────────────────────────────────────────────── */
(function () {
  if (window.__csrfFetchDeduped) { return; }
  window.__csrfFetchDeduped = true;

  var origFetch = window.fetch;
  var stored = null;
  var pending = null;

  window.fetch = function (input, init) {
    var url = (typeof input === 'string') ? input : ((input && input.url) || '');
    if (url.indexOf('/api/csrf-token') === -1) {
      return origFetch.call(window, input, init);
    }
    if (stored) { return Promise.resolve(stored.clone()); }
    if (pending) { return pending.then(function (r) { return r.clone(); }); }
    pending = origFetch.call(window, input, init).then(function (r) {
      if (r && r.ok) { stored = r.clone(); }
      pending = null;
      return r;
    }, function (err) {
      pending = null;
      throw err;
    });
    return pending.then(function (r) { return r.clone(); });
  };
})();

/**
 * LEVERAGE — Cross-Page API Cache + Navigation Speed System
 * ============================================================
 * Provides stale-while-revalidate caching for ALL pages.
 * Works via localStorage (survives page navigation).
 *
 * Usage:
 *   PageCache.fetch('/api/live-prices', { method:'POST', body:... }, 15000, function(data) {
 *       renderIndices(data);
 *   });
 *
 * On first visit: fetches → renders → caches
 * On revisit:     renders cached immediately → fetches in bg → re-renders silently
 */

(function () {
    'use strict';

    /* ------------------------------------------------------------------
     * SINGLE SOURCE OF TRUTH for "is this visitor signed in?".
     * The real credential is the HttpOnly session cookie, so only the server
     * can answer this. Local storage is just a cache of that answer and can
     * drift (on mobile a token can survive without its user payload, or vice
     * versa) -- which made the header say "logged out" while /api/watchlist
     * still served the signed-in account's list.
     * resolved=false  -> not answered yet
     * authenticated   -> true / false once /api/auth/me has answered
     * ------------------------------------------------------------------ */
    window._lvAuthState = window._lvAuthState || { resolved: false, authenticated: null, user: null };
    function _lvPublishAuthState(authenticated, user) {
        try {
            window._lvAuthState = {
                resolved: true,
                authenticated: !!authenticated,
                user: user || null,
                ts: Date.now(),
            };
            window.dispatchEvent(new CustomEvent('lv_auth_resolved', {
                detail: { authenticated: !!authenticated, user: user || null },
            }));
        } catch (e) {}
    }
    window.lvAuthState = function () { return window._lvAuthState; };

    /* ------------------------------------------------------------------
     * BUG-2: persistent-session rehydration.
     * The backend sets an HttpOnly session cookie on login; the SPA stores
     * only a NON-SENSITIVE marker + profile in localStorage. When the browser
     * (or a tab) is closed and reopened, sessionStorage is empty but
     * localStorage survives -- so copy the marker into sessionStorage here,
     * synchronously and before any page's inline auth check runs, so the
     * existing sessionStorage-based UI gates keep working. The real credential
     * is the HttpOnly cookie and is never exposed to / read by JS.
     * ------------------------------------------------------------------ */
    (function _lvRehydrateSession() {
        try {
            // SEC-01: rehydrate the non-secret "signed in" marker into
            // sessionStorage so the existing UI gates keep working after a
            // fresh browser/tab. The marker is NOT a JWT -- the real credential
            // is the HttpOnly cookie -- so it is copied like any marker. The
            // Authorization header is still skipped below when the value is the
            // 'cookie-session' sentinel.
            var locTok = localStorage.getItem('token');
            if (locTok && !sessionStorage.getItem('token')) {
                sessionStorage.setItem('token', locTok);
            }
            var storedUser = localStorage.getItem('user');
            if (storedUser && !sessionStorage.getItem('user')) sessionStorage.setItem('user', storedUser);

            var sessTok = sessionStorage.getItem('token') || localStorage.getItem('token');
            var storedUser = localStorage.getItem('user') || sessionStorage.getItem('user');
            // If the visitor is completely anonymous (no token or user in storage), do not fire /api/auth/me
            if (!sessTok && !storedUser) return;

            var authHdr = {};
            if (sessTok && sessTok !== 'cookie-session') {
                authHdr['Authorization'] = 'Bearer ' + sessTok;
            }
            fetch('/api/auth/me', { headers: authHdr, credentials: 'same-origin' }).then(function (r) {
                if (r.ok) {
                    return r.json().then(function (user) {
                        try {
                            var s = JSON.stringify(user);
                            localStorage.setItem('user', s);
                            sessionStorage.setItem('user', s);
                        } catch (e) {}
                        // Publish the server-confirmed state so the header
                        // (nav.js) and the watchlist agree with the session
                        // instead of guessing from local storage.
                        _lvPublishAuthState(true, user);
                    });
                }
                if (r.status === 401 || r.status === 403) {
                    try {
                        sessionStorage.removeItem('token');
                        sessionStorage.removeItem('user');
                        localStorage.removeItem('token');
                        localStorage.removeItem('user');
                        // Never leave a previous account's watchlist behind for a
                        // visitor the server has just told us is not signed in.
                        localStorage.removeItem('_wl_cache');
                        localStorage.removeItem('_wl_updated');
                    } catch (e) {}
                    _lvPublishAuthState(false, null);
                    var p = (location.pathname.split('/').pop() || '').toLowerCase();
                    var isProtectedPage = /portfolio|profile|watchlist|orders/i.test(p);
                    if (isProtectedPage) window.location.replace('login.html?redirect=' + encodeURIComponent(p));
                }
            }).catch(function () { /* network error: keep optimistic session */ });
        } catch (e) {}
    })();

    /* BUG-2: invalidate the SERVER session before a page clears its local
     * auth state on logout — otherwise the HttpOnly cookie (and its JWT) would
     * survive a "logout" and the session would not truly be terminated.
     * keepalive lets the request outlive the page navigation that follows. */
    window.lvServerLogout = function () {
        try {
            return fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', keepalive: true })
                .catch(function () {});
        } catch (e) {
            return Promise.resolve();
        }
    };

    var STORE_PREFIX = 'lv_pc_';
    var MAX_KEYS = 40; // max number of cached URLs before eviction

    function _key(url, bodyStr) {
        return STORE_PREFIX + (url + (bodyStr || '')).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 120);
    }

    function _read(k) {
        try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; }
    }

    function _write(k, data) {
        try {
            // Evict oldest if too many keys
            var allKeys = Object.keys(localStorage).filter(function (x) { return x.startsWith(STORE_PREFIX); });
            if (allKeys.length >= MAX_KEYS) {
                // Sort by cachedAt and remove the oldest
                var withTs = allKeys.map(function (x) {
                    try { return { k: x, ts: (JSON.parse(localStorage.getItem(x)) || {}).cachedAt || 0 }; } catch (e) { return { k: x, ts: 0 }; }
                }).sort(function (a, b) { return a.ts - b.ts; });
                for (var i = 0; i < Math.ceil(MAX_KEYS * 0.25); i++) {
                    try { localStorage.removeItem(withTs[i].k); } catch (e) {}
                }
            }
            localStorage.setItem(k, JSON.stringify({ data: data, cachedAt: Date.now() }));
        } catch (e) {
            // localStorage full — clear old lv_pc_ keys
            try {
                Object.keys(localStorage)
                    .filter(function (x) { return x.startsWith(STORE_PREFIX); })
                    .forEach(function (x) { localStorage.removeItem(x); });
                localStorage.setItem(k, JSON.stringify({ data: data, cachedAt: Date.now() }));
            } catch (e2) {}
        }
    }

    /**
     * Stale-while-revalidate fetch.
     * @param {string} url
     * @param {object|null} fetchOpts - fetch options (method, headers, body). Pass null for GET.
     * @param {number} ttlMs - how long before cache is considered stale (still shown, bg refresh)
     * @param {function} callback - called with data immediately (from cache) and again when fresh
     * @returns {Promise<any>}
     */
    window.PageCache = {
        fetch: async function (url, fetchOpts, ttlMs, callback) {
            var bodyStr = (fetchOpts && fetchOpts.body) ? String(fetchOpts.body) : '';
            var k = _key(url, bodyStr);
            var entry = _read(k);
            var now = Date.now();
            var isStale = !entry || (now - entry.cachedAt) > ttlMs;
            var isCrossDay = entry && (new Date(entry.cachedAt).toDateString() !== new Date().toDateString());
            var isExpired = !entry || (now - entry.cachedAt > 600000) || isCrossDay;
            // An EMPTY array is not useful cache content: it is almost always a
            // transient/cold "no data yet" response (e.g. ticker news still
            // warming up). Treating it as cached blocked callers (overview.html
            // news) from ever re-fetching for the whole TTL, so the page showed
            // "no recent news" while news.html (direct fetch) showed articles.
            var hasCached = entry && entry.data && (!Array.isArray(entry.data) || entry.data.length > 0);

            // Immediately paint from cache only if recent and same trading day
            if (hasCached && !isExpired && callback) {
                try { callback(entry.data, true /* fromCache */); } catch (e) {}
            }

            // Fetch fresh in background (or foreground if no cache)
            var doFetch = async function () {
                try {
                    var opts = fetchOpts || {};
                    var res = await fetch(url, opts);
                    if (!res.ok) return null;
                    var data = await res.json();
                    // Never persist an empty list -- see the hasCached comment
                    // above. An empty result must be re-fetched next time, not
                    // frozen for the TTL.
                    if (!(Array.isArray(data) && data.length === 0)) _write(k, data);
                    if (callback) {
                        try { callback(data, false /* fresh */); } catch (e) {}
                    }
                    return data;
                } catch (e) { return null; }
            };

            if (!hasCached) {
                // No cache — must wait
                return await doFetch();
            } else if (isStale) {
                // Has stale cache — background refresh
                doFetch();
                return entry.data;
            } else {
                // Fresh cache — no fetch needed
                return entry.data;
            }
        },

        /** Clear all page cache entries */
        clear: function () {
            Object.keys(localStorage)
                .filter(function (x) { return x.startsWith(STORE_PREFIX); })
                .forEach(function (x) { localStorage.removeItem(x); });
        },

        /** Invalidate a specific URL */
        invalidate: function (url, bodyStr) {
            try { localStorage.removeItem(_key(url, bodyStr || '')); } catch (e) {}
        }
    };

    // ─── Navigation Progress Bar ───────────────────────────────────────────────
    // Shows a slim top bar on navigation clicks (makes pages feel instant)
    (function initProgressBar() {
        var bar = document.createElement('div');
        bar.id = 'lv-nav-bar';
        bar.style.cssText = [
            'position:fixed',
            'top:0',
            'left:0',
            'height:2px',
            'width:0%',
            'background:linear-gradient(90deg,#007AFF,#00e5ff)',
            'z-index:99999',
            'transition:width 0.25s ease,opacity 0.3s ease',
            'pointer-events:none',
            'box-shadow:0 0 8px rgba(0,122,255,0.6)',
            'opacity:0',
        ].join(';');
        document.documentElement.appendChild(bar);

        var _timer = null;
        var _started = false;

        function startBar() {
            if (_started) return;
            _started = true;
            bar.style.opacity = '1';
            bar.style.width = '0%';
            bar.style.transition = 'width 0.25s ease,opacity 0.3s ease';
            // Animate to 85% quickly, stall there
            setTimeout(function () { bar.style.width = '70%'; }, 10);
            setTimeout(function () { bar.style.width = '85%'; }, 300);
            _timer = setTimeout(function () { bar.style.width = '95%'; }, 1500);
        }

        function finishBar() {
            clearTimeout(_timer);
            bar.style.transition = 'width 0.15s ease,opacity 0.4s ease 0.1s';
            bar.style.width = '100%';
            setTimeout(function () {
                bar.style.opacity = '0';
                setTimeout(function () { bar.style.width = '0%'; _started = false; }, 400);
            }, 150);
        }

        // Intercept nav clicks — start bar before browser starts loading
        document.addEventListener('click', function (e) {
            var a = e.target.closest('a[href]');
            if (!a) return;
            var href = a.getAttribute('href');
            if (!href || href === '#' || href.startsWith('javascript') || href.startsWith('mailto') || href.startsWith('tel')) return;
            if (a.target === '_blank') return;
            // Only trigger for same-origin .html navigation
            if (href.endsWith('.html') || href.match(/^[^/][^.]*\.html/)) {
                startBar();
            }
        }, true);

        // Finish bar when new page is painted
        window.addEventListener('pageshow', finishBar);
        document.addEventListener('DOMContentLoaded', finishBar);
        window.addEventListener('load', finishBar);

        window._lvNavBarStart = startBar;
        window._lvNavBarFinish = finishBar;
    })();

    // ─── Page Fade-In Animation ────────────────────────────────────────────────
    (function initPageFade() {
        var style = document.createElement('style');
        style.textContent = [
            '@keyframes lv-fade-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}',
            'body.lv-page-ready main,.lv-page-ready .page-content{animation:lv-fade-in 0.22s ease forwards}',
        ].join('');
        document.head.appendChild(style);

        function markReady() {
            document.body.classList.add('lv-page-ready');
            if (window._lvNavBarFinish) window._lvNavBarFinish();
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', markReady);
        } else {
            // Already ready (e.g. bfcache restore)
            requestAnimationFrame(markReady);
        }

        // bfcache restore (back/forward button)
        window.addEventListener('pageshow', function (e) {
            if (e.persisted) {
                // Page restored from bfcache — instant, no reload needed
                document.body.classList.remove('lv-page-ready');
                requestAnimationFrame(function () {
                    document.body.classList.add('lv-page-ready');
                    if (window._lvNavBarFinish) window._lvNavBarFinish();
                });
            }
        });
    })();

})();
