/* ==========================================================
   LEVERAGE — runtime configuration (loaded before everything)
   useMock = true  -> pages run on js/mock-data.js (hardcoded data)
   useMock = false -> pages talk to the real backend (same origin)
   Switch with  ?mock=0  /  ?mock=1  in any URL; the choice is remembered.
   ========================================================== */
(function (global) {
  var KEY = 'leverage_use_mock';
  var useMock = false;                      // live by default since the cutover (2026-12-11); ?mock=1 still switches to demo data, and an unreachable backend falls back to it

  try {
    var m = /[?&]mock=([01])(?:&|$)/.exec(global.location.search);
    if (m) {
      useMock = m[1] === '1';
      if (global === global.top) global.localStorage.setItem(KEY, m[1]);   // an embedded preview (login background) must not flip the whole app
    } else {
      var saved = global.localStorage.getItem(KEY);
      if (saved === '0') useMock = false;
      else if (saved === '1') useMock = true;
    }
  } catch (e) { /* storage blocked: keep default */ }

  global.LEVERAGE_CONFIG = {
    useMock: useMock,
    // '' = same origin (the backend serves this folder, so cookies + CSRF just work).
    apiBase: '',
    wsPath: '/ws/dashboard',
    userWsPath: '/ws/user',
    requestTimeoutMs: 15000,
    getRetries: 2,                          // GET only; never auto-retry POST/DELETE
    debug: /[?&]debug=1(?:&|$)/.test(global.location.search)
  };
})(window);
