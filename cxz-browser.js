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
  { name: 'Bing', url: 'https://www.bing.com/' },
  { name: 'Duck AI', url: 'https://www.duck.ai/' }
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

  var view = root.querySelector('.cxz-br-view');

  // ---- Tabs and cxz:// pages ----------------------------------------------

  var ENGINES = {
    duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q='],
    google: ['Google', 'https://www.google.com/search?q='],
    bing: ['Bing', 'https://www.bing.com/search?q='],
    brave: ['Brave Search', 'https://search.brave.com/search?q=']
  };
  var PREFS_KEY = 'cxz-browser-prefs', TABS_KEY = 'cxz-browser-tabs';
  var prefs = { engine: '', restore: true };
  try { var sp = JSON.parse(localStorage.getItem(PREFS_KEY)); if (sp) { prefs.engine = sp.engine || ''; prefs.restore = sp.restore !== false; } } catch (e) {}
  function savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {} }
  if (ENGINES[prefs.engine]) SEARCH_URL = ENGINES[prefs.engine][1];

  var SYSTEM_PANES = [['account', 'Account'], ['appearance', 'Appearance'], ['wallpaper', 'Wallpaper'], ['desktop', 'Desktop & Dock'], ['privacy', 'Privacy & Cloaking'], ['startup', 'Startup'], ['sound', 'Sound'], ['gaming', 'Gaming'], ['launcher', 'Launcher & Backup'], ['about', 'About']];

  var tabs = [], activeTab = null;
  function cur() { return activeTab; }

  var strip = document.createElement('div');
  strip.className = 'cxz-tabs';
  strip.setAttribute('role', 'tablist');
  root.querySelector('.win-main').insertBefore(strip, view);

  var internalEl = document.createElement('div');
  internalEl.className = 'cxz-br-internal';
  internalEl.hidden = true;
  view.appendChild(internalEl);

  var tabStyle = document.createElement('style');
  tabStyle.textContent =
    '.cxz-tabs{display:flex;align-items:flex-end;gap:2px;padding:5px 8px 0;overflow-x:auto;scrollbar-width:none;flex:0 0 auto;border-bottom:.5px solid var(--line)}' +
    '.cxz-tabs::-webkit-scrollbar{display:none}' +
    '.cxz-tab{display:flex;align-items:center;gap:6px;min-width:90px;max-width:200px;flex:1 1 160px;height:28px;padding:0 5px 0 10px;border-radius:8px 8px 0 0;color:var(--ink-2);font-size:12px;cursor:default;user-select:none}' +
    '.cxz-tab:hover{background:var(--fill-2)}' +
    '.cxz-tab[aria-selected=true]{background:var(--fill-2);color:var(--ink);font-weight:600}' +
    '.cxz-tab .tt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.cxz-tab.loading .tt:before{content:"";display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:50%;border:2px solid var(--ink-3);border-top-color:var(--accent-color);animation:cxzBrSpin .7s linear infinite}' +
    '.cxz-tab .tx{width:18px;height:18px;border:0;border-radius:50%;background:none;color:inherit;padding:0;font-size:14px;line-height:1;opacity:.7;cursor:pointer}' +
    '.cxz-tab .tx:hover{background:var(--fill-3);opacity:1}' +
    '.cxz-tab-new{flex:0 0 auto;width:24px;height:24px;margin:0 0 2px 4px;border:0;border-radius:50%;background:none;color:var(--ink-2);font-size:17px;line-height:1;padding:0;cursor:pointer}' +
    '.cxz-tab-new:hover{background:var(--fill-2);color:var(--ink)}' +
    '.cxz-br-internal{position:absolute;inset:0;overflow:auto;padding:26px 22px;background:var(--win-solid)}' +
    '.cxz-br-internal[hidden]{display:none}' +
    '.cxz-br-internal .wrapi{max-width:640px;margin:0 auto}' +
    '.cxz-br-internal h2{margin:0 0 14px;font-size:20px;font-weight:700}';
  document.head.appendChild(tabStyle);

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

 // Custom CXZ browser URLs
