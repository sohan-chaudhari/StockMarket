/**
 * drawing-props-wire.js — connects the drawing context bar to the live chart.
 *
 * DELIBERATELY ADDITIVE. This file does not modify drawings.js, drawing-core.js,
 * the toolbar or the existing style panel. It only *listens* to the drawing
 * engine's own events and drives the engine's own API. To revert the whole
 * feature, delete the two tags this file needs in stock.html — nothing else.
 *
 * Uses the engine's public surface only:
 *   engine.eventBus  'drawing:select' | 'drawing:deselect' | 'drawing:delete'
 *   window.toolManager.selectedDrawing / deleteSelected()
 * and, for style changes, drives the EXISTING style-panel controls (#sp-color,
 * #sp-width-group buttons) by dispatching their own events — so the app's
 * proven code path applies the change instead of a new one we would have to
 * re-verify.
 */
(function () {
  'use strict';

  if (!window.DrawingProps) return;          // css/js not loaded -> do nothing
  if (window.__dpWired) return;              // never double-wire
  window.__dpWired = true;

  var LEGEND_ID = 'ohlc-floating-legend';
  var bar = null, palette = null, card = null, host = null;
  var openPaletteFor = null;

  function legend() { return document.getElementById(LEGEND_ID); }

  /* ---------------------------------------------------------------------
     Host: the legend's own parent, so the bar shares its coordinate space and
     can be positioned exactly on top of it at any viewport width.
     ------------------------------------------------------------------ */
  function ensureHost() {
    var lg = legend();
    if (!lg || !lg.parentElement) return null;
    host = lg.parentElement;
    /* The bar/card are absolutely positioned. If the host is `static`, absolute
       positioning would resolve against some ancestor further up and the bar
       would land off-screen — which is why it appeared on mobile but not on
       desktop. Make the host a containing block, in JS, so no stylesheet or
       existing markup is touched. */
    try {
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    } catch (e) {}
    return host;
  }

  /* The app's own click-outside guards (drawings.js) already ignore
     `.style-panel` and `.floating-panel`. Tagging our elements with those
     classes makes the app skip them too, so clicking blank space inside the card
     can no longer deselect the drawing — without editing drawings.js. */
  function tagGuarded(node) {
    try {
      node.classList.add('style-panel');
      node.classList.add('floating-panel');
    } catch (e) {}
    return node;
  }

  /* ---------------------------------------------------------------------
     Current drawing + its style, read defensively
     ------------------------------------------------------------------ */
  function currentDrawing() {
    var tm = window.toolManager;
    if (!tm) return null;
    var sel = tm.selectedDrawing;
    if (!sel) return null;
    return sel.model ? sel.model : sel;
  }
  /* Opacity of the selected drawing (the slider in the colour pad). Applied live while dragging. */
  function currentOpacity() {
    var sel = window.toolManager && window.toolManager.selectedDrawing;
    var o = sel && sel.style && sel.style.opacity;
    return o == null ? 1 : o;
  }
  function setOpacity(o) {
    try {
      var tm = window.toolManager, eng = tm && tm.engine, sel = tm && tm.selectedDrawing;
      if (!sel) return false;
      sel.style = sel.style || {};
      sel.style.opacity = Math.max(0.05, Math.min(1, o));
      if (typeof sel._invalidateCache === 'function') sel._invalidateCache();
      if (eng && typeof eng.syncModel === 'function') eng.syncModel(sel);
      if (eng && typeof eng.markDirty === 'function') eng.markDirty();
      if (tm && typeof tm.saveDrawings === 'function' && !eng) tm.saveDrawings();
      if (tm && typeof tm.redraw === 'function') tm.redraw();
      var el = document.getElementById('sp-opacity');
      if (el) el.value = sel.style.opacity;
      return true;
    } catch (e) { return false; }
  }
  function currentStyle() {
    var d = currentDrawing();
    var s = d && d.style ? d.style : null;
    return {
      color: (s && (s.color || s.lineColor)) || '#2962ff',
      width: (s && (s.width || s.lineWidth)) || 2
    };
  }

  /* ---------------------------------------------------------------------
     Applying changes through the EXISTING panel controls.
     Set the control, then dispatch the same event the panel already handles.
     ------------------------------------------------------------------ */
  function setColor(colour) {
    var input = document.getElementById('sp-color');
    if (!input) return false;
    input.value = colour;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  function setWidth(px) {
    var group = document.getElementById('sp-width-group');
    if (!group) return false;
    var buttons = group.querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      var n = parseInt((b.dataset && (b.dataset.width || b.dataset.w)) || b.textContent, 10);
      if (n === px) { b.click(); return true; }
    }
    return false;
  }

  /* ---------------------------------------------------------------------
     Bar / palette / card
     ------------------------------------------------------------------ */
  /* width dropdown: 1px / 2px / 3px / 4px, like the reference */
  function openWidthMenu(anchor) {
    if (menuKind === 'width' && menu && menu.isConnected) { closeMenu(); return; }
    closeMenu();
    var items = [1, 2, 3, 4].map(function (px) {
      return {
        id: 'w' + px,
        label: px + 'px',
        icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" ' +
              'stroke-width="' + px + '" stroke-linecap="round"><path d="M3 12h18"/></svg>',
        onSelect: function () {
          if (bar) bar.setWidth(px);
          setWidth(px);
        }
      };
    });
    menu = window.DrawingProps.createMenu(items, { onClose: closeMenu });
    menuKind = 'width';
    menu.style.visibility = 'hidden';       /* no flash at the default spot */
    document.body.appendChild(tagGuarded(menu));
    placeMenu(menu, anchor);
    menu.style.visibility = '';
  }

  /* line-style dropdown: Line / Dashed line / Dotted line */
  var STYLE_LABELS = { solid: 'Line', dashed: 'Dashed line', dotted: 'Dotted line' };
  function openStyleMenu(anchor) {
    if (menuKind === 'style' && menu && menu.isConnected) { closeMenu(); return; }
    closeMenu();
    var items = LINE_STYLE_ORDER.map(function (id) {
      var dash = id === 'dashed' ? ' stroke-dasharray="4 3"' : id === 'dotted' ? ' stroke-dasharray="1.5 3"' : '';
      return {
        id: id,
        label: STYLE_LABELS[id],
        icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" ' +
              'stroke-width="2" stroke-linecap="round"' + dash + '><path d="M3 12h18"/></svg>',
        onSelect: function () { applyCardValues({ lineStyle: id }); }
      };
    });
    menu = window.DrawingProps.createMenu(items, { onClose: closeMenu });
    menuKind = 'style';
    menu.style.visibility = 'hidden';       /* no flash at the default spot */
    document.body.appendChild(tagGuarded(menu));
    placeMenu(menu, anchor);
    menu.style.visibility = '';
  }

  function placeMenu(m, anchor) {
    try {
      var r = anchor.getBoundingClientRect();
      var w = m.offsetWidth || 264;
      m.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 12)) + 'px';
      m.style.top = Math.min(r.bottom + 6, window.innerHeight - (m.offsetHeight || 200) - 12) + 'px';
    } catch (e) {}
  }

  /* ---------------------------------------------------------------------
     ••• menu — mirrors the TradingView list, but only with actions the engine
     can actually perform. Template / Visual order / Object tree / Add alert are
     omitted rather than shown as dead entries.
     ------------------------------------------------------------------ */
  var menu = null;
  var menuKind = null;          /* which menu is open: 'width' | 'style' | 'more' */

  function setToggle(id, on) {
    var box = document.getElementById(id);
    if (!box) return false;
    box.checked = !!on;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  /* Prefer the ENGINE API over dispatching a change on the app's checkbox: it
     updates the model AND the renderer and emits the proper event, so it can
     never silently do nothing. The checkbox is then kept in sync so the app's own
     panel still agrees. */
  function setLockState(want) {
    try {
      var eng = window.toolManager && window.toolManager.engine;
      var d = currentDrawing();
      if (eng && d && typeof eng.setLock === 'function') eng.setLock(d.id, !!want);
      var box = document.getElementById('sp-locked');
      if (box) box.checked = !!want;
      if (window.toolManager && typeof window.toolManager.redraw === 'function') window.toolManager.redraw();
      return true;
    } catch (e) { return false; }
  }
  function setHiddenState(want) {
    try {
      var eng = window.toolManager && window.toolManager.engine;
      var d = currentDrawing();
      if (eng && d && typeof eng.setVisibility === 'function') eng.setVisibility(d.id, !!want);
      var box = document.getElementById('sp-hidden');
      if (box) box.checked = !!want;
      if (window.toolManager && typeof window.toolManager.redraw === 'function') window.toolManager.redraw();
      return true;
    } catch (e) { return false; }
  }

  function openMenu(anchor) {
    if (menuKind === 'more' && menu && menu.isConnected) { closeMenu(); return; }
    closeMenu();
    var I = window.DrawingProps.ICON;
    var sel = window.toolManager && window.toolManager.selectedDrawing;
    var locked = !!(sel && sel.locked);
    var hidden = !!(sel && sel.hidden);
    var items = [
      { id: 'visibility', label: 'Visibility on intervals', icon: I.eye,
        onSelect: function () { showCard('visibility'); } },
      { id: 'settings', label: 'Settings…', icon: I.pencil, separatorBefore: true,
        onSelect: function () { showCard('style'); } },
      { id: 'clone', label: 'Clone', icon: I.pencil,
        onSelect: function () {
          try {
            var d = currentDrawing();
            var engine = window.toolManager && window.toolManager.engine;
            if (d && engine && typeof engine.duplicateDrawing === 'function') engine.duplicateDrawing(d.id);
          } catch (e) {}
        } },
      /* ONE entry whose label reflects the real state. Listing "Lock" AND
         "Unlock" together was wrong: whichever did not apply was dead. */
      { id: 'lock', label: locked ? 'Unlock' : 'Lock', icon: I.grip,
        onSelect: function () { setLockState(!locked); } },
      { id: 'hide', label: hidden ? 'Show' : 'Hide', icon: hidden ? I.eye : I.eyeOff,
        onSelect: function () { setHiddenState(!hidden); } },
      { id: 'remove', label: 'Remove', icon: I.trash, shortcut: 'Del', danger: true,
        separatorBefore: true,
        onSelect: function () {
          try {
            var tm = window.toolManager;
            if (tm && typeof tm.deleteSelected === 'function') tm.deleteSelected();
          } catch (e) {}
          hideAll();
        } }
    ];
    menu = window.DrawingProps.createMenu(items, { onClose: closeMenu });
    menuKind = 'more';
    menu.style.visibility = 'hidden';       /* no flash at the default spot */
    document.body.appendChild(tagGuarded(menu));
    /* place it just under the ••• button, kept inside the viewport */
    try {
      var r = anchor.getBoundingClientRect();
      var left = Math.min(r.right - 264, window.innerWidth - 276);
      menu.style.left = Math.max(8, left) + 'px';
      menu.style.top = Math.min(r.bottom + 6, window.innerHeight - 340) + 'px';
    } catch (e) {}
    menu.style.visibility = '';
  }

  /* T -> a colour pad that changes the TEXT colour (not the line colour), and
     applies it straight away. The Text tab (font size, bold/italic, alignment)
     stays reachable through ••• -> Settings…. */
  function openTextColor(anchor) {
    dropPalette();
    var tdStart = attachedText();
    var selStart = window.toolManager && window.toolManager.selectedDrawing;
    var start = (tdStart && tdStart.style && tdStart.style.color) ||
                (selStart && selStart._dpTextColour) || '#d1d4dc';
    palette = window.DrawingProps.createPalette({
      color: start,
      opacity: currentOpacity(),
      onPick: function (c) { setTextColour(c); },
      onOpacity: function (v) { setOpacity(v); },
      onClose: function () { if (palette) { palette.remove(); palette = null; } }
    });
    ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
      palette.addEventListener(ev, function (e) { e.stopPropagation(); });
    });
    /* hidden until positioned, so it can never flash at the default spot */
    palette.style.visibility = 'hidden';
    document.body.appendChild(tagGuarded(palette));
    /* same rule as the line-colour pad: opens under the bar via the CSS
       variables, never at the top of the page over the header/search */
    placeUnderBar(palette);
    palette.style.visibility = '';
    paletteKind = 'text';
  }

  /* ---------------------------------------------------------------------
     SHADE (background) colour — separate from the line colour, like TradingView.
     Which drawings have a shaded area: every pattern except ABCD / Three Drives,
     plus the shapes / channels that draw style.fillColor.
     ------------------------------------------------------------------ */
  var FILL_CLASSES = { Rectangle: 1, RotatedRectangle: 1, Circle: 1, Ellipse: 1, TriangleShape: 1,
    ArcDrawing: 1, ParallelChannel: 1, FlatTopChannel: 1, FlatBottomChannel: 1, DisjointChannel: 1, Pitchfork: 1 };
  var _hexCtx = null;
  function toHex(c) {
    try {
      _hexCtx = _hexCtx || document.createElement('canvas').getContext('2d');
      _hexCtx.fillStyle = '#000000'; _hexCtx.fillStyle = c;
      var s = _hexCtx.fillStyle;
      if (s.charAt(0) === '#') return s;
      var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(s);
      if (m) return '#' + [1, 2, 3].map(function (i) { return ('0' + (+m[i]).toString(16)).slice(-2); }).join('');
    } catch (e) {}
    return c;
  }
  function fillInfo() {
    var sel = window.toolManager && window.toolManager.selectedDrawing;
    if (!sel || !sel.style) return null;
    var def = null;
    if (typeof sel.getPatternDef === 'function') { try { def = sel.getPatternDef(); } catch (e) { def = null; } }
    var name = sel.constructor && sel.constructor.name;
    var capable = def ? !(def.kind === 'abcd' || def.kind === 'drives') : !!FILL_CLASSES[name];
    if (!capable) return null;
    var s = sel.style, op = s.fillOpacity;
    if (!(op > 0)) {
      if (!def) op = 0.2;
      else if (def.geometry === 'harmonic') op = def.kind === 'cypher' ? 0.2 : 0.75;
      else if (def.geometry === 'polygon') op = 0.08;
      else if (def.geometry === 'wedge' || def.geometry === 'channel') op = 0.06;
      else op = 0.15;
    }
    return { color: s.fillColor || s.color || '#2962ff', opacity: op };
  }
  function setFill(colour, opacity) {
    try {
      var tm = window.toolManager, eng = tm && tm.engine, sel = tm && tm.selectedDrawing;
      if (!sel) return false;
      sel.style = sel.style || {};
      var fi = fillInfo();
      /* freeze what is on screen first, so changing one half never moves the other */
      if (sel.style.fillColor == null || sel.style.fillColor === '') sel.style.fillColor = (fi && fi.color) || sel.style.color;
      if (!(sel.style.fillOpacity > 0) && fi) sel.style.fillOpacity = fi.opacity;
      if (colour) sel.style.fillColor = toHex(colour);
      if (opacity != null) sel.style.fillOpacity = Math.max(0.02, Math.min(1, opacity));
      if (typeof sel._invalidateCache === 'function') sel._invalidateCache();
      if (eng && typeof eng.syncModel === 'function') eng.syncModel(sel);
      if (eng && typeof eng.markDirty === 'function') eng.markDirty();
      if (tm && typeof tm.saveDrawings === 'function' && !eng) tm.saveDrawings();
      if (tm && typeof tm.redraw === 'function') tm.redraw();
      syncFillUI();
      return true;
    } catch (e) { return false; }
  }
  /* bar bucket + the card's Background row mirror the selected drawing */
  function syncFillUI() {
    var fi = fillInfo();
    if (bar && bar.setFillVisible) { bar.setFillVisible(!!fi); if (fi) bar.setFillColor(fi.color); }
    if (card) {
      var row = card.querySelector('#dp-fill-row');
      if (row) {
        row.style.display = fi ? '' : 'none';
        if (fi) {
          var sw = card.querySelector('#dp-fill-swatch'), rg = card.querySelector('#dp-fill-opacity'), pc = card.querySelector('#dp-fill-pct');
          if (sw) sw.style.background = fi.color;
          if (rg) rg.value = String(Math.round(fi.opacity * 100));
          if (pc) pc.textContent = Math.round(fi.opacity * 100) + '%';
        }
      }
    }
  }
  function openFillPalette(anchor, inCard) {
    if (palette && paletteKind === 'fill' && !inCard) { dropPalette(); return; }
    dropPalette();
    var fi = fillInfo();
    if (!fi) return;
    palette = window.DrawingProps.createPalette({
      color: fi.color,
      opacity: fi.opacity,
      onPick: function (c) { setFill(c, null); },
      onOpacity: function (v) { setFill(null, v); },
      onClose: function () { dropPalette(); }
    });
    ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
      palette.addEventListener(ev, function (e) { e.stopPropagation(); });
    });
    palette.style.visibility = 'hidden';
    document.body.appendChild(tagGuarded(palette));
    if (inCard && anchor) {
      var r = anchor.getBoundingClientRect();
      palette.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 312)) + 'px';
      palette.style.top = Math.min(r.bottom + 6, window.innerHeight - 380) + 'px';
    } else {
      placeUnderBar(palette);
    }
    palette.style.visibility = '';
    paletteKind = 'fill';
  }

  function buildBar() {
    if (bar) return bar;
    bar = window.DrawingProps.createBar({
      /* pencil -> the LINE colour pad (as asked). The settings card is reached
         through ••• -> Settings…, which is how the reference does it too. */
      onEdit:  function (anchor) { togglePalette(anchor || bar); },
      onText:  function (anchor) { openTextColor(anchor || bar); },
      onFill:  function (anchor) { openFillPalette(anchor || bar, false); },
      onWidthMenu: function (anchor) { openWidthMenu(anchor); },
      onStyleMenu: function (anchor) { openStyleMenu(anchor); },
      onColor: function (anchor) { togglePalette(anchor); },
      onDelete: function () {
        try {
          var tm = window.toolManager;
          if (tm && typeof tm.deleteSelected === 'function') tm.deleteSelected();
        } catch (e) {}
        hideAll();
      },
      onMore:  function (anchor) { openMenu(anchor || bar); }
    });
    /* Clicks inside the bar must not reach the chart, or they would deselect
       the drawing and close everything — the bug seen in the preview. */
    ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
      bar.addEventListener(ev, function (e) { e.stopPropagation(); });
    });
    host.appendChild(tagGuarded(bar));

    /* ⊞ Duplicate. The engine already supports it (duplicateDrawing) and the icon
       already exists — the bar simply never exposed it. Injected as a real bar
       button, so no change to drawing-props.js is needed. */
    try {
      var delBtn = bar.querySelector('button[title="Delete drawing"]');
      if (delBtn && delBtn.parentNode) {
        var dup = document.createElement('button');
        dup.type = 'button';
        dup.className = 'dp-bar__btn';
        dup.title = 'Duplicate';
        dup.setAttribute('aria-label', 'Duplicate');
        dup.innerHTML = (window.DrawingProps.ICON && window.DrawingProps.ICON.duplicate) ||
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" ' +
          'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
        ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
          dup.addEventListener(ev, function (e) { e.stopPropagation(); });
        });
        dup.addEventListener('click', function () {
          try {
            var d = currentDrawing();
            var eng = window.toolManager && window.toolManager.engine;
            /* the duplicate inherits the label too, so give it its own copy the
               next time the text is opened rather than sharing one */
            if (d && eng && typeof eng.duplicateDrawing === 'function') eng.duplicateDrawing(d.id);
          } catch (e) {}
        });
        delBtn.parentNode.insertBefore(dup, delBtn);
      }
    } catch (e) {}

    return bar;
  }

  /* The popovers are position:fixed and live in document.body, but the BAR
     lives inside the chart. So we publish the bar's viewport rect as CSS
     variables and let the STYLESHEET decide what to do with them.

     JS deliberately sets NO inline offsets here. An inline left/top always beats
     the media query, and on mobile that fought the docking rules
     (`left:0; right:0; width:100%`) — the over-constrained box is what made the
     card render clipped off the left edge. A CSS variable cannot do that. */
  function placeUnderBar(node) {
    try {
      var a = bar || anchorRef;
      if (!a) return;
      var r = a.getBoundingClientRect();
      var root = document.documentElement;
      root.style.setProperty('--dp-top', Math.round(r.bottom + 8) + 'px');
      root.style.setProperty('--dp-left', Math.round(r.left) + 'px');
      if (node) {
        node.style.left = '';
        node.style.right = '';
        node.style.top = '';
        node.style.bottom = '';
        node.style.width = '';
      }
    } catch (e) {}
  }
  var anchorRef = null;

  /* The line pad and the text pad both lived in one `palette` variable, so after
     opening the text pad the next pencil click found a visible palette and merely
     hid it — the line pad appeared not to open. Track which one is live. */
  var paletteKind = null;
  function dropPalette() {
    paletteKind = null;
    if (!palette) return;
    var p = palette;
    palette = null;
    try { p.remove(); } catch (e) {}
  }

  function togglePalette(anchor) {
    if (palette && paletteKind !== 'line') dropPalette();
    if (!palette) {
      palette = window.DrawingProps.createPalette({
        color: currentStyle().color,
        opacity: currentOpacity(),
        onPick: function (c) { bar.setColor(c); setColor(c); },
        onOpacity: function (v) { setOpacity(v); },
        onClose: function () { palette.style.display = 'none'; }
      });
      ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
        palette.addEventListener(ev, function (e) { e.stopPropagation(); });
      });
      /* document.body, not the chart: position:fixed inside a transformed
         ancestor is contained by it, which pushed the popovers off-screen. */
      document.body.appendChild(tagGuarded(palette));
      palette.style.display = 'none';
      paletteKind = 'line';
    }
    if (palette.style.display === 'none') {
      if (palette.setOpacity) palette.setOpacity(currentOpacity());
      if (palette.setColor) palette.setColor(currentStyle().color);
      hideCard();                 /* one popover at a time */
      anchorRef = anchor || bar;
      openPaletteFor = anchorRef;
      /* Position BEFORE showing. Revealing first and positioning afterwards made
         the pad paint for one frame at its default spot, which is the "something
         comes and goes, then it opens" the user saw. */
      placeUnderBar(palette);
      palette.style.display = 'block';
    } else {
      palette.style.display = 'none';
    }
  }

  /* Positioning is owned by the STYLESHEET, never by JS. Setting inline offsets
     here is what repeatedly broke mobile: an inline value always beats the media
     query, and a viewport-width test in JS is unreliable on real devices. CSS
     now docks it as a panel on desktop and a bottom sheet on mobile. */
  function placePalette() {
    if (!palette) return;
    palette.style.top = '';
    palette.style.left = '';
    palette.style.right = '';
    palette.style.bottom = '';
  }

  /* Apply what the card can actually apply. Line style maps onto the EXISTING
     panel's #sp-style-group buttons (same indirect approach as colour/width), so
     the app's proven handler does the work. Text / coordinates / visibility have
     no engine API for a trendline yet, so they are accepted but not applied. */
  var LINE_STYLE_ORDER = ['solid', 'dashed', 'dotted'];
  /* Text: the engine takes content via updateDrawing(id, { content, style }).
     `content.plain` is the text payload; colour/size/weight/alignment ride in
     `style`. Every field is optional and undefined keys are stripped, so an
     untouched control can never clobber an existing value. */
  /* Which drawing classes paint their own text? Everything else — trendline,
     ray, channel, rectangle, fib, position … — has NO text renderer at all.
     `content.plain` is stored and restored but never painted, which is exactly
     why typing text on a line did nothing visible. */
  var TEXT_NATIVE = {
    TextDrawing: 1, TextNote: 1, AnchoredText: 1, Callout: 1,
    PriceLabel: 1, Balloon: 1, ArrowLabel: 1
  };

  /* Find the TextDrawing attached to the currently selected drawing.
     Matched by remembered id first, then by the deterministic name set at attach
     time — so the link survives a page reload, when `_dpTextId` is gone. */
  function attachedText() {
    var tm = window.toolManager, eng = tm && tm.engine;
    var sel = tm && tm.selectedDrawing;
    if (!eng || !sel) return null;
    var want = sel._dpTextId || null;
    var lineId = sel.model ? sel.model.id : null;
    var wantName = lineId ? ('dp-label:' + lineId) : null;
    var byName = null;
    for (var i = 0; i < eng.drawings.length; i++) {
      var d = eng.drawings[i];
      var id = d.model ? d.model.id : d.id;
      var nm = d.model ? d.model.name : null;
      if (want && id === want) return d;
      if (wantName && nm === wantName) byName = d;
    }
    if (byName) {
      sel._dpTextId = byName.model ? byName.model.id : byName.id;
      return byName;
    }
    return null;
  }

  /* Change the TEXT colour. The old code called
     engine.updateDrawing(selectedId, {style:{textColor:c}}) — i.e. it set the
     property on the LINE, which nothing renders, so the pick appeared to do
     nothing (and users read the unchanged text as "it disappeared"). Now the
     colour is written straight onto the attached TextDrawing, which is the
     object that actually paints it (TextDrawing.draw reads this.style.color). */
  function setTextColour(c) {
    try {
      var tm = window.toolManager, eng = tm && tm.engine;
      var sel = tm && tm.selectedDrawing;
      if (sel) sel._dpTextColour = c;          /* remembered for the next attach */
      var td = attachedText();
      if (td && eng) {
        td.style = td.style || {};
        td.style.color = c;
        if (typeof eng.syncModel === 'function') eng.syncModel(td);
        if (typeof eng.markDirty === 'function') eng.markDirty();
      }
      if (tm && typeof tm.redraw === 'function') tm.redraw();
      if (card && typeof card.setTextColor === 'function') card.setTextColor(c);
      return true;
    } catch (e) { return false; }
  }

  /* Keep an attached label glued to its drawing's midpoint AND lying along the
     drawing's own angle, so moving or reshaping the line carries the text with
     it and the text stays parallel to the line (a 70-degree line gets
     70-degree text instead of always-horizontal text).
     commit === false is the cheap in-drag path: it only repaints, so the label
     travels smoothly with the line instead of jumping when the drag ends. */
  var _inReposition = false;
  function repositionAttachedText(commit, noRedraw) {
    if (_inReposition) return;      /* never recurse: this is called from the render hook */
    _inReposition = true;
    try {
      var tm = window.toolManager, eng = tm && tm.engine;
      var sel = tm && tm.selectedDrawing;
      var td = attachedText();
      if (!eng || !sel || !td) return;
      var cs = tm.getChartState ? tm.getChartState() : null;
      if (!cs) return;
      var ps = sel.getPixels ? sel.getPixels(cs) : null;
      if (!ps || !ps.length) return;

      var px = null;
      var mid = sel.getMidpoints ? sel.getMidpoints(cs) : null;
      if (mid && mid.length && mid[0]) px = { x: mid[0].x, y: mid[0].y };
      if (!px) {
        px = { x: (ps[0].x + ps[ps.length - 1].x) / 2, y: (ps[0].y + ps[ps.length - 1].y) / 2 };
      }

      var rot = 0;
      if (ps.length >= 2) {
        var dx = ps[ps.length - 1].x - ps[0].x;
        var dy = ps[ps.length - 1].y - ps[0].y;
        if (dx || dy) {
          rot = Math.atan2(dy, dx) * 180 / Math.PI;
          /* keep the text readable: never upside-down */
          while (rot > 90) rot -= 180;
          while (rot < -90) rot += 180;
          rot = Math.round(rot * 10) / 10;
        }
      }

      var c = cs.pixelToCoord(px.x, px.y);
      if (!c || c.logical == null || c.price == null) return;

      td.coords = [{ logical: c.logical, price: c.price, time: c.time }];
      td.rotation = rot;
      if (typeof td._invalidateCache === 'function') td._invalidateCache();

      if (commit !== false) {
        if (typeof eng.syncModel === 'function') eng.syncModel(td);
        if (typeof eng.markDirty === 'function') eng.markDirty();
      }
      if (!noRedraw && tm && typeof tm.redraw === 'function') tm.redraw();
    } catch (e) {} finally {
      _inReposition = false;
    }
  }

  /* Safety net: a drag must never be able to LOSE a drawing. If any renderer's
     coords ever become non-finite (NaN/undefined), restore the last good copy
     instead of leaving an invisible, unpickable object behind. */
  var lastGoodCoords = {};
  function coordsFinite(d) {
    if (!d || !d.coords || !d.coords.length) return false;
    for (var i = 0; i < d.coords.length; i++) {
      var c = d.coords[i];
      if (!c) return false;
      if (typeof c.logical !== 'number' || !isFinite(c.logical)) return false;
      if (typeof c.price !== 'number' || !isFinite(c.price)) return false;
    }
    return true;
  }
  function guardCoords() {
    try {
      var eng = window.toolManager && window.toolManager.engine;
      if (!eng || !eng.drawings) return;
      for (var i = 0; i < eng.drawings.length; i++) {
        var d = eng.drawings[i];
        var id = d.model ? d.model.id : d.id;
        if (!id) continue;
        if (coordsFinite(d)) {
          lastGoodCoords[id] = JSON.parse(JSON.stringify(d.coords));
        } else if (lastGoodCoords[id]) {
          d.coords = JSON.parse(JSON.stringify(lastGoodCoords[id]));
          if (typeof eng.syncModel === 'function') eng.syncModel(d);
          if (typeof eng.markDirty === 'function') eng.markDirty();
        }
      }
    } catch (e) {}
  }

  /* Recompute the label's anchor + angle from its parent drawing AT DRAW TIME.
     Doing it here instead of from a pointermove/render hook makes the follow
     exactly frame-synced: the label's coords are refreshed immediately before it
     is painted, so it can never trail the line by even one frame. */
  function syncLabelToParent(td, cs) {
    var parent = td && td._dpParent;
    if (!parent || !cs || typeof cs.pixelToCoord !== 'function') return;
    var ps = parent.getPixels ? parent.getPixels(cs) : null;
    if (!ps || !ps.length) return;

    /* CENTRE OF WHAT IS ACTUALLY DRAWN, not of the control points.
       For an infinite tool (ray, extended line, horizontal/vertical line) the two
       control points are nowhere near the middle of the line you see — the line
       runs to the edge of the chart, so a label placed at the control-point
       midpoint sits off to one side. getEdgeSegments() returns the geometry that is
       really painted and is already clipped to the canvas, so the centre of its
       bounding box is the centre of what the user sees at the current zoom/pan. */
    var px = null;
    var segs = null;
    try { segs = parent.getEdgeSegments ? parent.getEdgeSegments(ps) : null; } catch (e) { segs = null; }
    if (segs && segs.length) {
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, seen = 0;
      for (var si = 0; si < segs.length; si++) {
        var sg = segs[si];
        if (!sg) continue;
        if (sg.p1) {
          minX = Math.min(minX, sg.p1.x); maxX = Math.max(maxX, sg.p1.x);
          minY = Math.min(minY, sg.p1.y); maxY = Math.max(maxY, sg.p1.y); seen++;
        }
        if (sg.p2) {
          minX = Math.min(minX, sg.p2.x); maxX = Math.max(maxX, sg.p2.x);
          minY = Math.min(minY, sg.p2.y); maxY = Math.max(maxY, sg.p2.y); seen++;
        }
      }
      if (seen >= 2 && isFinite(minX) && isFinite(maxX) && isFinite(minY) && isFinite(maxY)) {
        px = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
      }
    }
    if (!px) {
      var mid = parent.getMidpoints ? parent.getMidpoints(ps) : null;
      if (mid && mid.length && mid[0]) px = mid[0];
      if (!px) {
        px = { x: (ps[0].x + ps[ps.length - 1].x) / 2, y: (ps[0].y + ps[ps.length - 1].y) / 2 };
      }
    }
    var c = cs.pixelToCoord(px.x, px.y);
    if (!c || c.logical == null || c.price == null) return;

    /* Rotate ONLY line-like tools along the line. Shapes (rectangle, ellipse,
       fib, position boxes …) have a fill shape and keep their text horizontal —
       rotating a rectangle's label along its diagonal looked wrong. */
    var rot = 0;
    var hasFill = false;
    try { hasFill = !!(parent.getFillShape && parent.getFillShape(ps)); } catch (e) { hasFill = false; }
    if (!hasFill && ps.length >= 2) {
      var dx = ps[ps.length - 1].x - ps[0].x;
      var dy = ps[ps.length - 1].y - ps[0].y;
      if (dx || dy) {
        rot = Math.atan2(dy, dx) * 180 / Math.PI;
        while (rot > 90) rot -= 180;
        while (rot < -90) rot += 180;
        rot = Math.round(rot * 10) / 10;
      }
    }

    var cur = td.coords && td.coords[0];
    var same = cur && Math.abs(cur.logical - c.logical) < 0.0001 &&
               Math.abs(cur.price - c.price) < 0.0001 &&
               td.rotation === rot;
    if (same) return;                        /* no churn on a static frame */

    td.coords = [{ logical: c.logical, price: c.price, time: c.time }];
    td.rotation = rot;
    if (typeof td._invalidateCache === 'function') td._invalidateCache();
  }

  /* Deleting the drawing must take its attached label with it. Labels are named
     "dp-label:<parentId>", so the parent id is all we need — this works even if
     the in-memory link has been lost (e.g. after a reload). */
  function deleteAttachedLabelFor(parentId) {
    var eng = window.toolManager && window.toolManager.engine;
    if (!eng || !parentId || !eng.drawings) return;
    var wantName = 'dp-label:' + parentId;
    var victimId = null;
    for (var i = 0; i < eng.drawings.length; i++) {
      var d = eng.drawings[i];
      var nm = d.model ? d.model.name : null;
      if (nm === wantName) {
        victimId = d.model ? d.model.id : d.id;
        break;
      }
    }
    /* recursion guard: deleting a LABEL emits drawing:delete again, but a label
       has no dp-label:<itself>, so the cascade stops immediately */
    if (victimId && typeof eng.deleteDrawing === 'function') {
      try { eng.deleteDrawing(victimId); } catch (e) {}
    }
  }

  /* Attach a REAL TextDrawing at the selected drawing's midpoint.
     The engine's own TextDrawing paints `this.text` (see TextDrawing.draw in
     drawings.js) and the engine exposes the class on
     window.__ToolDefinitions.text = { class: TextDrawing, points: 1 }, so we
     reuse the proven renderer instead of writing a new one. Registration goes
     through engine.finalizeDrawing() — the same call the interactive tools use
     (toolManager.finishDrawing -> engine.finalizeDrawing) — so the model, undo
     stack, autosave and rendering all behave exactly as for any other drawing. */
  function attachTextDrawing(text, opts) {
    var tm = window.toolManager;
    var eng = tm && tm.engine;
    var def = window.__ToolDefinitions && window.__ToolDefinitions.text;
    if (!tm || !eng || !def || !def.class) return false;

    var sel = tm.selectedDrawing;                 /* the RENDERER, not the model */
    if (!sel) return false;

    var cs = tm.getChartState ? tm.getChartState() : null;
    if (!cs) return false;

    /* Remember the previous label, but do NOT delete it yet: it is only removed
       after the new one exists, so a failed re-create can never leave the
       drawing with no text at all (that was a real way for text to vanish). */
    var previousTextId = sel._dpTextId || null;

    /* anchor pixel = the drawing's midpoint, falling back to its own pixels.
       NOTE: getMidpoints() takes PIXELS, not the chart state. Passing the chart
       state made Rectangle.getMidpoints() throw (it reads pixels[0].x after a
       length check that a plain object slips past), so attaching text to any
       shape silently failed. */
    var px = null;
    try {
      var ps0 = sel.getPixels ? sel.getPixels(cs) : null;
      var mid = (sel.getMidpoints && ps0) ? sel.getMidpoints(ps0) : null;
      if (mid && mid.length && mid[0]) px = { x: mid[0].x, y: mid[0].y };
      if (!px && ps0 && ps0.length) {
        px = {
          x: (ps0[0].x + ps0[ps0.length - 1].x) / 2,
          y: (ps0[0].y + ps0[ps0.length - 1].y) / 2
        };
      }
    } catch (e) {}
    if (!px) return false;

    var options = {};
    try { options = JSON.parse(JSON.stringify(def.options || {})); } catch (e) { options = {}; }
    options.points = def.points || 1;

    var td = null;
    try { td = new def.class({ x: px.x, y: px.y }, cs, options); } catch (e) { return false; }
    if (!td) return false;

    td.text = text;
    td._userEdited = true;                 /* TextDrawing.isValid() needs this */
    /* The label belongs to the drawing, so it must never intercept the pointer:
       it sits exactly on the midpoint, and without this the engine's hit-test
       picked the TEXT and dragged it while the line stayed put. The engine skips
       any renderer flagged noHit. */
    td.noHit = true;
    /* and it must never draw axis badges of its own — those belong to the line */
    td.showAxisLabels = false;
    td.style = td.style || {};
    /* explicit choice > colour remembered from the T pad > the class default */
    var wantedColour = (opts && opts.textColor) || sel._dpTextColour || td.style.color;
    if (wantedColour) td.style.color = wantedColour;
    if (opts && opts.fontSize) {
      var fs = parseInt(opts.fontSize, 10);
      if (fs) td.style.fontSize = fs;
    }
    if (opts && opts.bold) td.style.bold = true;
    if (opts && opts.italic) td.style.italic = true;

    /* ---- the label BELONGS to the drawing ---- */
    td._dpParent = sel;

    /* Hard guarantee that a label contributes NO axis badges of its own. (The
       price/date boxes on the axes come from the LINE's two endpoints — measured
       — but this makes it impossible for any code path to add one from here.) */
    td.drawAxisLabels = function () {};
    td._drawAxisLabel = function () {};
    td.getPriceLabel = function () { return null; };
    td.getTimeLabel = function () { return null; };

    /* Frame-synced follow: refresh the anchor and angle from the parent
       immediately before the label is painted, so it can never trail the line. */
    (function (proto) {
      var origDraw = proto.draw;
      td.draw = function (ctx, csArg, isSel) {
        try { syncLabelToParent(this, csArg); } catch (e) {}
        return origDraw.call(this, ctx, csArg, isSel);
      };
    })(Object.getPrototypeOf(td));

    try {
      var res = eng.finalizeDrawing(td);
      if (res && res.drawing && res.drawing.id) {
        sel._dpTextId = res.drawing.id;    /* remember it, so re-Ok replaces it */
        /* deterministic name -> the line/label link survives a reload, when the
           in-memory _dpTextId is gone */
        try {
          var lineId = sel.model ? sel.model.id : null;
          if (lineId) res.drawing.name = 'dp-label:' + lineId;
        } catch (e) {}
        /* the new label is live, so the old one can go now */
        if (previousTextId && typeof eng.deleteDrawing === 'function') {
          try { eng.deleteDrawing(previousTextId); } catch (e) {}
        }
        /* place it on the midpoint and align it with the line straight away */
        repositionAttachedText(true);
        return true;
      }
    } catch (e) {}
    return false;
  }

  function applyText(v) {
    try {
      var d = currentDrawing();
      var engine = window.toolManager && window.toolManager.engine;
      if (!d || !engine || !v) return false;
      var text = (v.text == null) ? '' : String(v.text);
      var style = {};
      /* TEXT colour, not the line colour. Setting style.color here was a real
         bug: choosing a text colour in the card then pressing Ok recoloured the
         LINE instead of the text. */
      if (v.textColor) style.textColor = v.textColor;
      if (v.fontSize) style.fontSize = parseInt(v.fontSize, 10) || undefined;
      style.bold = !!v.bold;
      style.italic = !!v.italic;
      if (v.alignV) style.textAlignV = v.alignV;
      if (v.alignH) style.textAlignH = v.alignH;
      Object.keys(style).forEach(function (k) { if (style[k] === undefined) delete style[k]; });

      /* keep the model's own text field in sync — that is what the app's own
         style panel reads, so leaving it empty would look like the text was lost */
      if (typeof engine.updateDrawing === 'function') {
        engine.updateDrawing(d.id, { content: { plain: text }, style: style });
      }

      if (!text) return true;

      /* A line/shape cannot paint text, so give it a real TextDrawing. Types
         that already render their own text are left to do so. */
      var sel = window.toolManager.selectedDrawing;
      var cname = (sel && sel.constructor && sel.constructor.name) || '';
      if (!TEXT_NATIVE[cname]) attachTextDrawing(text, v);
      return true;
    } catch (e) {}
    return false;
  }

  function applyCardValues(v) {
    try {
      if (!v) return;
      /* line style -> the EXISTING panel's buttons (proven path) */
      if (v.lineStyle) {
        var group = document.getElementById('sp-style-group');
        if (group) {
          var btns = group.querySelectorAll('button');
          var wanted = String(v.lineStyle).toLowerCase();
          var idx = LINE_STYLE_ORDER.indexOf(wanted);
          var target = null;
          for (var i = 0; i < btns.length; i++) {
            var b = btns[i];
            var key = (b.dataset && (b.dataset.style || b.dataset.line || b.dataset.s)) || '';
            if (key && String(key).toLowerCase() === wanted) { target = b; break; }
          }
          if (!target && idx >= 0 && btns[idx]) target = btns[idx];
          if (target) target.click();
        }
      }
      /* text -> the engine's own updateDrawing content API */
      applyText(v);
    } catch (e) {}
  }

  function showCard(tab) {
    if (!card) {
      card = window.DrawingProps.createCard({
        title: 'Drawing',
        onOk: function (v) { applyCardValues(v); hideCard(); },
        onCancel: function () { hideCard(); }
      });
      ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
        card.addEventListener(ev, function (e) { e.stopPropagation(); });
      });
      /* The app's global keydown handler (drawings.js init) treats Delete AND
         Backspace as "delete the selected drawing". Without this guard, pressing
         Backspace to fix a typo in the Text tab DELETED THE DRAWING instead of
         erasing a character — which is also why the drawing seemed to "suddenly
         disappear". The app's listener is on window in the bubble phase, so
         stopping propagation at the card is enough, and the fix stays in this
         file. */
      var swallowEditingKeys = function (e) {
        var k = e.key;
        if (k === 'Backspace' || k === 'Delete' || k === 'Del') {
          e.stopPropagation();
        }
      };
      card.addEventListener('keydown', swallowEditingKeys);
      card.addEventListener('keyup', swallowEditingKeys);
      card.addEventListener('keypress', swallowEditingKeys);

      document.body.appendChild(tagGuarded(card));
      card.style.display = '';

      /* Text tab's colour swatch: opens its own palette and writes ONLY the text
         colour swatch, which Ok then applies via applyText(). It must never
         touch the line colour. */
      try {
        var textColorBtn = card.querySelector('#dp-text-color');
        var textSwatch = card.querySelector('#dp-text-swatch');
        if (textColorBtn && textSwatch) {
          textColorBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            var tp = window.DrawingProps.createPalette({
              color: '#d1d4dc',
              opacity: 1,
              onPick: function (c) { textSwatch.style.background = c; },
              onClose: function () { tp.remove(); }
            });
            ['pointerdown', 'mousedown', 'click'].forEach(function (ev) {
              tp.addEventListener(ev, function (ev2) { ev2.stopPropagation(); });
            });
            document.body.appendChild(tagGuarded(tp));
            var r = textColorBtn.getBoundingClientRect();
            tp.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 312)) + 'px';
            tp.style.top = Math.min(r.bottom + 6, window.innerHeight - 380) + 'px';
          });
        }
      } catch (e) {}
    }
    /* Background row: swatch opens the shade palette, slider is the shade opacity */
    try {
      if (!card.__fillWired) {
        card.__fillWired = true;
        var fBtn = card.querySelector('#dp-fill-color'), fRng = card.querySelector('#dp-fill-opacity');
        if (fBtn) fBtn.addEventListener('click', function (e) { e.stopPropagation(); openFillPalette(fBtn, true); });
        if (fRng) fRng.addEventListener('input', function () { setFill(null, parseInt(fRng.value, 10) / 100); });
      }
      syncFillUI();
    } catch (e) {}
    /* The card is now a right sidebar (like the Trade panel): it is always
       display:flex and slides in via the .is-open class. Never set display here —
       that is what stopped the transition from ever being seen. */
    card.style.display = '';
    card.style.left = '';
    card.style.right = '';
    card.style.top = '';
    card.style.bottom = '';
    card.style.width = '';
    card.style.transform = '';
    card.classList.add('is-open');
    /* Title from the CURRENT drawing. It used to be set only when the card already
       existed (from showForSelection), so the very first open always said
       "Drawing" no matter what was selected. */
    try {
      var dNow = currentDrawing();
      if (dNow) card.setTitle(prettifyType(dNow.type));
    } catch (e) {}
    /* Populate the Text tab from THIS drawing. Without this the box kept whatever
       was typed for the previously selected drawing, so pressing Ok stamped that
       text onto whatever was selected next — a silent way to corrupt a drawing. */
    try {
      var ta = card.querySelector('textarea');
      if (ta) {
        var tdNow = attachedText();
        var model = currentDrawing();
        var existing = tdNow ? (tdNow.text || '')
                             : ((model && model.content && model.content.plain) || '');
        ta.value = existing;
      }
    } catch (e) {}
    card.selectTab(tab || 'style');
  }
  function hideCard() {
    if (!card) return;
    card.classList.remove('is-open');
    card.style.transform = '';
  }

  /* ---------------------------------------------------------------------
     Placement rule: the bar takes the OHLC legend's rectangle and the legend
     is hidden, so the OHLC is REPLACED by the bar rather than partly covered.
     Same spot at every viewport width — that is what keeps mobile and desktop
     consistent. visibility (not display) so nothing reflows on deselect.
     ------------------------------------------------------------------ */
  function alignBar() {
    var lg = legend();
    if (!bar || !lg || !host) return;
    var r = lg.getBoundingClientRect();
    var h = host.getBoundingClientRect();
    bar.style.left = Math.round(r.left - h.left) + 'px';
    bar.style.top  = Math.round(r.top  - h.top)  + 'px';
  }
  function suppressLegend() {
    /* DELIBERATELY EMPTY. An earlier version hid the OHLC legend while a drawing
       was selected. The OHLC (and the ticker / LTP readout) must STAY visible and
       simply be overlapped by the bar — it should never disappear. */
    return;
  }

  /* ---------------------------------------------------------------------
     Show / hide
     ------------------------------------------------------------------ */
  /* Human names for the card title. It used to show the raw type ("trendline"). */
  var TYPE_NAMES = {
    trendline: 'Trend Line', horizontal_line: 'Horizontal Line',
    vertical_line: 'Vertical Line', horizontal_ray: 'Horizontal Ray',
    cross_line: 'Cross Line', ray: 'Ray', extended: 'Extended Line',
    infoline: 'Info Line', trend_angle: 'Trend Angle',
    channel: 'Parallel Channel', flat_top_channel: 'Flat Top Channel',
    flat_bottom_channel: 'Flat Bottom Channel', rectangle: 'Rectangle',
    circle: 'Circle', ellipse: 'Ellipse', triangle: 'Triangle', path: 'Path',
    brush: 'Brush', highlighter: 'Highlighter', text: 'Text', text_note: 'Note',
    callout: 'Callout', fib_retracement: 'Fib Retracement',
    fib_trend_ext: 'Fib Trend Extension', fib_channel: 'Fib Channel',
    fib_fan: 'Fib Fan', arrow: 'Arrow', dot: 'Dot', measure: 'Measure',
    long_position: 'Long Position', short_position: 'Short Position',
    price_range: 'Price Range', date_range: 'Date Range',
    date_price_range: 'Date and Price Range'
  };
  function prettifyType(t) {
    if (!t) return 'Drawing';
    if (TYPE_NAMES[t]) return TYPE_NAMES[t];
    var s = String(t).replace(/[_-]+/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function showForSelection() {
    if (!ensureHost()) return;
    buildBar();
    var st = currentStyle();
    bar.setWidth(st.width);
    bar.setColor(st.color);
    syncFillUI();
    bar.style.display = 'flex';
    alignBar();
    suppressLegend(true);
    var d = currentDrawing();
    if (card && d) card.setTitle(prettifyType(d.type));
    /* re-assert the label's position and angle for the newly selected drawing —
       this also restores the angle after a reload, since model.rotation is not
       in the renderer-restore allow-list */
    try { repositionAttachedText(true); } catch (e) {}
  }

  /* Every popover must be closable from one place. hideAll() previously closed
     only the bar, the palette and the card — an open ••• / width / style menu
     survived a delete and stayed on screen as a dead list. */
  function closeMenu() {
    menuKind = null;
    if (!menu) return;
    var m = menu;
    menu = null;
    try { m.remove(); } catch (e) {}
  }

  function hideAll() {
    if (bar) bar.style.display = 'none';
    if (palette) palette.style.display = 'none';
    closeMenu();
    hideCard();
    suppressLegend(false);
  }

  /* The bar must never outlive its drawing. A deletion can arrive from many
     places — the ••• menu, the left toolbar, an eraser tool, "delete all",
     undo/redo — and not all of them emit drawing:delete with a selection
     cleanup, which is why the six-option bar could linger after the drawing had
     gone. Instead of chasing every producer, the bar validates its own state on
     each render pass. It only runs while the bar is visible, so it costs nothing
     when idle. */
  function syncBarState() {
    if (!bar || bar.style.display === 'none') return;
    var tm = window.toolManager, eng = tm && tm.engine;
    var sel = tm && tm.selectedDrawing;
    if (!sel) { hideAll(); return; }
    /* Compare by ID, not identity: toolManager.selectedDrawing can be the
       renderer OR its model depending on the code path, and an identity check
       would then conclude the drawing was deleted and hide the bar on a perfectly
       valid selection. */
    var selId = sel.model ? sel.model.id : sel.id;
    var alive = false;
    if (selId && eng && eng.drawings) {
      for (var i = 0; i < eng.drawings.length; i++) {
        var d = eng.drawings[i];
        var id = d.model ? d.model.id : d.id;
        if (id === selId) { alive = true; break; }
      }
    }
    /* Gone or deselected — the bar has nothing left to act on. A HIDDEN drawing
       deliberately keeps its bar: otherwise Hide would be impossible to undo,
       because the bar is the only place "Show" can be reached. */
    if (!alive) hideAll();
  }

  /* ---------------------------------------------------------------------
     Hook the engine's own events. Poll briefly for the engine to exist, then
     attach once. Nothing else in the app is touched.
     ------------------------------------------------------------------ */
  var tries = 0;
  (function attach() {
    var tm = window.toolManager;
    var engine = tm && tm.engine;
    if (!engine || !engine.eventBus) {
      if (++tries < 100) return setTimeout(attach, 200);
      return;                                    // engine never appeared -> stay dormant
    }
    engine.eventBus.on('drawing:select', function () {
      try { showForSelection(); } catch (e) {}
    });
    engine.eventBus.on('drawing:deselect', function () {
      try { hideAll(); } catch (e) {}
    });
    engine.eventBus.on('drawing:delete', function (ev) {
      try { hideAll(); } catch (e) {}
      /* a drawing must take its attached label with it — otherwise deleting the
         line left an orphaned piece of text floating on the chart */
      try { if (ev && ev.id) deleteAttachedLabelFor(ev.id); } catch (e) {}
    });
    engine.eventBus.on('drawing:create', function () {
      try { hideAll(); } catch (e) {}
    });
    engine.eventBus.on('drawing:update', function () {
      /* moving or reshaping the line carries its attached label with it */
      try { repositionAttachedText(); } catch (e) {}
    });

    /* Hide ONLY on the engine's own deselect event. An earlier version also
       hid on document pointerdown when toolManager.selectedDrawing looked empty,
       which fired mid-drag while moving a drawing and made the bar vanish. */
    /* Escape closes the TOPMOST popover first and only then deselects. The old
       version called hideAll() straight away, which also dropped the selection —
       so closing a menu cost you the drawing too. */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var cardOpen = !!(card && card.classList.contains('is-open'));
      var palOpen = !!(palette && palette.style.display !== 'none');
      if (menu || palOpen || cardOpen) {
        closeMenu();
        if (palette) palette.style.display = 'none';
        hideCard();
        e.stopPropagation();          /* do not also deselect the drawing */
        return;
      }
      hideAll();
    }, true);

    /* ONE rAF-throttled pass for every scroll and resize. Previously every
       scroll event ran alignBar() synchronously (two forced layouts each), which
       on a phone is a layout thrash on every frame — a real source of the lag. */
    var rafPending = false;
    function scheduleLayoutPass() {
      if (rafPending) return;
      rafPending = true;
      var run = function () {
        rafPending = false;
        try {
          if (bar && bar.style.display !== 'none') {
            alignBar();
            if (palette && palette.style.display !== 'none') placeUnderBar(palette);
          }
        } catch (e) {}
      };
      if (window.requestAnimationFrame) window.requestAnimationFrame(run);
      else setTimeout(run, 16);
    }
    window.addEventListener('resize', scheduleLayoutPass);
    /* NO scroll listener. The bar is position:absolute inside the chart
       container, so it does NOT move when the page or the chart scrolls. The old
       scroll listener ran alignBar() (two forced layouts) on EVERY scroll event,
       which is a per-frame layout thrash while panning — a real source of lag.
       A ResizeObserver fires only when the chart genuinely changes size. */
    try {
      if (window.ResizeObserver) {
        var hostEl = ensureHost();
        if (hostEl) new ResizeObserver(scheduleLayoutPass).observe(hostEl);
      }
    } catch (e) {}

    /* SMOOTH FOLLOW. The label must travel WITH the line, not jump when the drag
       ends. Hooking the engine's own render pass guarantees the label is moved in
       the SAME frame the line is drawn — no extra redraw, no listener-order
       dependence, and it works for every drag path (body drag, handle drag,
       auto-scroll, touch). It runs before the draw, so the label is painted at
       its new position immediately. */
    try {
      if (typeof engine.render === 'function') {
        var origRender = engine.render;
        engine.render = function () {
          /* the bar validates its own state every frame, so it can never linger
             after a delete that did not emit an event */
          try { syncBarState(); } catch (e) {}
          try { repositionAttachedText(false, true); } catch (e) {}
          return origRender.apply(engine, arguments);
        };
      }
    } catch (e) {}

    /* Double-click a selected drawing to edit its attached label IN PLACE, the way
       every other charting tool behaves. The engine already provides an inline
       text editor (the Text tool uses it via TextDrawing.onDoubleClick); a
       trendline simply had no handler of its own. If the drawing has no label
       yet, the settings card opens on its Text tab with the field focused. */
    var ccEl = document.getElementById('chart-container');
    if (ccEl) {
      ccEl.addEventListener('dblclick', function (ev) {
        try {
          var tm2 = window.toolManager, eng2 = tm2 && tm2.engine;
          var sel2 = tm2 && tm2.selectedDrawing;
          if (!eng2 || !sel2) return;
          /* text-native drawings already handle their own double-click */
          var cname2 = (sel2.constructor && sel2.constructor.name) || '';
          if (TEXT_NATIVE[cname2]) return;

          var td2 = attachedText();
          var cs2 = tm2.getChartState ? tm2.getChartState() : null;
          if (td2 && cs2 && eng2.textEditor && typeof eng2.textEditor.edit === 'function') {
            var ps2 = td2.getPixels ? td2.getPixels(cs2) : null;
            var px2 = ps2 && ps2.length ? ps2[0] : null;
            if (px2) {
              ev.stopPropagation();
              td2._userEdited = true;
              eng2.textEditor.edit(td2.model ? td2.model.id : td2.id, td2, px2);
              return;
            }
          }
          ev.stopPropagation();
          showCard('text');
          var ta2 = card && card.querySelector('textarea');
          if (ta2) setTimeout(function () { try { ta2.focus(); ta2.select(); } catch (e) {} }, 60);
        } catch (e) {}
      }, false);
    }

    /* Any open popover closes on the next pointerdown OUTSIDE it. The bar, the
       pads and the card all stop propagation themselves, so a bubble-phase
       listener here only ever sees genuine outside clicks. Without this, an open
       ••• / width / style menu stayed on screen until an item was picked. */
    document.addEventListener('pointerdown', function (e) {
      try {
        var t = e.target;
        if (t && t.closest && t.closest('.dp-menu, .dp-palette, .dp-bar, .dp-card')) return;
        closeMenu();
        if (palette) palette.style.display = 'none';
      } catch (err) {}
    }, false);

    /* After any interaction: settle the label, and make sure no drawing was left
       with unusable coordinates. */
    var afterInteraction = function () {
      try { repositionAttachedText(true); } catch (e) {}
      try { guardCoords(); } catch (e) {}
    };
    document.addEventListener('pointerup', afterInteraction, true);
    document.addEventListener('touchend', afterInteraction, true);
    document.addEventListener('pointercancel', afterInteraction, true);

    /* if a drawing is already selected when we attach, reflect it */
    try { if (window.toolManager && window.toolManager.selectedDrawing) showForSelection(); } catch (e) {}
  })();
})();
