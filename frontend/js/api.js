/* ==========================================================
   LEVERAGE — API client (window.LEVERAGE_API)
   Same-origin fetch wrapper for the FastAPI backend:
   - JSON in/out, query-string builder (null/undefined skipped)
   - timeout (AbortController) + retry with backoff for GET only
   - CSRF double-submit for POST/PUT/PATCH/DELETE (/api/csrf-token)
   - HttpOnly JWT cookie travels automatically (credentials: same-origin)
   - 401 -> 'leverage:unauthorized' event; 429 -> 'leverage:ratelimited'
   - identical in-flight GETs are shared
   ========================================================== */
(function (global) {
  var CFG = global.LEVERAGE_CONFIG || { apiBase: '', requestTimeoutMs: 15000, getRetries: 2 };

  function ApiError(status, detail, path) {
    var e = new Error(typeof detail === 'string' ? detail : (status + ' ' + path));
    e.name = 'ApiError';
    e.status = status;          // 0 = network / timeout / aborted
    e.detail = detail;
    e.path = path;
    return e;
  }

  function qs(params) {
    if (!params) return '';
    var out = [];
    Object.keys(params).forEach(function (k) {
      var v = params[k];
      if (v === null || v === undefined || v === '') return;
      if (Array.isArray(v)) v = v.join(',');
      out.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return out.length ? '?' + out.join('&') : '';
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function emit(name, detail) {
    try { global.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) {}
  }

  /* ---------- CSRF ---------- */
  var csrfToken = null, csrfPromise = null;
  function getCsrf(force) {
    if (csrfToken && !force) return Promise.resolve(csrfToken);
    if (csrfPromise && !force) return csrfPromise;
    csrfPromise = fetch(CFG.apiBase + '/api/csrf-token', { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw ApiError(r.status, 'CSRF token fetch failed', '/api/csrf-token');
        return r.json();
      })
      .then(function (d) { csrfToken = d.csrf_token; csrfPromise = null; return csrfToken; })
      .catch(function (e) { csrfPromise = null; throw e; });
    return csrfPromise;
  }

  /* ---------- core request ---------- */
  function once(method, path, opts) {
    opts = opts || {};
    var url = CFG.apiBase + path + qs(opts.params);
    var ctl = new AbortController();
    var timeout = opts.timeout || CFG.requestTimeoutMs;
    var timer = setTimeout(function () { ctl.abort(); }, timeout);
    if (opts.signal) {
      if (opts.signal.aborted) ctl.abort();
      else opts.signal.addEventListener('abort', function () { ctl.abort(); });
    }
    var isWrite = method !== 'GET' && method !== 'HEAD';

    var prep = isWrite && !opts.noCsrf ? getCsrf(false) : Promise.resolve(null);
    return prep.then(function (token) {
      var headers = { 'Accept': 'application/json' };
      var init = { method: method, headers: headers, credentials: 'same-origin', signal: ctl.signal };
      if (token) headers['X-CSRF-Token'] = token;
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }
      return fetch(url, init);
    }).then(function (res) {
      clearTimeout(timer);
      return res.text().then(function (txt) {
        var data = null;
        if (txt) { try { data = JSON.parse(txt); } catch (e) { data = txt; } }
        if (res.ok) return data;
        var detail = (data && data.detail !== undefined) ? data.detail : (data || res.statusText);
        if (Array.isArray(detail)) {           // FastAPI validation errors -> readable text
          detail = detail.map(function (d) { return (d.loc ? d.loc.slice(1).join('.') + ': ' : '') + d.msg; }).join('; ');
        }
        throw ApiError(res.status, detail, path);
      });
    }, function (err) {
      clearTimeout(timer);
      if (err && err.name === 'ApiError') throw err;
      throw ApiError(0, ctl.signal.aborted ? 'Request timed out' : 'Network error', path);
    });
  }

  var inflight = {};
  function request(method, path, opts) {
    opts = opts || {};
    var isGet = method === 'GET';
    var retries = isGet ? (opts.retries !== undefined ? opts.retries : CFG.getRetries) : 0;
    var key = isGet && !opts.signal ? path + qs(opts.params) : null;
    if (key && inflight[key]) return inflight[key];

    function attempt(n) {
      return once(method, path, opts).catch(function (err) {
        // stale CSRF (cookie rotated / expired): refresh once and replay the write
        if (!isGet && err.status === 403 && !opts._csrfRetried && /csrf/i.test(String(err.detail))) {
          csrfToken = null;
          return getCsrf(true).then(function () {
            return request(method, path, Object.assign({}, opts, { _csrfRetried: true }));
          });
        }
        if (err.status === 401) emit('leverage:unauthorized', { path: path });
        if (err.status === 429) emit('leverage:ratelimited', { path: path });
        var retryable = err.status === 0 || err.status >= 500;      // not 429: an instant retry only adds to the rate limit it hit
        if (isGet && retryable && n < retries && !(opts.signal && opts.signal.aborted)) {
          return sleep(400 * Math.pow(2, n)).then(function () { return attempt(n + 1); });
        }
        throw err;
      });
    }

    var p = attempt(0);
    if (key) {
      inflight[key] = p;
      var clear = function () { delete inflight[key]; };
      p.then(clear, clear);
    }
    return p;
  }

  global.LEVERAGE_API = {
    ApiError: ApiError,
    get:  function (path, params, opts) { return request('GET', path, Object.assign({ params: params }, opts)); },
    post: function (path, body, opts)   { return request('POST', path, Object.assign({ body: body }, opts)); },
    put:  function (path, body, opts)   { return request('PUT', path, Object.assign({ body: body }, opts)); },
    patch: function (path, body, opts)  { return request('PATCH', path, Object.assign({ body: body }, opts)); },
    del:  function (path, params, opts) { return request('DELETE', path, Object.assign({ params: params }, opts)); },
    csrf: getCsrf,
    qs: qs
  };
})(window);
