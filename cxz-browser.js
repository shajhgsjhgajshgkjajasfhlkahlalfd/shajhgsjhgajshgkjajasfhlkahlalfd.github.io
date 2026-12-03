/* Classroom-X-Zone: Browser app (Ultraviolet + Wisp)
 *
 * Wires up the #browser window. Nothing is loaded or registered until the person
 * actually opens a page in it, so the rest of the site is unaffected.
 * Settings come from cxz-proxy-config.js (written by build-frontend-assets.mjs).
 */
(function () {
  'use strict';

  var root = document.getElementById('browser');
  if (!root) return;

  // ---- Settings you may want to change ------------------------------------
  var SEARCH_URL = 'https://duckduckgo.com/?q=';
  var SHORTCUTS = [
    { name: 'DuckDuckGo', url: 'https://duckduckgo.com/' },
    { name: 'Wikipedia', url: 'https://www.wikipedia.org/' },
    { name: 'Google', url: 'https://www.google.com/' },
    { name: 'YouTube', url: 'https://www.youtube.com/' }
  ];
  // Games whose address is on one of these hosts open through the proxy
  // (subdomains included). Example: ['blocked-games.example', 'cdn.example.net'].
  // A single game can also opt in by ending its address with #proxy.
  var PROXY_HOSTS = [];
  // --------------------------------------------------------------------------

  var cfg = window.CXZ_PROXY || null;
  var base = cfg && cfg.base ? cfg.base : '/';

  var frame = root.querySelector('#cxz-br-frame');
  var input = root.querySelector('#cxz-br-input');
  var form = root.querySelector('#cxz-br-form');
  var start = root.querySelector('#cxz-br-start');
  var startForm = root.querySelector('#cxz-br-start-form');
  var startInput = root.querySelector('#cxz-br-start-input');
  var tiles = root.querySelector('#cxz-br-tiles');
  var msg = root.querySelector('#cxz-br-msg');
  var retry = root.querySelector('#cxz-br-retry');

  var ready = null;       // Promise while/after the proxy is set up
  var lastTarget = '';    // last address we navigated to

  // ---- Small helpers ------------------------------------------------------

  function setMsg(text, kind) {
    msg.textContent = text || '';
    msg.className = 'cxz-br-msg' + (kind ? ' ' + kind : '');
    retry.hidden = kind !== 'err';
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
  }

  // Turns what the person typed into an http(s) address, or a search.
  function normalize(raw) {
    var text = String(raw || '').trim();
    if (!text) return null;

    // Anything with a space is a search.
    if (!/\s/.test(text)) {
      if (/^https?:\/\//i.test(text)) return text;
      if (/^(javascript|data|file|blob|about|chrome|vbscript|mailto|tel):/i.test(text)) {
        return { error: 'Only http and https addresses work here.' };
      }
      // "example.com" or "example.com/page" (with an optional port).
      if (/^[^\s/:?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(text)) return 'https://' + text;
    }

    return SEARCH_URL + encodeURIComponent(text);
  }

  // ---- Proxy setup (runs once, on first use) ------------------------------

  // Checks that the backend answers before we spend time on the rest.
  function probeBackend(url) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var ws;
      var timer = setTimeout(function () { finish(new Error('timeout')); }, 7000);

      function finish(err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.close(); } catch (e) {}
        if (err) reject(err); else resolve();
      }

      try { ws = new WebSocket(url); } catch (e) { return finish(e); }
      ws.onopen = function () { finish(); };
      ws.onerror = function () { finish(new Error('unreachable')); };
    }).catch(function () {
      throw new Error('Can\u2019t reach the proxy server. Check that the backend is running and that this site is in its allowed origins, then try again.');
    });
  }

  function waitActive(reg) {
    return new Promise(function (resolve, reject) {
      var sw = reg.active || reg.waiting || reg.installing;
      if (!sw) return reject(new Error('The service worker did not start.'));
      if (sw.state === 'activated') return resolve(reg);

      var timer = setTimeout(function () {
        reject(new Error('The service worker took too long to start. Reload the page and try again.'));
      }, 10000);

      sw.addEventListener('statechange', function () {
        if (sw.state === 'activated') { clearTimeout(timer); resolve(reg); }
        else if (sw.state === 'redundant') { clearTimeout(timer); reject(new Error('The service worker failed to install.')); }
      });
    });
  }

  function registerWorker() {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) {
      return Promise.reject(new Error('The browser needs HTTPS and service worker support. If this page is opened in a cloaked or about:blank tab, open the site normally instead.'));
    }
    return navigator.serviceWorker.register(base + 'sw.js', { scope: base })
      .then(waitActive)
      .catch(function (err) {
        if (err && /HTTPS|service worker/i.test(err.message)) throw err;
        throw new Error('Could not start the service worker (' + (err && err.message || 'unknown error') + ').');
      });
  }

  function init() {
    if (ready) return ready;

    ready = Promise.resolve()
      .then(function () {
        if (!cfg || !cfg.wisp) throw new Error('The browser is not set up yet. Add cxz-proxy-config.js to the site.');
      })
      .then(function () { return probeBackend(cfg.wisp); })
      .then(function () {
        return Promise.all([
          loadScript(base + 'baremux/index.js'),
          loadScript(base + 'uv/uv.bundle.js').then(function () { return loadScript(base + 'uv/uv.config.js'); })
        ]);
      })
      .then(registerWorker)
      .then(function () {
        var conn = new window.BareMux.BareMuxConnection(base + 'baremux/worker.js');
        if (cfg.transport === 'libcurl') {
          // libcurl takes the address as "websocket" in newer versions, "wisp" in older ones.
          return conn.setTransport(base + 'libcurl/index.mjs', [{ websocket: cfg.wisp, wisp: cfg.wisp }]);
        }
        return conn.setTransport(base + 'epoxy/index.mjs', [{ wisp: cfg.wisp }]);
      });

    ready.catch(function () { ready = null; }); // allow another try after a failure
    return ready;
  }

  // ---- Navigation ---------------------------------------------------------

  function showFrame(show) {
    frame.hidden = !show;
    start.hidden = show;
  }

  function go(raw) {
    var target = normalize(raw);
    if (!target) return;
    if (typeof target === 'object') { showFrame(false); setMsg(target.error, 'err'); return; }

    lastTarget = target;
    input.value = target;
    showFrame(false);
    setMsg('Connecting\u2026', 'busy');
    root.classList.add('cxz-br-loading');

    init().then(function () {
      var uv = window.__uv$config;
      setMsg('', '');
      showFrame(true);
      frame.src = uv.prefix + uv.encodeUrl(target);
    }).catch(function (err) {
      showFrame(false);
      root.classList.remove('cxz-br-loading');
      setMsg(err.message, 'err');
    });
  }

  // Keeps the address bar showing the real address, not the proxied one.
  function syncAddress() {
    if (frame.hidden || document.activeElement === input) return;
    try {
      var uv = window.__uv$config;
      var href = frame.contentWindow.location.href;
      var at = href.indexOf(uv.prefix);
      if (at === -1) return;
      var real = uv.decodeUrl(href.slice(at + uv.prefix.length));
      if (real) input.value = real;
    } catch (e) { /* frame not ready or cross-origin: leave as is */ }
  }

  function home() {
    frame.src = 'about:blank';
    root.classList.remove('cxz-br-loading');
    showFrame(false);
    setMsg('', '');
    input.value = '';
    startInput.focus();
  }

  function history(dir) {
    try { frame.contentWindow.history[dir](); } catch (e) {}
  }

  function reload() {
    if (frame.hidden) { if (lastTarget) go(lastTarget); return; }
    try { frame.contentWindow.location.reload(); } catch (e) { go(lastTarget); }
  }

  // ---- API for the game player --------------------------------------------

  var PROXY_PREFIX = base + 'uv/service/';

  function parseHttp(url) {
    try {
      var u = new URL(url, window.location.href);
      return /^https?:$/.test(u.protocol) ? u : null;
    } catch (e) { return null; }
  }

  // True when a game address should open through the proxy: it ends in #proxy,
  // or its host is listed in PROXY_HOSTS. The site's own files never do.
  function shouldProxy(url) {
    if (!cfg) return false;
    var u = parseHttp(url);
    if (!u || u.origin === window.location.origin) return false;
    if (/^#(cxz-)?proxy$/i.test(u.hash)) return true;
    return PROXY_HOSTS.some(function (h) {
      h = String(h).toLowerCase();
      return u.hostname === h || u.hostname.endsWith('.' + h);
    });
  }

  // Resolves to the proxied address to put in an iframe (sets the proxy up first if needed).
  function frameURL(url) {
    var u = parseHttp(url);
    if (!u) return Promise.reject(new Error('Not an http(s) address.'));
    if (/^#(cxz-)?proxy$/i.test(u.hash)) u.hash = '';
    return init().then(function () {
      var uv = window.__uv$config;
      return uv.prefix + uv.encodeUrl(u.href);
    });
  }

  window.CXZProxy = {
    shouldProxy: shouldProxy,
    frameURL: frameURL,
    open: function (url) { if (window.OS && typeof window.OS.open === 'function') window.OS.open('browser'); go(url); },
    isProxied: function (url) { return String(url).indexOf(PROXY_PREFIX) === 0; }
  };

  // ---- Wire up the UI -----------------------------------------------------

  form.addEventListener('submit', function (e) { e.preventDefault(); go(input.value); input.blur(); });
  startForm.addEventListener('submit', function (e) { e.preventDefault(); go(startInput.value); startInput.value = ''; });
  retry.addEventListener('click', function () { go(lastTarget || startInput.value); });

  root.querySelectorAll('[data-br]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var act = btn.getAttribute('data-br');
      if (act === 'back') history('back');
      else if (act === 'forward') history('forward');
      else if (act === 'reload') reload();
      else if (act === 'home') home();
    });
  });

  var TILE_COLORS = ['linear-gradient(135deg,#ff9f0a,#ff6a3d)', 'linear-gradient(135deg,#5e5ce6,#8e7bff)', 'linear-gradient(135deg,#30d158,#0fa968)', 'linear-gradient(135deg,#0a84ff,#4cc2ff)'];
  SHORTCUTS.forEach(function (s) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cxz-br-tile';
    var ico = document.createElement('span');
    ico.className = 'cxz-br-ico';
    ico.textContent = s.name.charAt(0);
    ico.style.background = TILE_COLORS[SHORTCUTS.indexOf(s) % TILE_COLORS.length];
    var label = document.createElement('span');
    label.textContent = s.name;
    b.appendChild(ico);
    b.appendChild(label);
    b.addEventListener('click', function () { go(s.url); });
    tiles.appendChild(b);
  });

  frame.addEventListener('load', function () { root.classList.remove('cxz-br-loading'); syncAddress(); });
  setInterval(syncAddress, 1000);

  input.addEventListener('focus', function () { input.select(); });

  // ---- DevTools: Console, Elements and Network for the page in the frame ----
  // The proxied page is served from this site's own origin, so it can be inspected directly.
  // Toggle with the toolbar button, F12 or Ctrl/Cmd+Shift+I.
  (function devtools() {
    var view = root.querySelector('.cxz-br-view');
    var bar = root.querySelector('.cxz-br-bar');
    if (!view || !bar) return;

    var curWin = null, logs = [], nets = [], tab = 'console', height = 260;
    var opened = new WeakSet(), sel = null, selOld = '', hist = [], hi = 0, pending = false;

    var style = document.createElement('style');
    style.textContent =
      '.cxz-dt{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;background:#1e1e20;color:#e6e6e6;font:12px/1.45 ui-monospace,Menlo,Consolas,monospace;border-top:1px solid #3a3a3c;z-index:5}' +
      '.cxz-dt[hidden]{display:none}.cxz-dt-grip{position:absolute;top:-4px;left:0;right:0;height:8px;cursor:ns-resize;z-index:1}' +
      '.cxz-dt-head{display:flex;align-items:center;background:#2a2a2d;padding:0 4px;flex:0 0 auto}.cxz-dt-sp{flex:1}' +
      '.cxz-dt button{font:inherit;border:0;background:transparent;color:#a8a8ad;padding:5px 10px;cursor:pointer;border-bottom:2px solid transparent}' +
      '.cxz-dt button:hover{color:#fff}.cxz-dt button[aria-selected=true]{color:#fff;border-bottom-color:#0a84ff}.cxz-dt button[hidden]{display:none}' +
      '.cxz-dt-body{flex:1;min-height:0;overflow:auto}.cxz-dt-line{padding:2px 8px;border-bottom:1px solid #2c2c2e;white-space:pre-wrap;word-break:break-word}' +
      '.cxz-dt-line.warn{background:#332b00;color:#ffd60a}.cxz-dt-line.error{background:#2d0f0f;color:#ff6961}.cxz-dt-line.in,.cxz-dt-line.sys{color:#8e8e93}.cxz-dt-line.sys{font-style:italic}' +
      '.cxz-dt-in{display:flex;border-top:1px solid #3a3a3c;flex:0 0 auto}.cxz-dt-in:before{content:">";color:#0a84ff;padding:4px 0 0 8px}' +
      '.cxz-dt-in input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:inherit;font:inherit;padding:4px 8px}' +
      '.cxz-dt-row{cursor:pointer;white-space:nowrap;padding:1px 8px}.cxz-dt-row:hover{background:#2c2c2e}.cxz-dt-row.sel{background:#0a3a6b}' +
      '.cxz-dt .t{color:#7ec0ff}.cxz-dt .a{color:#ffb86c}.cxz-dt .v{color:#8fd694}' +
      '.cxz-dt-foot{padding:3px 8px;border-top:1px solid #3a3a3c;color:#a8a8ad;flex:0 0 auto}' +
      '.cxz-dt-net{display:grid;grid-template-columns:48px 56px 84px minmax(0,1fr) 64px;gap:8px;padding:2px 8px;border-bottom:1px solid #2c2c2e}' +
      '.cxz-dt-net span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cxz-dt-net.hd{color:#8e8e93;position:sticky;top:0;background:#2a2a2d}' +
      '.cxz-dt-net .bad{color:#ff6961}';
    document.head.appendChild(style);

    function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

    var panel = h('div', 'cxz-dt'), grip = h('div', 'cxz-dt-grip'), head = h('div', 'cxz-dt-head');
    var body = h('div', 'cxz-dt-body'), foot = h('div', 'cxz-dt-foot'), inRow = h('div', 'cxz-dt-in'), cmd = h('input');
    panel.hidden = true; foot.hidden = true;
    cmd.type = 'text'; cmd.placeholder = 'Run JavaScript in the page'; cmd.spellcheck = false; cmd.autocomplete = 'off';
    inRow.appendChild(cmd);

    var tabs = {};
    [['console', 'Console'], ['elements', 'Elements'], ['network', 'Network']].forEach(function (t) {
      var b = h('button', '', t[1]); b.type = 'button';
      b.addEventListener('click', function () { tab = t[0]; render(); });
      tabs[t[0]] = b; head.appendChild(b);
    });
    head.appendChild(h('span', 'cxz-dt-sp'));
    var clearBtn = h('button', '', 'Clear'), refreshBtn = h('button', '', 'Refresh'), closeBtn = h('button', '', '\u2715');
    [clearBtn, refreshBtn, closeBtn].forEach(function (b) { b.type = 'button'; head.appendChild(b); });
    clearBtn.addEventListener('click', function () {
      if (tab === 'console') logs = [];
      else if (tab === 'network') { nets = []; try { curWin.performance.clearResourceTimings(); } catch (e) {} }
      render();
    });
    refreshBtn.addEventListener('click', render);
    closeBtn.addEventListener('click', function () { setOpen(false); });
    [grip, head, body, foot, inRow].forEach(function (e) { panel.appendChild(e); });
    view.appendChild(panel);

    var toggleBtn = h('button', 'cxz-br-btn');
    toggleBtn.type = 'button'; toggleBtn.title = 'Developer tools (F12)'; toggleBtn.setAttribute('aria-label', 'Developer tools');
    toggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>';
    toggleBtn.addEventListener('click', function () { setOpen(panel.hidden); });
    bar.appendChild(toggleBtn);

    // ---- helpers ----
    function realURL(u) {
      u = String(u);
      try {
        var uv = window.__uv$config, i = uv ? u.indexOf(uv.prefix) : -1;
        if (i > -1) { var d = uv.decodeUrl(u.slice(i + uv.prefix.length)); if (d) return d; }
      } catch (e) {}
      return u;
    }
    function fmt(v) {
      if (typeof v === 'string') return v;
      try {
        if (v && typeof v === 'object') {
          if (typeof v.stack === 'string' && typeof v.message === 'string') return v.stack;
          if (v.nodeType) return '<' + String(v.nodeName).toLowerCase() + '>';
          var seen = [];
          return JSON.stringify(v, function (k, x) {
            if (typeof x === 'function') return '[Function]';
            if (x && typeof x === 'object') { if (seen.indexOf(x) > -1) return '[Circular]'; seen.push(x); }
            return x;
          }, 1).slice(0, 2000);
        }
      } catch (e) {}
      return String(v);
    }
    function schedule() {
      if (pending) return; pending = true;
      requestAnimationFrame(function () { pending = false; if (tab !== 'elements') render(); });
    }
    function push(kind, args) {
      logs.push({ k: kind, t: args.map(fmt).join(' ') });
      if (logs.length > 500) logs.shift();
      schedule();
    }

    // ---- hooks into the page ----
    function isToggle(e) { return e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && /^[ij]$/i.test(e.key)); }
    function hook(w) {
      w.__cxzDT = 1;
      curWin = w; logs = []; nets = []; sel = null;
      push('sys', ['Page: ' + realURL(w.location.href)]);
      ['log', 'info', 'warn', 'error', 'debug'].forEach(function (k) {
        var o = w.console[k];
        w.console[k] = function () { push(k === 'debug' ? 'log' : k, [].slice.call(arguments)); return o.apply(this, arguments); };
      });
      w.addEventListener('error', function (ev) { push('error', [ev.message + (ev.filename ? ' (' + realURL(ev.filename) + ':' + ev.lineno + ')' : '')]); });
      w.addEventListener('unhandledrejection', function (ev) { push('error', ['Unhandled promise rejection: ' + fmt(ev.reason)]); });
      w.addEventListener('keydown', function (ev) { if (isToggle(ev)) { ev.preventDefault(); setOpen(panel.hidden); } }, true);

      var f = w.fetch;
      if (f) w.fetch = function (input, init) {
        var e = { m: String((init && init.method) || (input && input.method) || 'GET').toUpperCase(), u: realURL(input && input.url || input), s: '...', t: performance.now() };
        nets.push(e); schedule();
        return f.apply(this, arguments).then(function (r) { e.s = r.status; e.d = Math.round(performance.now() - e.t); schedule(); return r; },
          function (err) { e.s = 'failed'; e.d = Math.round(performance.now() - e.t); schedule(); throw err; });
      };
      var P = w.XMLHttpRequest && w.XMLHttpRequest.prototype;
      if (P) {
        var open = P.open, send = P.send;
        P.open = function (m, u) { this.__cxz = { m: String(m).toUpperCase(), u: realURL(u), s: '...' }; return open.apply(this, arguments); };
        P.send = function () {
          var x = this, e = x.__cxz;
          if (e) {
            e.t = performance.now(); nets.push(e);
            x.addEventListener('loadend', function () { e.s = x.status || 'failed'; e.d = Math.round(performance.now() - e.t); schedule(); });
            schedule();
          }
          return send.apply(this, arguments);
        };
      }
    }
    setInterval(function () {
      try {
        var w = frame.contentWindow;
        if (w && !w.__cxzDT && w.location.href !== 'about:blank') hook(w);
      } catch (e) { /* frame not ready */ }
    }, 120);
    frame.addEventListener('load', function () { if (!panel.hidden) render(); });
    root.addEventListener('keydown', function (e) { if (isToggle(e)) { e.preventDefault(); setOpen(panel.hidden); } }, true);

    // ---- console ----
    cmd.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        var code = cmd.value.trim(); if (!code) return;
        hist.push(code); hi = hist.length; cmd.value = ''; push('in', [code]);
        if (!curWin) { push('error', ['No page is loaded.']); return; }
        try { push('out', [curWin.eval(code)]); } catch (err) { push('error', [err]); }
      } else if (e.key === 'ArrowUp' && hi > 0) { cmd.value = hist[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { hi = Math.min(hi + 1, hist.length); cmd.value = hist[hi] || ''; e.preventDefault(); }
    });
    function renderConsole() {
      body.textContent = '';
      if (!logs.length) body.appendChild(h('div', 'cxz-dt-line sys', 'Console output from the page appears here.'));
      logs.forEach(function (l) { body.appendChild(h('div', 'cxz-dt-line ' + l.k, (l.k === 'out' ? '< ' : l.k === 'in' ? '> ' : '') + l.t)); });
      body.scrollTop = body.scrollHeight;
    }

    // ---- elements ----
    function select(n) {
      try { if (sel && sel.style) sel.style.outline = selOld; } catch (e) {}
      sel = n;
      if (n.style) { selOld = n.style.outline; n.style.outline = '2px solid #0a84ff'; }
      try { curWin.$0 = n; } catch (e) {}
      foot.textContent = '$0 = ' + n.localName + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/).join('.') : '');
    }
    function tag(n) {
      var s = h('span');
      s.appendChild(h('span', 't', '<' + n.localName));
      [].slice.call(n.attributes).slice(0, 4).forEach(function (a) {
        s.appendChild(h('span', 'a', ' ' + a.name));
        s.appendChild(h('span', 'v', '="' + realURL(a.value).slice(0, 70) + '"'));
      });
      s.appendChild(h('span', 't', '>'));
      return s;
    }
    function node(n, depth) {
      var row = h('div', 'cxz-dt-row' + (n === sel ? ' sel' : ''));
      row.style.paddingLeft = (8 + depth * 14) + 'px';
      if (n.nodeType === 3) { row.textContent = '"' + n.nodeValue.trim().slice(0, 120) + '"'; row.style.color = '#a8a8ad'; body.appendChild(row); return; }
      var kids = [].filter.call(n.childNodes, function (c) { return c.nodeType === 1 || (c.nodeType === 3 && c.nodeValue.trim()); });
      var isOpen = opened.has(n);
      row.appendChild(h('span', '', kids.length ? (isOpen ? '\u25BE ' : '\u25B8 ') : '  '));
      row.appendChild(tag(n));
      row.addEventListener('click', function () {
        select(n);
        if (kids.length) { if (isOpen) opened['delete'](n); else opened.add(n); }
        var top = body.scrollTop; renderEls(); body.scrollTop = top;
      });
      body.appendChild(row);
      if (isOpen) kids.slice(0, 200).forEach(function (c) { node(c, depth + 1); });
    }
    function renderEls() {
      body.textContent = '';
      var d = null; try { d = curWin && curWin.document; } catch (e) {}
      if (!d || !d.documentElement) { body.appendChild(h('div', 'cxz-dt-line sys', 'No page is loaded.')); return; }
      node(d.documentElement, 0);
    }

    // ---- network ----
    function renderNet() {
      body.textContent = '';
      var rows = nets.slice();
      try {
        curWin.performance.getEntriesByType('resource').forEach(function (r) {
          if (/fetch|xmlhttp/.test(r.initiatorType)) return;
          rows.push({ m: 'GET', s: '', ty: r.initiatorType, u: realURL(r.name), d: Math.round(r.duration) });
        });
      } catch (e) {}
      var hd = h('div', 'cxz-dt-net hd');
      ['Method', 'Status', 'Type', 'Name', 'Time'].forEach(function (c) { hd.appendChild(h('span', '', c)); });
      body.appendChild(hd);
      if (!rows.length) body.appendChild(h('div', 'cxz-dt-line sys', 'Requests made by the page appear here.'));
      rows.forEach(function (r) {
        var line = h('div', 'cxz-dt-net'), bad = r.s === 'failed' || r.s >= 400;
        var name = h('span', '', r.u); name.title = r.u;
        line.appendChild(h('span', '', r.m));
        line.appendChild(h('span', bad ? 'bad' : '', r.s));
        line.appendChild(h('span', '', r.ty || 'fetch/xhr'));
        line.appendChild(name);
        line.appendChild(h('span', '', r.d != null ? r.d + ' ms' : ''));
        body.appendChild(line);
      });
    }

    // ---- panel ----
    function render() {
      if (panel.hidden) return;
      Object.keys(tabs).forEach(function (k) { tabs[k].setAttribute('aria-selected', String(k === tab)); });
      inRow.hidden = tab !== 'console'; foot.hidden = tab !== 'elements';
      refreshBtn.hidden = tab === 'console';
      if (tab === 'console') renderConsole(); else if (tab === 'elements') renderEls(); else renderNet();
    }
    function setOpen(open) {
      panel.hidden = !open;
      panel.style.height = height + 'px';
      frame.style.height = open ? 'calc(100% - ' + height + 'px)' : '';
      render();
      if (open && tab === 'console') cmd.focus();
    }
    grip.addEventListener('pointerdown', function (e) { e.preventDefault(); grip.setPointerCapture(e.pointerId); frame.style.pointerEvents = 'none'; });
    grip.addEventListener('pointermove', function (e) {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      var r = view.getBoundingClientRect();
      height = Math.round(Math.max(110, Math.min(r.height - 80, r.bottom - e.clientY)));
      panel.style.height = height + 'px'; frame.style.height = 'calc(100% - ' + height + 'px)';
    });
    ['pointerup', 'pointercancel'].forEach(function (n) { grip.addEventListener(n, function () { frame.style.pointerEvents = ''; }); });
  })();
})();
