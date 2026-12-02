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

    init().then(function () {
      var uv = window.__uv$config;
      setMsg('', '');
      showFrame(true);
      frame.src = uv.prefix + uv.encodeUrl(target);
    }).catch(function (err) {
      showFrame(false);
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

  SHORTCUTS.forEach(function (s) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cxz-br-tile';
    b.textContent = s.name;
    b.addEventListener('click', function () { go(s.url); });
    tiles.appendChild(b);
  });

  frame.addEventListener('load', syncAddress);
  setInterval(syncAddress, 1000);

  input.addEventListener('focus', function () { input.select(); });
})();