function parseInternal(raw) {
  var m = /^(?:cxz|nebula):\/\/([a-z0-9-]*)\/?([a-z0-9-]*)$/i.exec(
    String(raw || '').trim()
  );

  if (!m) return null;

  var name = (m[1] || '').toLowerCase();
  var sec = (m[2] || '').toLowerCase();

  if (name === 'new-tab') {
    return { name: 'new-tab', sec: '' };
  }

  if (name === 'home' || name === 'newtab' || name === '') {
    return { name: 'home', sec: '' };
  }

  if (name === 'settings') {
    return { name: 'settings', sec: '' };
  }

  return { name: name, sec: sec };
}
  function openApp(id) {
    if (typeof window.switchTab === 'function') window.switchTab(id);
    else if (window.OS && typeof window.OS.open === 'function') window.OS.open(id);
  }
  function openSystem(sec) {
    if (window.OS && typeof window.OS.open === 'function') window.OS.open('settings');
    if (sec && window.Settings && typeof window.Settings.show === 'function') setTimeout(function () { window.Settings.show(sec); }, 60);
  }

  function openInternal(p) {
  // Open a genuinely new browser tab
  if (p.name === 'new-tab') {
    newTab();
    return;
  }

  // Return to the New Tab page in the current tab
  if (p.name === 'home' || p.name === 'newtab') {
    home();
    return;
  }

  // Open Browser Settings
  var t = cur();

  if (t && t.kind !== 'internal') {
    t.prev = t.url || '';
  }

  var url = 'cxz://' + p.name;

  var titles = {
    settings: 'Browser Settings'
  };

  if (t) {
    t.url = url;
    t.last = '';
    t.title = titles[p.name] || 'Not found';
    t.loading = false;
  }

  lastTarget = '';
  root.classList.remove('cxz-br-loading');
  setMsg('', '');

  renderInternal(p);
  setView('internal');

  input.value = url;

  renderTabs();
  saveTabs();
}
  function renderInternal(p) {
    if (p.name === 'settings') {
      var opts = Object.keys(ENGINES).map(function (k) {
        return '<option value="' + k + '"' + (SEARCH_URL === ENGINES[k][1] ? ' selected' : '') + '>' + ENGINES[k][0] + '</option>';
      }).join('');
      var panes = SYSTEM_PANES.map(function (s) {
        return '<div class="row"><div class="rl">' + s[1] + '<small>cxz://system/' + s[0] + '</small></div><button class="btn" type="button" data-pane="' + s[0] + '">Open</button></div>';
      }).join('');
      internalEl.innerHTML = '<div class="wrapi"><h2>Browser Settings</h2>' +
        '<div class="group">' +
        '<div class="row"><label class="rl" for="cxzbs-engine">Search engine<small>Used when you type something that is not an address</small></label><select class="field sm" id="cxzbs-engine">' + opts + '</select></div>' +
        '<div class="row"><label class="rl" for="cxzbs-restore">Restore tabs<small>Reopen your tabs the next time you open the browser</small></label><input class="switch" type="checkbox" id="cxzbs-restore"' + (prefs.restore ? ' checked' : '') + '></div>' +
        '<div class="row"><div class="rl">Saved tabs<small>Forget the tabs saved on this device</small></div><button class="btn danger" type="button" id="cxzbs-clear">Clear</button></div>' +
        '</div><p class="group-h">System Settings</p><div class="group">' + panes + '</div></div>';
      internalEl.querySelector('#cxzbs-engine').onchange = function (e) { prefs.engine = e.target.value; SEARCH_URL = ENGINES[prefs.engine][1]; savePrefs(); };
      internalEl.querySelector('#cxzbs-restore').onchange = function (e) {
        prefs.restore = e.target.checked; savePrefs();
        if (prefs.restore) saveTabs(); else { try { localStorage.removeItem(TABS_KEY); } catch (x) {} }
      };
      internalEl.querySelector('#cxzbs-clear').onclick = function () {
        try { localStorage.removeItem(TABS_KEY); } catch (x) {}
        if (typeof window.showToast === 'function') window.showToast('Saved tabs cleared');
      };
      [].forEach.call(internalEl.querySelectorAll('[data-pane]'), function (b) { b.onclick = function () { openSystem(b.getAttribute('data-pane')); }; });
    } else if (p.name === 'about') {
      var pages = ['newtab', 'settings', 'system/appearance', 'games', 'apps', 'tools', 'about'];
      internalEl.innerHTML = '<div class="wrapi"><h2>Internal Pages</h2><div class="group">' + pages.map(function (n) {
        return '<div class="row"><div class="rl">cxz://' + n + '</div><button class="btn" type="button" data-go="cxz://' + n + '">Go</button></div>';
      }).join('') + '</div></div>';
      [].forEach.call(internalEl.querySelectorAll('[data-go]'), function (b) { b.onclick = function () { go(b.getAttribute('data-go')); }; });
    } else {
      internalEl.innerHTML = '<div class="wrapi"><h2>Page not found</h2><p class="help">There is no page at cxz://' + esc(p.name) + '. <a href="#" data-go="cxz://about">See all internal pages</a>.</p></div>';
      var a = internalEl.querySelector('[data-go]');
      if (a) a.onclick = function (e) { e.preventDefault(); go('cxz://about'); };
    }
  }

  // ---- Tab strip ----
  function renderTabs() {
    strip.textContent = '';
    tabs.forEach(function (t) {
      var el = document.createElement('div');
      el.className = 'cxz-tab' + (t.loading ? ' loading' : '');
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', String(t === activeTab));
      el.title = t.title;
      var tt = document.createElement('span'); tt.className = 'tt'; tt.textContent = t.title;
      var x = document.createElement('button'); x.type = 'button'; x.className = 'tx'; x.setAttribute('aria-label', 'Close tab'); x.textContent = '\u00d7';
      el.appendChild(tt); el.appendChild(x);
      el.addEventListener('click', function (e) { if (e.target === x) closeTab(t); else switchTo(t); });
      el.addEventListener('auxclick', function (e) { if (e.button === 1) { e.preventDefault(); closeTab(t); } });
      strip.appendChild(el);
    });
    var plus = document.createElement('button');
    plus.type = 'button'; plus.className = 'cxz-tab-new'; plus.textContent = '+'; plus.setAttribute('aria-label', 'New tab');
    plus.addEventListener('click', function () { newTab(); });
    strip.appendChild(plus);
  }

  function saveTabs() {
    if (!prefs.restore) return;
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify({
        a: tabs.indexOf(activeTab),
        t: tabs.map(function (t) { return { u: t.pending || t.url || '', n: t.title }; })
      }));
    } catch (e) {}
  }

  function makeTab(f) {
    var t = { frame: f, url: '', last: '', title: 'New Tab', kind: 'start', loading: false, prev: '', pending: '' };
    tabs.push(t);
    return t;
  }

  function switchTo(t) {
    if (t === activeTab) return;
    var old = frame;
    activeTab = t;
    frame = t.frame;
    frame.style.height = old.style.height;
    lastTarget = t.last || '';
    setMsg('', '');
    input.value = t.url || '';
    root.classList.toggle('cxz-br-loading', !!t.loading);
    if (t.pending) {
      var u = t.pending; t.pending = '';
      setView('start');
      go(u);
    } else if (t.kind === 'internal') {
      renderInternal(parseInternal(t.url) || { name: 'about', sec: '' });
      setView('internal');
    } else {
      setView(t.kind === 'frame' ? 'frame' : 'start');
    }
    renderTabs(); saveTabs();
  }

  function newTab(url) {
    var t = makeTab(spawnFrame());
    switchTo(t);
    if (url) go(url); else { try { startInput.focus(); } catch (e) {} }
    return t;
  }

  function closeTab(t) {
    if (tabs.length === 1) { if (t.frame) t.frame.src = 'about:blank'; home(); return; }
    var i = tabs.indexOf(t), wasActive = t === activeTab;
    tabs.splice(i, 1);
    if (wasActive) activeTab = null;
    if (t.frame !== frame || wasActive) t.frame.remove();
    if (wasActive) {
      var next = tabs[Math.min(i, tabs.length - 1)];
      var keep = frame; frame = next.frame; keep.remove();
      activeTab = next; frame = next.frame;
      lastTarget = next.last || ''; setMsg('', ''); input.value = next.url || '';
      root.classList.toggle('cxz-br-loading', !!next.loading);
      if (next.pending) { var u = next.pending; next.pending = ''; setView('start'); go(u); }
      else if (next.kind === 'internal') { renderInternal(parseInternal(next.url) || { name: 'about', sec: '' }); setView('internal'); }
      else setView(next.kind === 'frame' ? 'frame' : 'start');
    }
    renderTabs(); saveTabs();
  }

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

  function setView(mode) {
    tabs.forEach(function (t) { t.frame.hidden = !(mode === 'frame' && t.frame === frame); });
    start.hidden = mode !== 'start';
    internalEl.hidden = mode !== 'internal';
    if (cur()) cur().kind = mode;
  }

  function showFrame(show) { setView(show ? 'frame' : 'start'); }

  function go(raw) {
    var internal = parseInternal(raw);
    if (internal) { openInternal(internal); return; }
    var target = normalize(raw);
    if (!target) return;
    if (typeof target === 'object') { showFrame(false); setMsg(target.error, 'err'); return; }

    lastTarget = target;
    input.value = target;
    var t0 = cur();
    if (t0) { t0.last = target; t0.url = target; t0.title = target.replace(/^https?:\/\//, '').slice(0, 40); t0.loading = true; renderTabs(); }
    showFrame(false);
    setMsg('Connecting\u2026', 'busy');
    root.classList.add('cxz-br-loading');

    var myTab = cur();
    init().then(function () {
      var uv = window.__uv$config;
      if (myTab && tabs.indexOf(myTab) === -1) return;
      var here = !myTab || myTab === cur();
      if (here) { setMsg('', ''); showFrame(true); }
      else myTab.kind = 'frame';
      (myTab ? myTab.frame : frame).src = uv.prefix + uv.encodeUrl(target);
      saveTabs();
    }).catch(function (err) {
      if (myTab) { myTab.loading = false; myTab.kind = 'start'; renderTabs(); }
      if (myTab && myTab !== cur()) return;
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
      if (real) {
        input.value = real;
        var t1 = cur();
        if (t1) {
          t1.url = real; t1.last = real;
          var ttl = ''; try { ttl = frame.contentDocument.title; } catch (e2) {}
          t1.title = (ttl && ttl.trim()) || real.replace(/^https?:\/\//, '').slice(0, 40);
          renderTabs();
        }
      }
    } catch (e) { /* frame not ready or cross-origin: leave as is */ }
  }

  function home() {
    frame.src = 'about:blank';
    root.classList.remove('cxz-br-loading');
    showFrame(false);
    setMsg('', '');
    input.value = '';
    var t2 = cur();
    if (t2) { t2.url = ''; t2.last = ''; t2.title = 'New Tab'; t2.loading = false; renderTabs(); saveTabs(); }
    lastTarget = '';
    startInput.focus();
  }

  function history(dir) {
    var t = cur();
    if (t && t.kind === 'internal') { if (dir === 'back') { if (t.prev) go(t.prev); else home(); } return; }
    try { frame.contentWindow.history[dir](); } catch (e) {}
  }

  function reload() {
    var t = cur();
    if (t && t.kind === 'internal') { openInternal(parseInternal(t.url)); return; }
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

  view.addEventListener('load', function (e) {
    var t = tabs.filter(function (x) { return x.frame === e.target; })[0];
    if (t) t.loading = false;
    if (e.target === frame) { root.classList.remove('cxz-br-loading'); syncAddress(); }
    renderTabs();
  }, true);
  setInterval(syncAddress, 1000);

  input.addEventListener('focus', function () { input.select(); });

  // ---- Start the first tab (and bring back saved ones) ----
  function spawnFrame() {
    var f = document.createElement('iframe');
    f.title = 'Browser page';
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.setAttribute('allow', frame.getAttribute('allow') || 'autoplay; fullscreen; clipboard-write');
    f.hidden = true;
    view.insertBefore(f, start);
    return f;
  }

  (function initTabs() {
    var first = makeTab(frame);
    var saved = null;
    if (prefs.restore) { try { saved = JSON.parse(localStorage.getItem(TABS_KEY)); } catch (e) {} }
    activeTab = first;
    if (saved && saved.t && saved.t.length) {
      saved.t.slice(0, 20).forEach(function (s, i) {
        var t = i === 0 ? first : makeTab(spawnFrame());
        t.pending = s.u || ''; t.url = s.u || ''; t.title = s.n || 'New Tab';
      });
      activeTab = tabs[Math.max(0, Math.min(saved.a | 0, tabs.length - 1))];
      frame = activeTab.frame;
      input.value = activeTab.url;
      setView('start');
      // Pages load when the browser window first opens, so the proxy stays idle until then.
      root.addEventListener('win-open', function () {
        var t = activeTab;
        if (t && t.pending) { var u = t.pending; t.pending = ''; go(u); }
      }, { once: true });
    }
    renderTabs();
  })();

  // Other scripts can open an address in a tab: CXZBrowser.open('cxz://settings')
  window.CXZBrowser = {
    open: function (url, inNewTab) {
      if (window.OS && typeof window.OS.open === 'function') window.OS.open('browser');
      if (inNewTab === false) go(url); else newTab(url);
    },
    newTab: newTab
  };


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
    view.addEventListener('load', function (e) { if (e.target === frame && !panel.hidden) render(); }, true);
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
