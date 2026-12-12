/* ==========================================================
   LEVERAGE — SHARED UI SHELL & SHADCN COMPONENT CONTROLLERS
   Header, Global Command Search, Back Bar, Popovers, Dialogs,
   Right Sheet Drawer, Tabs, Accordions & Sonner Toasts.
   ========================================================== */
(function (global) {
  var NAV_ITEMS = [
    { id: 'home', label: 'HOME', href: 'index.html', icon: 'home' },
    { id: 'stocks', label: 'STOCKS', href: 'stocks.html', icon: 'candlestick' },
    { id: 'options', label: 'OPTIONS', href: 'options.html', icon: 'layers' },
    { id: 'mf', label: 'MF', href: 'mf.html', icon: 'pie-chart' },
    { id: 'portfolio', label: 'PORTFOLIO', href: 'portfolio.html', icon: 'briefcase' },
    { id: 'news', label: 'NEWS', href: 'news.html', icon: 'newspaper' },
    { id: 'watchlist', label: 'WATCHLIST', href: 'watchlist.html', icon: 'bookmark' }
  ];

  function icon(name, size) {
    return global.LEVERAGE_ICONS ? global.LEVERAGE_ICONS.svg(name, size || 16) : '';
  }

  function fmtNum(n, decimals) {
    if (n === null || n === undefined || isNaN(n)) return '--';
    return Number(n).toLocaleString('en-IN', {
      minimumFractionDigits: decimals !== undefined ? decimals : 2,
      maximumFractionDigits: decimals !== undefined ? decimals : 2
    });
  }

  /* === Page Navigation Progress & Entrance Transitions === */
  function ensureNavBar() {
    var bar = document.getElementById('lvTopProgress');
    if (!bar && document.body) {
      bar = document.createElement('div');
      bar.id = 'lvTopProgress';
      bar.setAttribute('aria-hidden', 'true');
      document.body.appendChild(bar);
    }
    return bar;
  }
  function startNavProgress() {
    document.documentElement.classList.add('lv-leaving');
    var bar = ensureNavBar();
    if (!bar) return;
    bar.classList.remove('is-done');
    void bar.offsetWidth;
    bar.classList.add('is-loading');
  }
  function finishNavProgress() {
    document.documentElement.classList.remove('lv-leaving');
    var bar = document.getElementById('lvTopProgress');
    if (!bar || !bar.classList.contains('is-loading')) return;
    bar.classList.remove('is-loading');
    bar.classList.add('is-done');
  }
  function enterPage() {
    finishNavProgress();
    var m = document.querySelector('main.page-shell');
    if (!m) return;
    m.classList.remove('lv-entering');
    void m.offsetWidth;
    m.classList.add('lv-entering');
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^mailto:|^tel:|^javascript:/i.test(href)) return;
    try {
      var u = new URL(a.href, global.location.href);
      if (u.origin === global.location.origin && (u.pathname !== global.location.pathname || u.search !== global.location.search)) {
        startNavProgress();
      }
    } catch (err) {}
  });
  global.addEventListener('pageshow', function (ev) {
    finishNavProgress();
    if (ev.persisted || !document.getElementById('lvLoading')) enterPage();
  });

  /* === Back Navigation === */
  global.leverageGoBack = function () {
    startNavProgress();
    // Go to the page you actually came from; only fall back to Home when this tab has no earlier page
    if (window.history.length > 1) {
      window.history.back();
    } else {
      window.location.href = 'index.html';
    }
  };

  /* === Sonner-Style Toast === */
  function ensureToastContainer() {
    var c = document.getElementById('uiToastContainer');
    if (!c) {
      c = document.createElement('div');
      c.id = 'uiToastContainer';
      c.className = 'ui-toast-container';
      document.body.appendChild(c);
    }
    return c;
  }

  function toast(title, desc, type, opts) {                            // opts: { onClick, hint } makes the whole toast a link (the X still just dismisses)
    var c = ensureToastContainer();
    var iconName = type === 'error' ? 'alert-triangle' : type === 'info' ? 'info' : 'check-circle-2';
    var iconColor = type === 'error' ? 'var(--market-red)' : type === 'info' ? 'var(--brand-highlight)' : 'var(--market-green)';
    var el = document.createElement('div');
    el.className = 'ui-toast';
    el.innerHTML =
      '<span style="color:' + iconColor + ';margin-top:1px;">' + icon(iconName, 17) + '</span>' +
      '<div style="flex:1;">' +
        '<div class="ui-toast-title">' + title + '</div>' +
        (desc ? '<div class="ui-toast-desc">' + desc + '</div>' : '') +
        (opts && opts.onClick && opts.hint ? '<div class="ui-toast-desc ui-toast-link">' + opts.hint + ' →</div>' : '') +
      '</div>' +
      '<button class="ui-btn ui-btn--ghost ui-btn--icon-sm" aria-label="Dismiss">' + icon('x', 14) + '</button>';
    el.querySelector('button').addEventListener('click', function (e) { e.stopPropagation(); el.remove(); });
    if (opts && opts.onClick) {
      el.classList.add('is-link');
      el.addEventListener('click', function () { el.remove(); opts.onClick(); });
    }
    c.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.remove(); }, opts && opts.onClick ? 7000 : 3800);
  }

  /* === Dialogs (4px Light Blur Backdrop) === */
  function openDialog(id) {
    var bd = document.getElementById(id);
    if (!bd) return;
    bd.setAttribute('data-open', 'true');
  }
  function closeDialog(id) {
    var bd = document.getElementById(id);
    if (!bd) return;
    bd.setAttribute('data-open', 'false');
  }

  /* === Tabs Controller === */
  function initTabs(root) {
    (root || document).querySelectorAll('[data-tabs]').forEach(function (group) {
      var triggers = group.querySelectorAll('[data-tab-target]');
      var panels = group.querySelectorAll('[data-tab-panel]');
      triggers.forEach(function (btn) {
        btn.addEventListener('click', function () {
          var target = btn.getAttribute('data-tab-target');
          triggers.forEach(function (t) {
            var active = t === btn;
            t.classList.toggle('is-active', active);
            t.setAttribute('aria-selected', active ? 'true' : 'false');
          });
          panels.forEach(function (p) {
            p.classList.toggle('is-active', p.getAttribute('data-tab-panel') === target);
          });
        });
      });
    });
  }

  /* === Accordions === */
  function initAccordions(root) {
    (root || document).querySelectorAll('.ui-accordion-trigger').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var item = btn.closest('.ui-accordion-item');
        if (!item) return;
        var open = item.getAttribute('data-open') === 'true';
        item.setAttribute('data-open', open ? 'false' : 'true');
      });
    });
  }

  /* === Input OTP Controller (shadcn/ui input-otp) === */
  function initOTP(root, onComplete) {
    (root || document).querySelectorAll('.ui-otp').forEach(function (otp) {
      var slots = Array.prototype.slice.call(otp.querySelectorAll('.ui-otp-slot'));
      function getValue() { return slots.map(function (s) { return s.value; }).join(''); }
      function setInvalid(flag) {
        slots.forEach(function (s) { s.setAttribute('aria-invalid', flag ? 'true' : 'false'); });
      }
      slots.forEach(function (slot, idx) {
        slot.addEventListener('input', function () {
          setInvalid(false);
          var val = slot.value.replace(/[^0-9a-zA-Z]/g, '');
          if (val.length > 1) {
            for (var k = 0; k < val.length && (idx + k) < slots.length; k++) {
              slots[idx + k].value = val[k];
            }
            var nextIdx = Math.min(idx + val.length, slots.length - 1);
            slots[nextIdx].focus();
          } else {
            slot.value = val;
            if (slot.value && idx < slots.length - 1) slots[idx + 1].focus();
          }
          var full = getValue();
          if (full.length === slots.length && onComplete) onComplete(full, otp, setInvalid);
        });
        slot.addEventListener('keydown', function (e) {
          if (e.key === 'Backspace' && !slot.value && idx > 0) {
            slots[idx - 1].value = '';
            slots[idx - 1].focus();
          } else if (e.key === 'ArrowLeft' && idx > 0) {
            slots[idx - 1].focus();
          } else if (e.key === 'ArrowRight' && idx < slots.length - 1) {
            slots[idx + 1].focus();
          }
        });
        slot.addEventListener('paste', function (e) {
          var txt = (e.clipboardData || window.clipboardData).getData('text').replace(/\s+/g, '');
          if (!txt) return;
          e.preventDefault();
          setInvalid(false);
          for (var i = 0; i < slots.length; i++) slots[i].value = txt[i] || '';
          var focusIdx = Math.min(txt.length, slots.length - 1);
          slots[focusIdx].focus();
          var full = getValue();
          if (full.length === slots.length && onComplete) onComplete(full, otp, setInvalid);
        });
      });
      otp.getOtpValue = getValue;
      otp.setOtpInvalid = setInvalid;
    });
  }

  /* === Auth Modal (login-03 & signup-01 + OTP over 4px Light Blur) === */
  function renderAuthModal() {
    if (document.getElementById('authDialogBackdrop')) return;
    var wrap = document.createElement('div');
    wrap.innerHTML =
      '<div class="ui-dialog-backdrop" id="authDialogBackdrop" data-open="false">' +
        '<div class="ui-dialog" style="width:min(410px,94vw);" role="dialog" aria-modal="true">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
            '<img src="assets/Leverage_Horizontal_White.svg" alt="LEVERAGE" style="height:22px;width:auto;" />' +
            '<button class="ui-btn ui-btn--ghost ui-btn--icon-sm" id="closeAuthDialogBtn" aria-label="Close">' + icon('x', 16) + '</button>' +
          '</div>' +
          '<div id="authViewLogin">' +
            '<div style="text-align:center;margin-bottom:14px;">' +
              '<h3 class="ui-dialog-title">Welcome back</h3>' +
              '<p class="ui-dialog-desc">Login with your Apple or Google account</p>' +
            '</div>' +
            '<div style="display:flex;flex-direction:column;gap:8px;">' +
              '<button type="button" class="ui-btn ui-btn--outline social-auth-btn" style="width:100%;">Login with Apple</button>' +
              '<button type="button" class="ui-btn ui-btn--outline social-auth-btn" style="width:100%;">Login with Google</button>' +
            '</div>' +
            '<div class="ui-auth-divider"><span>Or continue with</span></div>' +
            '<form id="loginForm" style="display:flex;flex-direction:column;gap:12px;">' +
              '<div class="ui-field"><label class="ui-label">Email</label><input class="ui-input" type="email" id="loginEmail" placeholder="m@example.com" autocomplete="email" required /></div>' +
              '<div class="ui-field">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;"><label class="ui-label">Password</label><button type="button" id="authForgotBtn" style="background:none;border:none;color:var(--text-secondary);font-size:11px;cursor:pointer;padding:0;">Forgot your password?</button></div>' +
                '<input class="ui-input" type="password" id="loginPass" placeholder="Password" autocomplete="current-password" required />' +
              '</div>' +
              '<button type="submit" class="ui-btn ui-btn--white" style="width:100%;margin-top:4px;">Login</button>' +
              '<p style="text-align:center;font-size:12px;color:var(--text-secondary);margin:4px 0 0;">Don\'t have an account? <button type="button" id="switchToSignupBtn" style="background:none;border:none;color:var(--text-primary);text-decoration:underline;cursor:pointer;font-size:12px;padding:0;">Sign up</button></p>' +
            '</form>' +
          '</div>' +
          '<div id="authViewSignup" hidden>' +
            '<div style="margin-bottom:14px;">' +
              '<h3 class="ui-dialog-title">Create an account</h3>' +
              '<p class="ui-dialog-desc">Enter your information below to create your account</p>' +
            '</div>' +
            '<form id="signupForm" style="display:flex;flex-direction:column;gap:11px;">' +
              '<div class="ui-field"><label class="ui-label">Full Name</label><input class="ui-input" type="text" id="signupName" placeholder="John Doe" required /></div>' +
              '<div class="ui-field"><label class="ui-label">Email</label><input class="ui-input" type="email" id="signupEmail" placeholder="m@example.com" required /><span style="font-size:11px;color:var(--text-muted);">We\'ll use this to contact you. We will not share your email.</span></div>' +
              '<div class="ui-field"><label class="ui-label">Password</label><input class="ui-input" type="password" id="signupPass" minlength="8" required /><span style="font-size:11px;color:var(--text-muted);">At least 12 characters, with upper and lower case, a number and a symbol.</span></div>' +
              '<div class="ui-field"><label class="ui-label">Confirm Password</label><input class="ui-input" type="password" id="signupConfirm" minlength="8" required /><span style="font-size:11px;color:var(--text-muted);">Please confirm your password.</span></div>' +
              '<button type="submit" class="ui-btn ui-btn--white" style="width:100%;margin-top:2px;">Create Account</button>' +
              '<button type="button" class="ui-btn ui-btn--outline social-auth-btn" style="width:100%;">Sign up with Google</button>' +
              '<p style="text-align:center;font-size:12px;color:var(--text-secondary);margin:4px 0 0;">Already have an account? <button type="button" id="switchToLoginBtn" style="background:none;border:none;color:var(--text-primary);text-decoration:underline;cursor:pointer;font-size:12px;padding:0;">Sign in</button></p>' +
            '</form>' +
          '</div>' +
          '<div id="authViewOtp" hidden>' +
            '<div style="text-align:center;margin-bottom:16px;">' +
              '<h3 class="ui-dialog-title">Verify your email</h3>' +
              '<p class="ui-dialog-desc" id="otpTargetDesc">Enter the 6-digit code sent to your email</p>' +
            '</div>' +
            '<div style="display:flex;justify-content:center;margin:14px 0;">' +
              '<div class="ui-otp" id="modalOtpInput">' +
                '<div class="ui-otp-group"><input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 1" /><input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 2" /><input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 3" /></div>' +
                '<span class="ui-otp-sep">-</span>' +
                '<div class="ui-otp-group"><input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 4" /><input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 5" /><input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 6" /></div>' +
              '</div>' +
            '</div>' +
            '<button type="button" class="ui-btn ui-btn--white" id="verifyModalOtpBtn" style="width:100%;margin-top:8px;">Verify &amp; Continue</button>' +
            '<button type="button" class="ui-btn ui-btn--outline" id="resendModalOtpBtn" style="width:100%;margin-top:6px;">Resend code</button>' +
            '<button type="button" class="ui-btn ui-btn--ghost" id="backFromOtpBtn" style="width:100%;margin-top:6px;">Back to Sign In</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap.firstChild);

    var vLogin = document.getElementById('authViewLogin');
    var vSignup = document.getElementById('authViewSignup');
    var vOtp = document.getElementById('authViewOtp');
    var pendingAuthUser = { name: 'Sohan Chaudhari', email: 'sohan@leveragx.tech' };

    function showAuthView(which) {
      vLogin.hidden = which !== 'login';
      vSignup.hidden = which !== 'signup';
      vOtp.hidden = which !== 'otp';
    }

    initOTP(document.getElementById('authDialogBackdrop'));
    document.getElementById('switchToSignupBtn').addEventListener('click', function () { showAuthView('signup'); });
    document.getElementById('switchToLoginBtn').addEventListener('click', function () { showAuthView('login'); });
    document.getElementById('backFromOtpBtn').addEventListener('click', function () { showAuthView('login'); });
    document.getElementById('authForgotBtn').addEventListener('click', function () {
      var DD = global.LEVERAGE_DATA;
      if (DD && DD.mode === 'live') {                                   // real: the server e-mails a reset link
        var em = document.getElementById('loginEmail').value.trim();
        if (!em) { toast('Enter your email', 'Type your email above, then press "Forgot password".', 'error'); return; }
        DD.auth.forgot(em).then(function () {
          toast('Check your email', 'If that email is registered, a password reset link has been sent.', 'success');
        }, function (e) { toast('Could not send the link', DD.auth.errorText(e), 'error'); });
        return;
      }
      document.getElementById('otpTargetDesc').textContent = 'Enter 6-digit recovery OTP sent to ' + (document.getElementById('loginEmail').value || 'your email');
      showAuthView('otp');
    });

    document.getElementById('closeAuthDialogBtn').addEventListener('click', function () {
      closeDialog('authDialogBackdrop');
      showAuthView('login');
    });
    document.getElementById('authDialogBackdrop').addEventListener('click', function (e) {
      if (e.target.id === 'authDialogBackdrop') { closeDialog('authDialogBackdrop'); showAuthView('login'); }
    });
    document.querySelectorAll('#authDialogBackdrop .social-auth-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        if (global.LEVERAGE_DATA && global.LEVERAGE_DATA.mode === 'live') { toast('Not available yet', 'Social sign-in is not set up. Please use your email and password.', 'info'); return; }
        if (global.LEVERAGE_DATA) global.LEVERAGE_DATA.setUser({ name: 'Sohan Chaudhari', email: 'sohan@leveragx.tech', loggedIn: true });
        closeDialog('authDialogBackdrop');
        updateAuthHeaderUI();
        toast('Signed in', 'Authenticated via social SSO (demo).', 'success');
      });
    });
    document.getElementById('loginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var DD = global.LEVERAGE_DATA;
      var email = document.getElementById('loginEmail').value || 'sohan@leveragx.tech';
      DD.auth.login(email, document.getElementById('loginPass').value).then(function () {
        closeDialog('authDialogBackdrop');
        updateAuthHeaderUI();
        toast('Signed in', 'Welcome back to LEVERAGE Paper Intelligence.', 'success');
      }, function (err) {
        if (err && err.status === 403 && /verify/i.test(String(err.detail))) {     // account exists but the email is not verified yet
          pendingAuthUser = { name: '', email: email };
          document.getElementById('otpTargetDesc').textContent = 'Your email is not verified yet. Enter the 6-digit code we sent to ' + email;
          showAuthView('otp');
          return;
        }
        toast('Could not sign in', DD.auth.errorText(err), 'error');
      });
    });
    document.getElementById('signupForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var p1 = document.getElementById('signupPass').value;
      var p2 = document.getElementById('signupConfirm').value;
      var DD = global.LEVERAGE_DATA;
      if (p1 !== p2) {
        toast('Password Mismatch', 'Confirm password must match password.', 'error');
        return;
      }
      var problem = DD.auth.passwordProblem(p1);
      if (problem) { toast('Weak password', problem, 'error'); return; }
      pendingAuthUser = {
        name: document.getElementById('signupName').value || 'Trader',
        email: document.getElementById('signupEmail').value || 'trader@leveragx.tech'
      };
      DD.auth.register(pendingAuthUser.name, pendingAuthUser.email, p1).then(function () {
        document.getElementById('otpTargetDesc').textContent = 'Enter the 6-digit verification code sent to ' + pendingAuthUser.email;
        showAuthView('otp');
      }, function (err) { toast('Could not create the account', DD.auth.errorText(err), 'error'); });
    });
    document.getElementById('verifyModalOtpBtn').addEventListener('click', function () {
      var otpEl = document.getElementById('modalOtpInput');
      var code = otpEl.getOtpValue ? otpEl.getOtpValue() : '';
      if (code.length < 6) {
        if (otpEl.setOtpInvalid) otpEl.setOtpInvalid(true);
        toast('Invalid OTP', 'Please enter all 6 digits.', 'error');
        return;
      }
      var DD = global.LEVERAGE_DATA;
      DD.auth.verifyEmail({ otp: code }).then(function () {
        if (DD.mode !== 'live') DD.setUser({ name: pendingAuthUser.name, email: pendingAuthUser.email, loggedIn: true });
        closeDialog('authDialogBackdrop');
        showAuthView('login');
        updateAuthHeaderUI();
        toast('Verified & Signed In', 'Your paper trading workspace is ready.', 'success');
      }, function (err) {
        if (otpEl.setOtpInvalid) otpEl.setOtpInvalid(true);
        toast('Verification failed', DD.auth.errorText(err), 'error');
      });
    });
    document.getElementById('resendModalOtpBtn').addEventListener('click', function () {
      var DD = global.LEVERAGE_DATA;
      if (!pendingAuthUser.email) { toast('Enter your email', 'Go back and enter your email first.', 'error'); return; }
      DD.auth.resend(pendingAuthUser.email).then(function () {
        toast('Code sent', 'A new verification code is on its way to ' + pendingAuthUser.email + '.', 'success');
      }, function (err) { toast('Could not resend', DD.auth.errorText(err), 'error'); });
    });
  }

  function updateAuthHeaderUI() {
    var btn = document.getElementById('userProfileBtn');
    if (!btn || !global.LEVERAGE_DATA) return;
    var u = global.LEVERAGE_DATA.getUser();
    var bal = global.LEVERAGE_DATA.getBalance();
    if (u && u.loggedIn) {
      var initials = (u.name || 'SC').split(' ').map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase();
      btn.innerHTML =
        '<span class="ui-mono" style="font-size:12px;color:var(--text-secondary);margin-right:4px;">₹' + fmtNum(bal, 0) + '</span>' +
        '<span class="user-avatar">' + initials + '</span>';
    } else {
      btn.innerHTML = icon('user', 16) + '<span style="font-size:12px;">Sign In</span>';
    }
    // Pages call this after any order/close, so keep the fixed P&L bar in step too.
    renderPnlBar();
  }

  global.addEventListener('leverage:auth', function () { try { updateAuthHeaderUI(); } catch (e) {} });

  /* === Global Command Search === */
  function initGlobalSearch() {
    var root = document.getElementById('globalSearch');
    if (!root || !global.LEVERAGE_DATA) return;
    var input = root.querySelector('.ui-command-input');
    var list = root.querySelector('.ui-command-list');
    var selectedIdx = -1;

    function renderResults(query) {
      var q = (query || '').trim().toLowerCase();
      var items = global.LEVERAGE_DATA.searchAll(q);
      if (!items.length) {
        list.innerHTML = '<div class="ui-command-empty">No matching symbols, indices, or mutual funds.</div>';
        list.hidden = false;
        return;
      }
      var groups = { Index: [], Stock: [], 'Mutual Fund': [] };
      items.forEach(function (it) { (groups[it.kind] || groups.Stock).push(it); });
      var html = '';
      Object.keys(groups).forEach(function (gName) {
        if (!groups[gName].length) return;
        html += '<div class="ui-command-group"><div class="ui-command-heading">' + gName + '</div>';
        groups[gName].forEach(function (it) {
          var cls = it.pct >= 0 ? 'ui-text-green' : 'ui-text-red';
          var sign = it.pct >= 0 ? '+' : '';
          html +=
            '<a class="ui-command-item" href="' + it.href + '">' +
              '<span class="ui-command-main">' + (it.kind === 'Stock' && global.LEVERAGE_DATA.mode === 'live' ? global.LEVERAGE_DATA.logoHtml(it.symbol, 24) : '') +
              '<span><strong>' + it.symbol + '</strong><small>' + it.name + '</small></span></span>' +
              '<span class="ui-mono ' + cls + '" style="font-size:12px;">₹' + fmtNum(it.price) + ' (' + sign + it.pct.toFixed(2) + '%)</span>' +
            '</a>';
        });
        html += '</div>';
      });
      list.innerHTML = html;
      list.hidden = false;
      selectedIdx = -1;
    }

    function syncSearchPlaceholder() {
      input.placeholder = window.innerWidth <= 767 ? 'Search tickers...' : 'Search stocks, indices, mutual funds...';
    }
    syncSearchPlaceholder();
    window.addEventListener('resize', syncSearchPlaceholder);

    input.addEventListener('focus', function () { renderResults(input.value); });
    input.addEventListener('input', function () { renderResults(input.value); });
    input.addEventListener('keydown', function (e) {
      var rows = list.querySelectorAll('.ui-command-item');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        selectedIdx = Math.min(selectedIdx + 1, rows.length - 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        selectedIdx = Math.max(selectedIdx - 1, 0);
      } else if (e.key === 'Enter' && selectedIdx >= 0 && rows[selectedIdx]) {
        e.preventDefault();
        window.location.href = rows[selectedIdx].getAttribute('href');
        return;
      } else if (e.key === 'Escape') {
        closeSearch();
        return;
      } else {
        return;
      }
      rows.forEach(function (r, idx) { r.classList.toggle('is-selected', idx === selectedIdx); });
      if (rows[selectedIdx]) rows[selectedIdx].scrollIntoView({ block: 'nearest' });
    });

    /* Clicking anywhere outside (or Esc) fully dismisses the search: results close, the box loses focus and is emptied,
       so it never lingers in a half-selected state. */
    function closeSearch() {
      list.hidden = true;
      selectedIdx = -1;
      input.value = '';
      input.blur();
    }
    document.addEventListener('pointerdown', function (e) {
      if (!root.contains(e.target) && (!list.hidden || document.activeElement === input)) closeSearch();
    }, true);
    list.addEventListener('mousedown', function (e) { if (e.target.closest('.ui-command-item')) e.stopPropagation(); });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        input.focus({ preventScroll: true });
        renderResults(input.value);
      }
    });
  }

  /* === Ticker Tape Builder === */
  function renderTickerTape() {
    var track = document.getElementById('tickerTapeTrack');
    if (!track || !global.LEVERAGE_DATA) return;
    var items = global.LEVERAGE_DATA.getTapeItems();
    var buildChunk = function () {
      return items.map(function (it) {
        var pos = it.pct >= 0;
        var cls = pos ? 'ui-text-green' : 'ui-text-red';
        var arrow = pos ? '▲' : '▼';
        return (
          '<a class="ticker-tape-item" data-sym="' + it.symbol + '" href="overview.html?ticker=' + encodeURIComponent(it.symbol) + '">' +
            '<span class="ticker-tape-sym">' + it.symbol + '</span>' +
            '<span class="ui-mono tt-price" style="color:var(--text-secondary);">' + fmtNum(it.price) + '</span>' +
            '<span class="ui-mono tt-pct ' + cls + '" style="font-size:11px;">' + arrow + ' ' + (pos ? '+' : '') + it.pct.toFixed(2) + '%</span>' +
          '</a>'
        );
      }).join('');
    };
    // Two identical copies so the right-to-left marquee loops seamlessly (0% -> -50%).
    var chunk = buildChunk();
    track.innerHTML = chunk + chunk;
    tapeKey = items.map(function (it) { return it.symbol; }).join(',');
    if (!tapeHooked && global.LEVERAGE_DATA.onPriceTick) { tapeHooked = true; global.LEVERAGE_DATA.onPriceTick(updateTickerTape); }
  }
  var tapeHooked = false, tapeKey = '';
  /* Live prices move the tape in place (the marquee keeps scrolling); a changed symbol list rebuilds it. */
  function updateTickerTape() {
    var track = document.getElementById('tickerTapeTrack');
    if (!track) return;
    var items = global.LEVERAGE_DATA.getTapeItems();
    if (items.map(function (it) { return it.symbol; }).join(',') !== tapeKey) { renderTickerTape(); return; }
    items.forEach(function (it) {
      var pos = it.pct >= 0, price = fmtNum(it.price), pct = (pos ? '▲ +' : '▼ ') + it.pct.toFixed(2) + '%';
      track.querySelectorAll('.ticker-tape-item[data-sym="' + it.symbol + '"]').forEach(function (a) {
        var p = a.querySelector('.tt-price'), c = a.querySelector('.tt-pct');
        if (p && p.textContent !== price) p.textContent = price;
        if (c && c.textContent !== pct) { c.textContent = pct; c.className = 'ui-mono tt-pct ' + (pos ? 'ui-text-green' : 'ui-text-red'); }
      });
    });
  }

  /* === Reusable Right Slide-Over Sheet Controller === */
  function initRightSheet(options) {
    var sheet = document.getElementById('rightActionSheet');
    if (!sheet) return;
    var triggers = document.querySelectorAll('[data-sheet-trigger]');
    var closeBtn = sheet.querySelector('[data-sheet-close]');
    var activePanel = null;

    function openSheet(panel) {
      activePanel = panel;
      sheet.setAttribute('data-panel', panel);
      sheet.setAttribute('data-open', 'true');
      sheet.setAttribute('aria-hidden', 'false');
      triggers.forEach(function (t) {
        t.setAttribute('aria-expanded', t.getAttribute('data-sheet-trigger') === panel ? 'true' : 'false');
      });
      if (options && options.onPanelChange) options.onPanelChange(panel, sheet);
    }

    function closeSheet() {
      activePanel = null;
      sheet.setAttribute('data-open', 'false');
      sheet.setAttribute('aria-hidden', 'true');
      triggers.forEach(function (t) { t.setAttribute('aria-expanded', 'false'); });
    }

    triggers.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var panel = btn.getAttribute('data-sheet-trigger');
        if (sheet.getAttribute('data-open') === 'true' && activePanel === panel) {
          closeSheet();
        } else {
          openSheet(panel);
        }
      });
    });

    if (closeBtn) closeBtn.addEventListener('click', closeSheet);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sheet.getAttribute('data-open') === 'true') closeSheet();
    });

    return { open: openSheet, close: closeSheet };
  }

  /* === Wheel guard for pinned panels ===
     Over an open slide-over sheet, the pinned side panel, the tool strip, the P&L bar or an open
     dialog, the mouse wheel scrolls only what is under the pointer. If nothing there can scroll
     further, the wheel does nothing instead of moving the page behind it. */
  var GUARD_SEL = '.ui-sheet[data-open="true"], .dash-side, .ui-rail, .pnl-bar, .ch-positions[data-open="true"], .ui-dialog-backdrop[data-open="true"]';
  function canScroll(el, dy) {
    var cs = getComputedStyle(el);
    if (!/(auto|scroll)/.test(cs.overflowY) || el.scrollHeight <= el.clientHeight + 1) return false;
    return dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  }
  document.addEventListener('wheel', function (e) {
    if (e.ctrlKey || !e.target.closest) return;
    var root = e.target.closest(GUARD_SEL);
    if (!root) return;
    for (var el = e.target; el && el !== document.body; el = el.parentElement) {
      if (canScroll(el, e.deltaY)) return;           // something under the pointer can scroll: let it
      if (el === root) break;
    }
    e.preventDefault();
  }, { passive: false });

  /* === Global Shell Mount === */
  function initShell(cfg) {
    cfg = cfg || {};
    var topRoot = document.getElementById('app-shell-top');
    var footerRoot = document.getElementById('app-shell-footer');

    if (topRoot) {
      var navHtml = NAV_ITEMS.map(function (n) {
        var active = n.id === cfg.activeNav ? ' is-active' : '';
        return '<a class="ui-tab-trigger' + active + '" href="' + n.href + '">' + icon(n.icon, 14) + '<span>' + n.label + '</span></a>';
      }).join('<span class="nav-sep" aria-hidden="true"></span>');

      var backBarHtml = '';
      if (cfg.showBack) {
        var crumbNav = '';
        if (cfg.breadcrumbs && cfg.breadcrumbs.length) {
          var crumbs = cfg.breadcrumbs.map(function (c, i, arr) {
            if (i === arr.length - 1) return '<span class="ui-breadcrumb-current">' + c.label + '</span>';
            return '<a href="' + c.href + '">' + c.label + '</a><span class="ui-breadcrumb-sep">/</span>';
          }).join('');
          crumbNav = '<nav class="ui-breadcrumb" aria-label="Breadcrumb">' + crumbs + '</nav>';
        }
        backBarHtml =
          '<div class="page-shell" style="padding-bottom:0;">' +
            '<div class="ui-back-bar">' +
              '<button type="button" class="ui-btn ui-btn--outline ui-btn--sm" onclick="leverageGoBack()">' +
                icon('arrow-left', 14) + '<span>Back</span>' +
              '</button>' +
              crumbNav +
            '</div>' +
          '</div>';
      }

      topRoot.innerHTML =
        '<header class="global-header">' +
          '<div class="global-header-inner">' +
            '<a class="brand-link" href="index.html" aria-label="LEVERAGE Home">' +
              '<img class="brand-logo-desktop" src="assets/Leverage_Horizontal_White.svg" alt="LEVERAGE" />' +
              '<img class="brand-logo-mobile" src="assets/Leverage_Icon_White.svg" alt="LEVERAGE" />' +
            '</a>' +
            '<div class="header-search-slot">' +
              '<div class="ui-command" id="globalSearch">' +
                '<div class="ui-command-input-wrap">' +
                  '<span style="color:var(--text-muted);display:inline-flex;">' + icon('search', 16) + '</span>' +
                  '<input type="text" class="ui-command-input" placeholder="Search stocks, indices, mutual funds..." autocomplete="off" />' +
                  '<kbd class="ui-kbd">Ctrl K</kbd>' +
                '</div>' +
                '<div class="ui-command-list ui-scroll" hidden></div>' +
              '</div>' +
            '</div>' +
            '<div class="header-actions">' +
              '<span class="market-status-pill" id="marketStatusPill" data-state="open" role="status" aria-live="polite">' +
                '<span class="market-status-dot" aria-hidden="true"></span>' +
                '<span id="marketStatusText">NSE LIVE</span>' +
                '<span class="market-status-time ui-mono" id="marketStatusTime" aria-hidden="true"></span>' +
              '</span>' +
              '<div class="ui-popover-wrap">' +
                '<button class="ui-btn ui-btn--ghost ui-btn--icon" id="bellBtn" aria-label="Notifications" style="position:relative;">' +
                  icon('bell', 18) + '<span class="bell-dot" id="bellDot"></span>' +
                '</button>' +
                '<div class="ui-popover" id="bellPopover" data-open="false">' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
                    '<strong style="font-size:13px;">Notifications</strong>' +
                    '<button class="ui-btn ui-btn--ghost ui-btn--sm" id="markReadBtn" style="font-size:11px;">Mark read</button>' +
                  '</div>' +
                  '<div id="bellList" style="display:flex;flex-direction:column;gap:8px;font-size:12px;"></div>' +
                '</div>' +
              '</div>' +
              '<div class="ui-popover-wrap">' +
                '<button class="ui-btn ui-btn--secondary ui-btn--sm" id="userProfileBtn" aria-label="Account"></button>' +
                '<div class="ui-popover ui-dropdown" id="userPopover" data-open="false">' +
                  '<div style="padding:8px 10px;border-bottom:1px solid var(--border-default);margin-bottom:4px;">' +
                    '<div style="font-weight:600;font-size:13px;" id="userMenuName">Sohan Chaudhari</div>' +
                    '<div style="font-size:11px;color:var(--text-muted);" id="userMenuEmail">sohan@leveragx.tech</div>' +
                  '</div>' +
                  '<a class="ui-dropdown-item" href="portfolio.html">Portfolio &amp; Positions</a>' +
                  '<a class="ui-dropdown-item" href="options.html">Options Analytics</a>' +
                  '<a class="ui-dropdown-item" href="mf.html">Mutual Fund Insights</a>' +
                  '<a class="ui-dropdown-item" href="login.html">Login Page (Full View)</a>' +
                  '<a class="ui-dropdown-item" href="register.html">Sign Up Page (Full View)</a>' +
                  '<button class="ui-dropdown-item" id="openAuthModalFromMenu">Auth Modal (Blur Overlay)</button>' +
                  '<button class="ui-dropdown-item ui-text-red" id="logoutBtn">' + '<span>Sign Out</span>' + icon('log-out', 14) + '</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</header>' +
        '<div class="ticker-tape-bar" aria-label="Market Ticker Tape">' +
          '<div class="ticker-tape-track" id="tickerTapeTrack"></div>' +
        '</div>' +
        '<nav class="primary-nav-bar" aria-label="Primary Navigation">' +
          '<div class="primary-nav-inner">' +
            '<div class="ui-tabs-list ui-tabs-list--line">' + navHtml + '</div>' +
          '</div>' +
        '</nav>' +
        backBarHtml;
    }

    if (footerRoot) {
      footerRoot.innerHTML =
        '<div class="page-shell" style="padding-top:0;">' +
          '<footer class="ui-footer">' +
            '<div class="ui-footer-inner">' +
              '<span><strong>LEVERAGE</strong> &mdash; Institutional Stock Market Intelligence Platform</span>' +
              '<nav class="ui-footer-links">' +
                '<a href="index.html">Dashboard</a>' +
                '<a href="stocks.html">Stocks</a>' +
                '<a href="options.html">Options</a>' +
                '<a href="mf.html">Mutual Funds</a>' +
                '<a href="portfolio.html">Portfolio</a>' +
                '<a href="news.html">News</a>' +
                '<a href="watchlist.html">Watchlist</a>' +
              '</nav>' +
              '<span>Simulated Paper Data &middot; Not SEBI Registered Investment Advice</span>' +
            '</div>' +
          '</footer>' +
        '</div>';
    }

    renderAuthModal();
    renderRail();
    bindAlertToasts();
    initMarketStatus();
    initPageChrome(cfg);
    initPnlBar(cfg);
    updateAuthHeaderUI();
    renderTickerTape();
    initGlobalSearch();
    initTabs(document);
    initAccordions(document);

    // Popovers (Bell + User)
    var bellBtn = document.getElementById('bellBtn');
    var bellPop = document.getElementById('bellPopover');
    var userBtn = document.getElementById('userProfileBtn');
    var userPop = document.getElementById('userPopover');

    if (bellBtn && bellPop) {
      bellBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var open = bellPop.getAttribute('data-open') === 'true';
        bellPop.setAttribute('data-open', open ? 'false' : 'true');
        if (userPop) userPop.setAttribute('data-open', 'false');
      });
    }
    var markRead = document.getElementById('markReadBtn');
    if (markRead) {
      markRead.addEventListener('click', function () {
        if (global.LEVERAGE_DATA && global.LEVERAGE_DATA.markAlertsRead) global.LEVERAGE_DATA.markAlertsRead();   // hides the dot (renderBell runs on the change)
        toast('Notifications cleared', 'All alerts marked as read.', 'info');
      });
    }
    renderBell();
    global.addEventListener('leverage:alerts', renderBell);

    if (userBtn && userPop) {
      userBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var u = global.LEVERAGE_DATA ? global.LEVERAGE_DATA.getUser() : { loggedIn: true };
        if (!u || !u.loggedIn) {
          openDialog('authDialogBackdrop');
          return;
        }
        document.getElementById('userMenuName').textContent = u.name;
        document.getElementById('userMenuEmail').textContent = u.email;
        var open = userPop.getAttribute('data-open') === 'true';
        userPop.setAttribute('data-open', open ? 'false' : 'true');
        if (bellPop) bellPop.setAttribute('data-open', 'false');
      });
    }

    var openAuthFromMenu = document.getElementById('openAuthModalFromMenu');
    if (openAuthFromMenu) {
      openAuthFromMenu.addEventListener('click', function () {
        if (userPop) userPop.setAttribute('data-open', 'false');
        openDialog('authDialogBackdrop');
      });
    }

    var logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', function () {
        if (userPop) userPop.setAttribute('data-open', 'false');
        global.LEVERAGE_DATA.auth.logout().then(function () {
          updateAuthHeaderUI();
          toast('Signed out', 'Click Sign In anytime to unlock your workspace.', 'info');
        });
      });
    }

    document.addEventListener('click', function (e) {
      if (bellPop && !bellPop.contains(e.target) && e.target !== bellBtn) bellPop.setAttribute('data-open', 'false');
      if (userPop && !userPop.contains(e.target) && e.target !== userBtn) userPop.setAttribute('data-open', 'false');
    });

    if (global.LEVERAGE_ICONS) global.LEVERAGE_ICONS.hydrate(document);
  }

  /* === Right tool strip: one source of truth for its buttons ===
     Pages only include an empty <aside class="ui-rail">; the buttons are built here so
     every page shows the same tools in the same order.
       top group    : Calendar, Alerts          (market information)
       bottom group : Paper Trade, Option Chain (trading)                              */
  var RAIL_TOOLS = {
    top: [
      { panel: 'calendar', label: 'Calendar', icon: 'calendar' },
      { panel: 'alerts', label: 'Alerts', icon: 'alarm-clock' }
    ],
    bottom: [
      { panel: 'trade', label: 'Paper Trade', icon: 'arrow-left-right' },
      { panel: 'option-chain', label: 'Option Chain', icon: 'layers' }
    ]
  };
  function renderRail() {
    var rail = document.querySelector('.ui-rail');
    if (!rail || rail.children.length) return;
    rail.setAttribute('aria-label', 'Quick tools');
    function group(list) {
      return '<div class="ui-rail-group">' + list.map(function (t) {
        return '<button type="button" class="ui-rail-btn" data-sheet-trigger="' + t.panel + '" data-tooltip-left="' + t.label + '" aria-label="' + t.label + '" aria-expanded="false" aria-controls="rightActionSheet">' + icon(t.icon, 18) + '</button>';
      }).join('') + '</div>';
    }
    var top = group(RAIL_TOOLS.top);
    if (document.body.hasAttribute('data-rail-watchlist')) {
      // Chart page: one button shows / hides the Watchlist + Top Movers panel
      top = top.replace('<div class="ui-rail-group">', '<div class="ui-rail-group"><button type="button" class="ui-rail-btn" data-rail-watchlist data-tooltip-left="Watchlist and Top Movers" data-tooltip-wrap aria-label="Watchlist and Top Movers" aria-pressed="false">' + icon('panel-right', 18) + '</button>');
    }
    rail.innerHTML = top + group(RAIL_TOOLS.bottom);
  }

  /* Price alerts fire from the data layer; show them as a toast on every page. */
  var alertToastBound = false;
  function bindAlertToasts() {
    var D = global.LEVERAGE_DATA;
    if (alertToastBound || !D || !D.onAlert) return;
    alertToastBound = true;
    D.onAlert(function (rec) {
      var u = D.isIndex && D.isIndex(rec.symbol) ? '' : '₹';                  // index levels are points, not rupees
      toast('Price alert', rec.symbol + ' crossed ' + (rec.op === 'above' ? 'above ' : 'below ') + u + fmtNum(rec.price) + ' · now ' + u + fmtNum(rec.hit), 'info');
      document.dispatchEvent(new CustomEvent('leverage:alert-fired', { detail: rec }));
    });
  }

  /* The bell lists the signed-in user's own triggered price alerts (nothing until one fires); the dot shows while some are unread. */
  function renderBell() {
    var D = global.LEVERAGE_DATA, list = document.getElementById('bellList'), dot = document.getElementById('bellDot');
    if (!list || !D || !D.getAlertHistory) return;
    var hist = D.getAlertHistory().slice(0, 6);
    list.innerHTML = hist.length ? hist.map(function (h) {
      var u = D.isIndex && D.isIndex(h.symbol) ? '' : '₹';
      return '<div class="ui-alert ui-alert--success" style="padding:8px 10px;"><span class="ui-alert-icon">' + icon('check-circle-2', 15) + '</span><div>' +
        '<div class="ui-alert-title">' + escText(h.symbol) + ' crossed ' + (h.op === 'above' ? 'above ' : 'below ') + u + fmtNum(h.price) + '</div>' +
        '<div class="ui-alert-desc">Hit ' + u + fmtNum(h.hit) + ' · ' + escText(D.fmtStamp ? D.fmtStamp(h.triggeredTs, h.triggeredAt) : (h.triggeredAt || '')) + '</div></div></div>';
    }).join('') : '<div class="ui-empty" style="padding:14px 4px;"><p>No notifications yet. Price alerts you set show up here when they trigger.</p></div>';
    if (dot) dot.style.display = D.alertsUnread && D.alertsUnread() ? '' : 'none';
  }
  function escText(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* === Scroll chrome: right strip edge + floating nav pill ===
     1. Right tool strip: starts on the line under the ticker tape, which is
        pinned under the header, so the strip never covers the running tape.
     2. Nav pill: once the nav tab row has scrolled out of view, a floating
        glass pill with the same links appears under the pinned header. */
  var NAV_PILL_LABELS = { home: 'Home', stocks: 'Stocks', options: 'Options', mf: 'MF', portfolio: 'Portfolio', news: 'News', watchlist: 'Watchlist' };

  function buildNavPill(activeId) {
    var pill = document.createElement('nav');
    pill.className = 'nav-pill';
    pill.id = 'navPill';
    pill.setAttribute('aria-label', 'Quick navigation');
    pill.setAttribute('data-visible', 'false');
    pill.innerHTML = NAV_ITEMS.map(function (n) {
      var on = n.id === activeId;
      return '<a class="nav-pill-item' + (on ? ' is-active' : '') + '" href="' + n.href + '"' + (on ? ' aria-current="page"' : '') + ' tabindex="-1">' +
        (NAV_PILL_LABELS[n.id] || n.label) + '</a>';
    }).join('');
    document.body.appendChild(pill);
    return pill;
  }

  function initPageChrome(cfg) {
    var header = document.querySelector('.global-header');
    if (!header) return;
    var tape = document.querySelector('.ticker-tape-bar');
    var nav = document.querySelector('.primary-nav-bar');
    var pill = buildNavPill((cfg || {}).activeNav);
    var queued = false;

    function sync() {
      queued = false;
      var headerBottom = header.getBoundingClientRect().bottom;
      // The ticker tape is pinned under the header, so the pinned stack ends at the tape's bottom line.
      var stackBottom = tape ? Math.max(headerBottom, tape.getBoundingClientRect().bottom) : headerBottom;
      var navBottom = nav ? nav.getBoundingClientRect().bottom : stackBottom;

      // 1. right strip top edge: always the line under the (pinned) ticker tape
      document.documentElement.style.setProperty('--rail-top', Math.max(0, Math.round(stackBottom)) + 'px');

      // 1b. dashboard side panel top: 8px under the Home / Market line while that row is
      //     visible, then 12px under the pinned ticker tape once the row has scrolled away.
      //     It glides up in step with the row for the first moment of scrolling, then stays put.
      document.documentElement.style.setProperty('--panel-top', Math.round(Math.max(stackBottom + 12, navBottom + 8)) + 'px');

      // 2. nav pill: visible once the nav row is hidden behind the pinned header + tape
      var show = !!nav && navBottom <= stackBottom + 1;
      var was = pill.getAttribute('data-visible') === 'true';
      if (show !== was) {
        pill.setAttribute('data-visible', show ? 'true' : 'false');
        pill.querySelectorAll('a').forEach(function (a) { a.tabIndex = show ? 0 : -1; });
      }
      pill.style.top = Math.round(stackBottom + 10) + 'px';
    }
    function queue() { if (!queued) { queued = true; requestAnimationFrame(sync); } }
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    window.addEventListener('load', queue);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(queue);
    sync();
  }

  /* === Header market status (A1): NSE LIVE / MARKET CLOSED + IST clock === */
  function renderMarketStatus() {
    var D = global.LEVERAGE_DATA;
    var pill = document.getElementById('marketStatusPill');
    if (!pill || !D || !D.getMarketStatus) return;
    var st = D.getMarketStatus();
    var synced = !!(D.clock && D.clock.synced());
    /* runs every second: only touch the DOM when something actually changed (the text, tooltip and live-region stay quiet) */
    var key = (st.open ? 'open' : 'closed') + (synced ? '|srv' : '|dev');
    if (pill.getAttribute('data-key') !== key) {
      pill.setAttribute('data-key', key);
      pill.setAttribute('data-state', st.open ? 'open' : 'closed');
      pill.title = (st.open ? 'NSE cash market open (09:15–15:30 IST)' : 'NSE cash market closed · opens 09:15 IST on weekdays') +
        ' · clock: ' + (synced ? 'LEVERAGE server time' : 'this device');
      document.getElementById('marketStatusText').textContent = st.open ? 'NSE LIVE' : 'MARKET CLOSED';
    }
    var t = (st.timeSec || st.time) + ' IST', el = document.getElementById('marketStatusTime');
    if (el.textContent !== t) el.textContent = t;
  }
  /* The header clock: HH:MM:SS IST, always running. Each tick re-reads the real time (never counts its own ticks), so a throttled
     or frozen tab, a sleeping laptop or a stopped-and-restarted backend can not leave it behind; it re-aligns on its own. */
  function initMarketStatus() {
    var timer = null;
    function schedule() {
      clearTimeout(timer);
      if (document.hidden) return;                                     // nothing to see: the first tick after the tab returns repaints at once
      var D = global.LEVERAGE_DATA, ms = D && D.clock ? D.clock.now() : Date.now();
      timer = setTimeout(tick, 1000 - (ms % 1000) + 8);                // land just after the second turns over
    }
    function tick() { renderMarketStatus(); schedule(); }
    document.addEventListener('visibilitychange', tick);
    global.addEventListener('pageshow', tick);                         // back from the back/forward cache
    global.addEventListener('leverage:clock', tick);                   // the offset to the server was (re)measured
    tick();
  }

  /* === Global Unrealized P&L Bar (fixed to the bottom of every shell page) ===
     Page content scrolls underneath it. "Positions" opens a drop-up list
     with Close actions; closing asks for confirmation first. */
  var pnlPendingCloseId = null;

  function renderPnlBar() {
    var D = global.LEVERAGE_DATA;
    var bar = document.getElementById('globalPnlBar');
    if (!bar || !D) return;
    var total = D.getTotalUnrealizedPnl();
    var positions = D.getPositions();
    var up = total >= 0;

    var valEl = document.getElementById('globalPnlValue');
    valEl.textContent = (up ? '+₹' : '-₹') + fmtNum(Math.abs(total));
    valEl.className = 'ui-mono pnl-value ' + (positions.length ? (up ? 'ui-text-green' : 'ui-text-red') : '');
    document.getElementById('globalPnlCount').innerHTML =
      '<span class="num">' + positions.length + '</span>' + (positions.length === 1 ? ' open position' : ' open positions') +
      (D.getPendingOrders && D.getPendingOrders().length ? ' · <span class="num">' + D.getPendingOrders().length + '</span> pending' : '');

    var list = document.getElementById('globalPnlList');
    fillPositionsList(list, positions);
    /* pages with their own positions panel (the chart page) mirror the same table + figures */
    document.querySelectorAll('[data-pnl-mirror]').forEach(function (el) { fillPositionsList(el, positions); });
    document.querySelectorAll('[data-pnl-mirror-value]').forEach(function (el) {
      el.textContent = (up ? '+₹' : '-₹') + fmtNum(Math.abs(total));
      el.className = 'ui-mono pnl-value ' + (positions.length ? (up ? 'ui-text-green' : 'ui-text-red') : '');
    });
    document.querySelectorAll('[data-pnl-mirror-count]').forEach(function (el) { el.textContent = String(positions.length); });
    refreshEditLevels();
  }

  /* Pending limit orders (waiting for their price, funds reserved): a table with Cancel, shown with the open positions.
     pendingOrdersHtml() returns '' when there are none; wirePendingCancel(root) makes its Cancel buttons work. */
  function pendingOrdersHtml(D) {
    var list = D && D.getPendingOrders ? D.getPendingOrders() : [];
    if (!list.length) return '';
    return '<div class="pnl-pending">' +
      '<div class="pnl-pending-title">Pending orders <span class="num">' + list.length + '</span>' +
        '<span class="pnl-pending-note">waiting for their price · funds reserved · expire 15:30 IST</span></div>' +
      '<div class="ui-table-wrap ui-scroll pnl-positions-scroll"><table class="ui-table"><thead><tr>' +
        '<th>Symbol</th><th>Side</th><th class="is-num">Qty</th><th class="is-num">Limit</th><th class="is-num">Now</th><th class="is-num">To go</th><th class="is-num">Reserved</th>' +
        '<th style="text-align:right;"><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
      list.map(function (o) {
        var i = D.findInstrument ? D.findInstrument(o.symbol) : null, now = i && i.price > 0 ? i.price : 0;
        var dist = now ? (o.limit - now) / now * 100 : null;
        return '<tr><td><a href="overview.html?ticker=' + encodeURIComponent(o.symbol) + '"><strong>' + o.symbol + '</strong></a></td>' +
          '<td><span class="ui-signal" data-tone="' + (o.side === 'LONG' ? 'up' : 'down') + '">' + (o.side === 'LONG' ? 'Buy' : 'Sell') + ' limit</span></td>' +
          '<td class="is-num">' + o.qty + '</td><td class="is-num">₹' + fmtNum(o.limit) + '</td>' +
          '<td class="is-num">' + (now ? '₹' + fmtNum(now) : '—') + '</td>' +
          '<td class="is-num">' + (dist == null ? '—' : (dist >= 0 ? '+' : '') + dist.toFixed(2) + '%') + '</td>' +
          '<td class="is-num">₹' + fmtNum(o.reserved) + '</td>' +
          '<td class="pnl-actions"><button type="button" class="ui-btn ui-btn--outline ui-btn--sm" data-pnl-cancel-order="' + o.id + '" aria-label="Cancel the limit order for ' + o.symbol + '">Cancel</button></td></tr>';
      }).join('') + '</tbody></table></div></div>';
  }
  function wirePendingCancel(root) {
    var D = global.LEVERAGE_DATA;
    if (!root || !D || !D.orders || !D.orders.cancel) return;
    root.querySelectorAll('[data-pnl-cancel-order]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        btn.disabled = true;                                           // one click = one cancel
        D.orders.cancel(btn.getAttribute('data-pnl-cancel-order')).then(function (res) {
          if (res.ok) toast('Limit order cancelled', '₹' + fmtNum(res.refunded) + ' returned to your balance', 'success');
          else if (res.gone) toast('Order no longer pending', res.error, 'info');
          else { toast('Could not cancel the order', res.error, 'error'); btn.disabled = false; }
          renderPnlBar(); updateAuthHeaderUI();
        });
      });
    });
  }

  var pnlTab = 'open';                                               // 'open' | 'pending'
  function wirePnlTabs(root) {
    root.querySelectorAll('[data-pnl-tab]').forEach(function (b) {
      b.addEventListener('click', function () { pnlTab = b.getAttribute('data-pnl-tab'); renderPnlBar(); });
    });
  }
  /* Bring the user to their positions / pending orders: the Portfolio tab, the chart's positions panel, or the bottom drop-up. */
  function showPositions(tab) {
    pnlTab = tab === 'pending' ? 'pending' : 'open';
    var sheetClose = document.querySelector('.ui-sheet[data-open="true"] [aria-label="Close"]');   // a slide-over (Trade panel) would cover the list
    if (sheetClose) sheetClose.click();
    var pfTab = document.querySelector('[data-tab-target="' + pnlTab + '"]');
    if (pfTab && document.getElementById('pfOpenWrap')) { pfTab.click(); renderPnlBar(); return; }   // Portfolio page: real tabs
    renderPnlBar();
    // after the current click has finished: the page's click-outside handlers would otherwise close what we open here
    setTimeout(function () {
      var ch = document.getElementById('chPositions');
      if (ch) { if (ch.getAttribute('data-open') !== 'true') { var cb = document.getElementById('chPosBtn'); if (cb) cb.click(); } return; }
      setPnlDropup(true);
    }, 0);
  }

  /* Fills one container with the positions table (or the empty state) and wires Edit SL/TP + Close. */
  function fillPositionsList(list, positions) {
    var D = global.LEVERAGE_DATA;
    if (!list || !D) return;
    /* live mode: switch between Open positions and Pending (limit) orders; the choice is shared by every list on the page */
    var live = D.mode === 'live', pend = D.getPendingOrders ? D.getPendingOrders() : [];
    var tab = live && pnlTab === 'pending' ? 'pending' : 'open';
    var tabsHtml = live
      ? '<div class="ui-segment pnl-tabs" role="tablist" aria-label="Positions or pending orders">' +
          '<button type="button" role="tab" class="ui-segment-btn' + (tab === 'open' ? ' is-on' : '') + '" aria-selected="' + (tab === 'open') + '" data-pnl-tab="open">Open <span class="num">' + positions.length + '</span></button>' +
          '<button type="button" role="tab" class="ui-segment-btn' + (tab === 'pending' ? ' is-on' : '') + '" aria-selected="' + (tab === 'pending') + '" data-pnl-tab="pending">Pending <span class="num">' + pend.length + '</span></button>' +
        '</div>'
      : '';
    if (tab === 'pending') {
      list.innerHTML = tabsHtml + (pend.length ? pendingOrdersHtml(D) : '<div class="pnl-empty"><span>No pending limit orders</span></div>');
      wirePnlTabs(list);
      wirePendingCancel(list);
      return;
    }
    if (!positions.length) {
      list.innerHTML = tabsHtml +
        '<div class="pnl-empty">' +
          '<span>No active paper trades</span>' +
          '<button type="button" class="ui-btn ui-btn--outline ui-btn--sm pnl-empty-trade-btn">' +
            'Open trade panel' + icon('arrow-right', 14) +
          '</button>' +
        '</div>';
      wirePnlTabs(list);
      list.querySelector('.pnl-empty-trade-btn').addEventListener('click', function () {
        setPnlDropup(false);
        // Use this page's Quick Trade sheet when it has one; otherwise go to the chart's trade panel.
        var trigger = document.querySelector('[data-sheet-trigger="trade"]:not(.pnl-bar *)') ||
                      document.querySelector('[data-sheet-trigger="trade"]');
        if (trigger) trigger.click();
        else window.location.href = 'chart.html';
      });
      return;
    }
    list.innerHTML = tabsHtml +
      '<div class="ui-table-wrap ui-scroll pnl-positions-scroll">' +
        '<table class="ui-table">' +
          '<thead><tr><th>Symbol</th><th>Side</th><th class="is-num">Qty</th><th class="is-num">Entry</th><th class="is-num">CMP</th><th class="is-num">SL / TP</th><th class="is-num">P&amp;L</th><th style="text-align:right;"><span class="sr-only">Actions</span></th></tr></thead>' +
          '<tbody>' +
          positions.map(function (p) {
            var info = D.getPositionPnl(p);
            var pUp = info.pnl >= 0;
            return (
              '<tr>' +
                '<td><a href="overview.html?ticker=' + encodeURIComponent(p.symbol) + '"><strong>' + p.symbol + '</strong></a></td>' +
                '<td><span class="ui-signal" data-tone="' + (p.side === 'LONG' ? 'up' : 'down') + '">' + (p.side === 'LONG' ? 'Long' : 'Short') + '</span></td>' +
                '<td class="is-num">' + p.qty + '</td>' +
                '<td class="is-num">₹' + fmtNum(p.entry) + '</td>' +
                '<td class="is-num">₹' + fmtNum(info.cmp) + '</td>' +
                '<td class="is-num pnl-sltp">' +
                  '<span class="ui-text-red">' + (p.sl ? fmtNum(p.sl) : '—') + '</span>' +
                  '<span class="pnl-sltp-sep">/</span>' +
                  '<span class="ui-text-green">' + (p.tp ? fmtNum(p.tp) : '—') + '</span>' +
                '</td>' +
                '<td class="is-num ' + (pUp ? 'ui-text-green' : 'ui-text-red') + '">' + (pUp ? '+₹' : '-₹') + fmtNum(Math.abs(info.pnl)) + '</td>' +
                '<td class="pnl-actions">' +
                  '<button type="button" class="ui-btn ui-btn--outline ui-btn--sm" data-pnl-edit="' + p.id + '" aria-label="Edit stop-loss and target for ' + p.symbol + '">Edit SL/TP</button>' +
                  '<button type="button" class="ui-btn ui-btn--outline ui-btn--sm" data-pnl-close="' + p.id + '">Close</button>' +
                '</td>' +
              '</tr>'
            );
          }).join('') +
          '</tbody>' +
        '</table>' +
      '</div>';
    wirePnlTabs(list);

    list.querySelectorAll('[data-pnl-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () { openEditLevels(btn.getAttribute('data-pnl-edit')); });
    });
    list.querySelectorAll('[data-pnl-close]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        pnlPendingCloseId = btn.getAttribute('data-pnl-close');
        var pos = D.getPositions().find(function (x) { return x.id === pnlPendingCloseId; });
        document.getElementById('globalPnlCloseDesc').textContent = pos
          ? 'Exit ' + pos.qty + ' qty of ' + pos.symbol + ' (' + pos.side + ') at the current simulated price.'
          : 'Confirm position exit.';
        openDialog('globalPnlCloseBackdrop');
      });
    });
  }

  /* A2: Edit SL/TP dialog */
  var pnlEditId = null, pnlEditBase = { SL: '', TP: '' };
  /* While the dialog is open the CMP moves with the market, and each level shows how far it is from it. */
  function refreshEditLevels() {
    if (!pnlEditId) return;
    var D = global.LEVERAGE_DATA;
    var pos = D.getPositions().find(function (x) { return x.id === pnlEditId; });
    if (!pos) return;
    var cmp = D.getPositionPnl(pos).cmp;
    var c = document.getElementById('pnlEditCmp');
    if (c) c.textContent = '₹' + fmtNum(cmp);
    ['SL', 'TP'].forEach(function (k) {
      var v = parseFloat(document.getElementById('pnlEdit' + k).value), h = document.getElementById('pnlEditHint' + k);
      var d = isFinite(v) && cmp > 0 ? (v - cmp) / cmp * 100 : null;
      h.textContent = pnlEditBase[k] + (d == null ? '' : ' \u00b7 ' + (d >= 0 ? '+' : '') + d.toFixed(2) + '% from CMP');
    });
  }
  document.addEventListener('input', function (e) {
    if (e.target && (e.target.id === 'pnlEditSL' || e.target.id === 'pnlEditTP')) refreshEditLevels();
  });
  function openEditLevels(posId) {
    var D = global.LEVERAGE_DATA;
    var pos = D.getPositions().find(function (x) { return x.id === posId; });
    if (!pos) return;
    pnlEditId = posId;
    var cmp = D.getPositionPnl(pos).cmp;
    document.getElementById('pnlEditDesc').innerHTML =
      pos.symbol + ' · ' + (pos.side === 'LONG' ? 'Long' : 'Short') + ' · <span class="num">' + pos.qty + '</span> qty · CMP <span class="num" id="pnlEditCmp">₹' + fmtNum(cmp) + '</span>';
    document.getElementById('pnlEditSL').value = pos.sl != null ? pos.sl : '';
    document.getElementById('pnlEditTP').value = pos.tp != null ? pos.tp : '';
    var liveMode = D.mode === 'live';                                 // the server checks levels against the ENTRY price and allows 3 edits each
    document.getElementById('pnlEditHintSL').textContent = (pos.side === 'LONG' ? 'Below ' : 'Above ') + (liveMode ? 'entry' : 'CMP') + (liveMode ? ' \u00b7 ' + (3 - (pos.slEdits || 0)) + ' edit(s) left' : '');
    document.getElementById('pnlEditHintTP').textContent = (pos.side === 'LONG' ? 'Above ' : 'Below ') + (liveMode ? 'entry' : 'CMP') + (liveMode ? ' \u00b7 ' + (3 - (pos.tpEdits || 0)) + ' edit(s) left' : '');
    pnlEditBase = { SL: document.getElementById('pnlEditHintSL').textContent, TP: document.getElementById('pnlEditHintTP').textContent };
    refreshEditLevels();
    var err = document.getElementById('pnlEditError');
    err.hidden = true;
    err.textContent = '';
    openDialog('pnlEditBackdrop');
    setTimeout(function () { document.getElementById('pnlEditSL').focus(); }, 30);
  }
  function closeEditLevels() {
    pnlEditId = null;
    closeDialog('pnlEditBackdrop');
  }
  function saveEditLevels(e) {
    if (e) e.preventDefault();
    if (!pnlEditId) return;
    var D = global.LEVERAGE_DATA;
    var err = document.getElementById('pnlEditError');
    var saveBtn = e && e.submitter ? e.submitter : null;
    if (saveBtn) saveBtn.disabled = true;
    D.orders.setLevels(pnlEditId, document.getElementById('pnlEditSL').value, document.getElementById('pnlEditTP').value).then(function (res) {
      if (saveBtn) saveBtn.disabled = false;
      if (!res.ok) {
        if (res.needsLogin) { closeEditLevels(); openDialog('authDialogBackdrop'); return; }
        err.textContent = res.error;
        err.hidden = false;
        return;
      }
      closeEditLevels();
      renderPnlBar();
      toast('SL/TP updated', res.position.symbol + ': SL ₹' + fmtNum(res.position.sl) + ' · TP ₹' + fmtNum(res.position.tp), 'success');
    });
  }

  function setPnlDropup(open) {
    var drop = document.getElementById('globalPnlDropup');
    var btn = document.getElementById('globalPnlToggle');
    if (!drop || !btn) return;
    drop.setAttribute('data-open', open ? 'true' : 'false');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Hide open positions' : 'Show open positions');
  }

  function initPnlBar(cfg) {
    var D = global.LEVERAGE_DATA;
    if (!D || document.getElementById('globalPnlBar')) return;
    cfg = cfg || {};

    var quickActionsHtml = cfg.showQuickActions
      ? '<div class="pnl-quick-actions">' +
          '<button type="button" class="ui-btn ui-btn--outline ui-btn--sm" data-sheet-trigger="trade" aria-expanded="false" aria-controls="rightActionSheet">' +
            icon('arrow-left-right', 13) + '<span>Trade</span>' +
          '</button>' +
          '<button type="button" class="ui-btn ui-btn--outline ui-btn--sm" data-sheet-trigger="option-chain" aria-expanded="false" aria-controls="rightActionSheet">' +
            icon('layers', 13) + '<span class="pnl-quick-long">Option Chain</span><span class="pnl-quick-short">Chain</span>' +
          '</button>' +
        '</div>'
      : '';

    var bar = document.createElement('div');
    bar.className = 'pnl-bar';
    bar.id = 'globalPnlBar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Unrealized profit and loss');
    bar.innerHTML =
      '<div class="pnl-bar-inner">' +
        '<div class="pnl-dropup" id="globalPnlDropup" data-open="false"><div id="globalPnlList"></div></div>' +
        '<div class="pnl-bar-row">' +
          '<div class="pnl-bar-left">' +
            '<span class="pnl-label"><span class="pnl-label-full">Unrealized P&amp;L</span><span class="pnl-label-short">P&amp;L</span></span>' +
            '<span class="ui-mono pnl-value" id="globalPnlValue">--</span>' +
            '<span class="pnl-meta" id="globalPnlCount">0 open positions</span>' +
          '</div>' +
          '<div class="pnl-bar-right">' +
            quickActionsHtml +
            '<label class="ui-switch" data-tooltip="Auto-execute SL/TP triggers on simulated ticks">' +
              '<input type="checkbox" id="globalAutoExecute" />' +
              '<span class="ui-switch-track"></span>' +
              '<span class="ui-switch-label">Auto-Execute</span>' +
            '</label>' +
            '<button type="button" class="ui-btn ui-btn--outline ui-btn--icon-sm pnl-toggle" id="globalPnlToggle" aria-expanded="false" aria-controls="globalPnlDropup" aria-label="Show open positions" data-tooltip="Open positions">' +
              icon('chevron-up', 16) +
            '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(bar);
    /* hidePnlBar: the page shows positions in its own panel (chart page); the bar stays in the DOM only so the Edit / Close dialogs and the live updates keep working */
    document.body.classList.add(cfg.hidePnlBar ? 'no-pnl-bar' : 'has-pnl-bar');

    var dlg = document.createElement('div');
    dlg.className = 'ui-dialog-backdrop';
    dlg.id = 'globalPnlCloseBackdrop';
    dlg.setAttribute('data-open', 'false');
    dlg.innerHTML =
      '<div class="ui-dialog" role="alertdialog" aria-modal="true" aria-labelledby="globalPnlCloseTitle">' +
        '<div class="ui-dialog-header"><div>' +
          '<h3 class="ui-dialog-title" id="globalPnlCloseTitle">Close paper position?</h3>' +
          '<p class="ui-dialog-desc" id="globalPnlCloseDesc">Confirm exit at current simulated market price.</p>' +
        '</div></div>' +
        '<div class="ui-dialog-footer">' +
          '<button type="button" class="ui-btn ui-btn--outline" id="globalPnlCloseCancel">Cancel</button>' +
          '<button type="button" class="ui-btn ui-btn--destructive" id="globalPnlCloseConfirm">Close position</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(dlg);

    var editDlg = document.createElement('div');
    editDlg.className = 'ui-dialog-backdrop';
    editDlg.id = 'pnlEditBackdrop';
    editDlg.setAttribute('data-open', 'false');
    editDlg.innerHTML =
      '<form class="ui-dialog" role="dialog" aria-modal="true" aria-labelledby="pnlEditTitle" id="pnlEditForm" novalidate>' +
        '<div class="ui-dialog-header"><div>' +
          '<h3 class="ui-dialog-title" id="pnlEditTitle">Edit stop-loss &amp; target</h3>' +
          '<p class="ui-dialog-desc" id="pnlEditDesc"></p>' +
        '</div></div>' +
        '<div class="pnl-edit-grid">' +
          '<div class="ui-field"><label class="ui-label" for="pnlEditSL">Stop-loss (₹)</label>' +
            '<input class="ui-input ui-mono" type="number" step="0.05" min="0" id="pnlEditSL" inputmode="decimal" />' +
            '<span class="pnl-edit-hint" id="pnlEditHintSL"></span></div>' +
          '<div class="ui-field"><label class="ui-label" for="pnlEditTP">Target (₹)</label>' +
            '<input class="ui-input ui-mono" type="number" step="0.05" min="0" id="pnlEditTP" inputmode="decimal" />' +
            '<span class="pnl-edit-hint" id="pnlEditHintTP"></span></div>' +
        '</div>' +
        '<p class="pnl-edit-error" id="pnlEditError" role="alert" hidden></p>' +
        '<div class="ui-dialog-footer">' +
          '<button type="button" class="ui-btn ui-btn--outline" id="pnlEditCancel">Cancel</button>' +
          '<button type="submit" class="ui-btn ui-btn--primary">Save</button>' +
        '</div>' +
      '</form>';
    document.body.appendChild(editDlg);
    document.getElementById('pnlEditForm').addEventListener('submit', saveEditLevels);
    document.getElementById('pnlEditCancel').addEventListener('click', closeEditLevels);
    editDlg.addEventListener('click', function (e) { if (e.target === editDlg) closeEditLevels(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && editDlg.getAttribute('data-open') === 'true') closeEditLevels();
    });

    var auto = document.getElementById('globalAutoExecute');
    auto.checked = D.getAutoExecute();
    if (D.mode === 'live') { auto.disabled = true; auto.title = 'Take-profit and stop-loss orders are executed automatically on the server.'; }
    auto.addEventListener('change', function () {
      D.setAutoExecute(auto.checked);
      toast('Auto-Execute ' + (auto.checked ? 'enabled' : 'paused'), 'SL/TP monitoring updated.', 'info');
    });

    document.getElementById('globalPnlToggle').addEventListener('click', function (e) {
      e.stopPropagation();
      var drop = document.getElementById('globalPnlDropup');
      setPnlDropup(drop.getAttribute('data-open') !== 'true');
    });

    // Scrolling over the open positions panel must never scroll the page
    // behind it: route the wheel to the positions list (if it can scroll)
    // and swallow the rest. Covers the 1–3 position case where the list
    // itself has nothing to scroll.
    var dropEl = document.getElementById('globalPnlDropup');
    bar.addEventListener('wheel', function (e) {
      if (dropEl.getAttribute('data-open') !== 'true') return;
      if (!dropEl.contains(e.target)) return;
      e.preventDefault();
      var list = dropEl.querySelector('.pnl-positions-scroll');
      var dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * list.clientHeight : e.deltaY;
      if (list && list.scrollHeight > list.clientHeight) list.scrollTop += dy;
    }, { passive: false });
    document.addEventListener('click', function (e) {
      if (!bar.contains(e.target) && !dlg.contains(e.target) && !editDlg.contains(e.target)) setPnlDropup(false);
    });
    document.addEventListener('keydown', function (e) {
      // Escape closes only the top layer: an open dialog first, then the drop-up.
      if (e.key !== 'Escape') return;
      if (dlg.getAttribute('data-open') === 'true' || editDlg.getAttribute('data-open') === 'true') return;
      setPnlDropup(false);
    });

    document.getElementById('globalPnlCloseCancel').addEventListener('click', function () {
      pnlPendingCloseId = null;
      closeDialog('globalPnlCloseBackdrop');
    });
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg) { pnlPendingCloseId = null; closeDialog('globalPnlCloseBackdrop'); }
    });
    document.getElementById('globalPnlCloseConfirm').addEventListener('click', function () {
      if (!pnlPendingCloseId) return;
      var btn = document.getElementById('globalPnlCloseConfirm');
      var id = pnlPendingCloseId;
      btn.disabled = true;
      D.orders.close(id).then(function (res) {
        btn.disabled = false;
        pnlPendingCloseId = null;
        closeDialog('globalPnlCloseBackdrop');
        updateAuthHeaderUI();
        if (!res.ok) { toast('Could not close the position', res.error, 'error'); return; }
        toast('Position closed', 'Realized P&L: ' + (res.pnl >= 0 ? '+₹' : '-₹') + fmtNum(Math.abs(res.pnl)), res.pnl >= 0 ? 'success' : 'info');
      });
    });

    renderPnlBar();
    D.onTick(renderPnlBar);
    global.addEventListener('leverage:orders', renderPnlBar);          // a limit order was placed / filled / cancelled / expired
  }

  /* === Watchlist folder picker ===
     Every "add to watchlist" control calls watchlistClick(button, symbol, onChange).
       - no folders yet  -> plain toggle (star / un-star), exactly as before
       - one or more     -> a small "Save to" menu next to the button: the main Watchlist plus each folder the user made,
                            each a checkbox, so a stock can go straight into the folder it belongs in (and out again). */
  var wlPicker = null;
  function wlEsc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function closeFolderPicker() {
    if (!wlPicker) return;
    wlPicker.cleanup();
    if (wlPicker.el.parentNode) wlPicker.el.parentNode.removeChild(wlPicker.el);
    wlPicker = null;
  }
  function openFolderPicker(anchor, symbol, onChange) {
    var DS = global.LEVERAGE_DATA;
    var sym = String(symbol || '').toUpperCase();
    if (!DS || !sym) return;
    closeFolderPicker();
    var el = document.createElement('div');
    el.className = 'wl-picker';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Save ' + sym + ' to a watchlist folder');
    document.body.appendChild(el);
    var busy = false;

    function row(kind, id, label, on, extra) {
      return '<button type="button" class="wl-picker-row' + (on ? ' is-on' : '') + (extra || '') + '" role="menuitemcheckbox" aria-checked="' + on + '" data-kind="' + kind + '" data-id="' + wlEsc(id) + '"' + (busy ? ' disabled' : '') + '>' +
        '<span class="wl-picker-box">' + (on ? icon('check', 12) : '') + '</span>' +
        '<span class="wl-picker-name">' + wlEsc(label) + '</span>' +
      '</button>';
    }
    function render() {
      var folders = (DS.getFolders && DS.getFolders()) || [];
      var inWl = DS.getWatchlist().indexOf(sym) >= 0;
      el.innerHTML =
        '<div class="wl-picker-head">Save <b>' + wlEsc(sym) + '</b> to</div>' +
        '<div class="wl-picker-list" role="menu">' +
          row('all', 'all', 'Watchlist (all)', inWl) +
          (folders.length ? '<div class="wl-picker-sep"></div>' : '') +
          folders.map(function (f) { return row('folder', f.id, f.name, f.tickers.indexOf(sym) >= 0); }).join('') +
        '</div>' +
        '<div class="wl-picker-foot">Folders are made on the <a href="watchlist.html">Watchlist page</a>.</div>';
    }
    function done() {
      busy = false;
      render();
      if (onChange) onChange(sym, DS.getWatchlist().indexOf(sym) >= 0);
    }
    function onClick(e) {
      var b = e.target.closest && e.target.closest('.wl-picker-row');
      if (!b || busy) return;
      var kind = b.getAttribute('data-kind'), id = b.getAttribute('data-id');
      var folders = (DS.getFolders && DS.getFolders()) || [];
      if (kind === 'all') {
        var added = DS.toggleWatchlist(sym);
        toast(added ? 'Added to Watchlist' : 'Removed from Watchlist', wlEsc(sym) + (added ? ' is now on your watchlist.' : ' is off your watchlist and out of every folder.'), 'info');
        done();
        return;
      }
      var f = folders.find(function (x) { return String(x.id) === String(id); });
      if (!f) return;
      var had = f.tickers.indexOf(sym) >= 0;
      busy = true; render();
      var p = had ? DS.removeFromFolder(f.id, sym) : DS.addToFolder(f.id, sym);
      p.then(function (res) {
        if (res && res.ok === false) toast('Could not update the folder', wlEsc(res.error || 'Please try again.'), 'error');
        else toast(had ? 'Removed from folder' : 'Saved to folder', wlEsc(sym) + (had ? ' is out of "' : ' is in "') + wlEsc(f.name) + '".', 'info');
        done();
      });
    }
    function onDoc(e) { if (!el.contains(e.target) && !(anchor && anchor.contains(e.target))) closeFolderPicker(); }
    function onKey(e) { if (e.key === 'Escape') { closeFolderPicker(); if (anchor && anchor.focus) anchor.focus(); } }
    function place() {
      var r = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
      var left = Math.min(Math.max(8, r.right - w), global.innerWidth - w - 8);
      var top = r.bottom + 6;
      if (top + h > global.innerHeight - 8) top = Math.max(8, r.top - h - 6);
      el.style.left = Math.round(left) + 'px';
      el.style.top = Math.round(top) + 'px';
    }
    el.addEventListener('click', onClick);
    setTimeout(function () { document.addEventListener('mousedown', onDoc, true); }, 0);
    document.addEventListener('keydown', onKey, true);
    global.addEventListener('resize', closeFolderPicker);
    global.addEventListener('scroll', closeFolderPicker, true);
    wlPicker = { el: el, cleanup: function () {
      el.removeEventListener('click', onClick);
      document.removeEventListener('mousedown', onDoc, true);
      document.removeEventListener('keydown', onKey, true);
      global.removeEventListener('resize', closeFolderPicker);
      global.removeEventListener('scroll', closeFolderPicker, true);
    } };
    render();
    place();
    var first = el.querySelector('.wl-picker-row'); if (first) first.focus();
  }
  function watchlistClick(anchor, symbol, onChange) {
    var DS = global.LEVERAGE_DATA;
    var sym = String(symbol || '').toUpperCase();
    if (!DS || !sym) return;
    var folders = (DS.getFolders && DS.getFolders()) || [];
    if (folders.length) {                                     // the user has folders: let them choose where it goes
      if (wlPicker && wlPicker.anchor === anchor) { closeFolderPicker(); return; }
      openFolderPicker(anchor, sym, onChange);
      if (wlPicker) wlPicker.anchor = anchor;
      return;
    }
    var added = DS.toggleWatchlist(sym);                      // no folders: plain star / un-star
    toast(added ? 'Added to Watchlist' : 'Removed from Watchlist', wlEsc(sym) + (added ? ' is now pinned.' : ' removed.'), 'info');
    if (onChange) onChange(sym, added);
  }

  global.LEVERAGE_UI = {
    enterPage: enterPage,
    watchlistClick: watchlistClick,
    openFolderPicker: openFolderPicker,
    closeFolderPicker: closeFolderPicker,
    refreshPnlBar: renderPnlBar,
    pendingOrdersHtml: pendingOrdersHtml,
    wirePendingCancel: wirePendingCancel,
    showPositions: showPositions,
    initShell: initShell,
    initTabs: initTabs,
    initAccordions: initAccordions,
    initOTP: initOTP,
    initRightSheet: initRightSheet,
    openDialog: openDialog,
    closeDialog: closeDialog,
    toast: toast,
    fmtNum: fmtNum,
    updateAuthHeaderUI: updateAuthHeaderUI,
    renderTickerTape: renderTickerTape
  };
})(window);
