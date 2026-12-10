/* ==========================================================
   LEVERAGE — per-tool style memory (TradingView behaviour)
   When you change a drawing's colour / width / line style / fill, the next
   drawing made with the SAME tool starts with that style. The defaults stay
   changeable per drawing; this only remembers the last choice per tool.
   Hooks: UndoManager.pushCommand('restyle') to learn, ToolManager creation to apply.
   ========================================================== */
(function () {
  'use strict';
  var KEY = 'leverage_tool_styles_v1';
  var FIELDS = ['colorSet', 'color', 'width', 'lineDash', 'opacity', 'fillColor', 'fillOpacity', 'fontSize', 'textColor', 'bold', 'italic', 'background', 'lineStyle'];

  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function save(m) { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch (e) {} }
  function nameOf(d) { return d && d.constructor && d.constructor.name; }

  function remember(d) {
    var n = nameOf(d);
    if (!n || !d.style) return;
    var m = load(), s = {};
    FIELDS.forEach(function (k) { if (d.style[k] !== undefined) s[k] = d.style[k]; });
    m[n] = s;
    save(m);
  }

  function apply(d) {
    var n = nameOf(d), m = load();
    if (!n || !m[n] || !d.style) return;
    FIELDS.forEach(function (k) { if (m[n][k] !== undefined) d.style[k] = m[n][k]; });
  }

  function hook() {
    var tm = window.toolManager, eng = tm && tm.engine, um = eng && eng.undoManager;
    if (!um || um.__styleMemory) return !!um;
    var orig = um.pushCommand.bind(um);
    um.pushCommand = function (type) {
      var r = orig.apply(null, arguments);
      if (type === 'restyle') { try { remember(tm.selectedDrawing); } catch (e) {} }
      return r;
    };
    um.__styleMemory = true;
    return true;
  }

  window.ToolStyleMemory = { apply: apply, remember: remember, reset: function () { try { localStorage.removeItem(KEY); } catch (e) {} } };
  var tries = 0, iv = setInterval(function () { if (hook() || ++tries > 60) clearInterval(iv); }, 250);
})();
