/**
 * Browser approval page for TV/device pairing (`GET /device`).
 *
 * Device-code flow: the TV calls `POST /api/auth/device/start`, shows the
 * 8-character user code, and polls `POST /api/auth/device/token`. This page
 * is the `verificationUri` it displays: a signed-in user confirms the code
 * here (`POST /api/auth/device/approve`), which binds the pending device
 * session to their profile. Approval always requires an explicit click —
 * opening the link (even with `?code=…` prefilled) never approves by itself.
 *
 * Self-contained like the console (inline CSS/JS, no assets, Node/Workers
 * identical), shares the console's localStorage token keys, and renders all
 * server data via `textContent`.
 */

const DEVICE_CSS = `
:root {
  --bg: #0b0d12;
  --panel: #121722;
  --panel-2: #182031;
  --line: #252e42;
  --text: #e8edf7;
  --muted: #8d99b0;
  --accent: #6c8cff;
  --accent-2: #8aa4ff;
  --ok: #3ddc97;
  --danger: #ff6b6b;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: radial-gradient(1200px 700px at 10% -10%, #182136 0%, var(--bg) 55%) fixed;
  color: var(--text);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
button, input, select, textarea { font: inherit; color: inherit; }
a { color: var(--accent-2); }
.wrap { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.card {
  width: 100%; max-width: 460px; background: var(--panel); border: 1px solid var(--line);
  border-radius: 18px; padding: 32px; box-shadow: 0 18px 50px rgba(0,0,0,.45);
}
.brand { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
.mark {
  width: 40px; height: 40px; border-radius: 10px; display: grid; place-items: center;
  background: linear-gradient(145deg, #4f6bff, #9457ff); color: #fff; font-weight: 800; font-size: 19px;
  box-shadow: 0 6px 18px rgba(90,100,255,.35);
}
.card h1 { margin: 12px 0 4px; font-size: 24px; letter-spacing: -.02em; }
.card p.lead { margin: 0 0 20px; color: var(--muted); }
.divider { display: flex; align-items: center; gap: 12px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .1em; margin: 24px 0 18px; }
.divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.field label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .08em; }
.field .hint { font-size: 12px; color: var(--muted); }
.field-row { display: flex; gap: 12px; flex-wrap: wrap; }
.field-row .field { flex: 1; min-width: 120px; }
input[type="text"], input[type="email"], textarea {
  width: 100%; padding: 9px 11px; border-radius: 9px; border: 1px solid var(--line);
  background: #0e131d; color: var(--text); outline: none;
}
input:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(108,140,255,.15); }
textarea { min-height: 84px; resize: vertical; }
input.code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 22px; letter-spacing: .18em; text-align: center; text-transform: uppercase; padding: 12px;
}
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  padding: 10px 16px; border-radius: 9px; border: 1px solid var(--line);
  background: var(--panel-2); color: var(--text); cursor: pointer; font-size: 14px; width: 100%;
}
.btn:hover { background: #202a3d; }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.btn.primary { background: linear-gradient(145deg, #5877ff, #7a5cff); border-color: transparent; font-weight: 600; }
.btn.ghost { background: transparent; }
.banner { border: 1px solid rgba(255,180,84,.3); background: rgba(255,180,84,.08); color: #ffe0b3; padding: 13px 16px; border-radius: 12px; font-size: 13px; margin-bottom: 20px; }
.error-box { border: 1px solid rgba(255,107,107,.35); background: rgba(255,107,107,.08); color: #ffc9c9; border-radius: 12px; padding: 13px 16px; font-size: 13.5px; margin-bottom: 16px; }
.who { border: 1px solid var(--line); background: #0e131d; border-radius: 10px; padding: 12px 14px; margin-bottom: 20px; font-size: 14px; }
.who small { display: block; color: var(--muted); font-size: 12px; }
.success-mark {
  width: 64px; height: 64px; margin: 6px auto 14px; border-radius: 50%; display: grid; place-items: center;
  background: rgba(61,220,151,.12); border: 1px solid rgba(61,220,151,.4); color: var(--ok); font-size: 32px; font-weight: 800;
}
.success-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: .14em; }
.signout-row { margin-top: 18px; }
.muted { color: var(--muted); }
.center { text-align: center; }
form + form { margin-top: 22px; }
`;

const DEVICE_JS = `
'use strict';
(function () {
  var TOKEN_KEY = 'nemesis.access';
  var REFRESH_KEY = 'nemesis.refresh';
  var DEVSUB_KEY = 'nemesis.devsub';
  var app = document.getElementById('app');

  var state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    refresh: localStorage.getItem(REFRESH_KEY) || '',
    devSub: localStorage.getItem(DEVSUB_KEY) || '',
    me: null,
    code: ((new URLSearchParams(location.search).get('code') || '').toUpperCase())
  };

  // Base path under a proxy prefix (HA ingress / Nabu Casa HTTPS remote UI).
  var API_PREFIX = (function () {
    var path = location.pathname || '/';
    if (path.slice(-7) === '/device') path = path.slice(0, -7);
    else if (path.slice(-1) === '/') path = path.slice(0, -1);
    return path;
  })();
  function apiUrl(path) {
    return API_PREFIX + '/api' + path;
  }

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key.indexOf('on') === 0 && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      });
    }
    for (var index = 2; index < arguments.length; index += 1) append(node, arguments[index]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (entry) { append(node, entry); });
      return;
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  function saveTokens(access, refresh) {
    state.token = access || '';
    state.refresh = refresh || '';
    if (state.token) localStorage.setItem(TOKEN_KEY, state.token); else localStorage.removeItem(TOKEN_KEY);
    if (state.refresh) localStorage.setItem(REFRESH_KEY, state.refresh); else localStorage.removeItem(REFRESH_KEY);
  }

  function rawRequest(path, options) {
    options = options || {};
    var init = { method: options.method || 'GET', headers: {} };
    if (options.auth !== false && state.token) init.headers.Authorization = 'Bearer ' + state.token;
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return fetch(apiUrl(path), init).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (parseError) { data = text; } }
        if (response.ok) return data;
        var message = data && data.error && data.error.message ? data.error.message : 'Request failed (' + response.status + ')';
        var error = new Error(message);
        error.status = response.status;
        error.data = data;
        throw error;
      });
    });
  }

  function refreshSession() {
    return fetch(apiUrl('/auth/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: state.refresh })
    }).then(function (response) {
      if (!response.ok) throw new Error('Session expired');
      return response.json();
    }).then(function (data) {
      saveTokens(data.accessToken, data.refreshToken);
      return data;
    });
  }

  function api(path, options) {
    options = options || {};
    return rawRequest(path, options).catch(function (error) {
      if (error.status === 401 && state.refresh && !options.retried) {
        return refreshSession().then(function () {
          var next = {};
          Object.keys(options).forEach(function (key) { next[key] = options[key]; });
          next.retried = true;
          return rawRequest(path, next);
        });
      }
      throw error;
    });
  }

  function devLoginEnabled() {
    return document.body.dataset.devLogin === '1';
  }

  // HA ingress sessions are already authenticated by Home Assistant:
  // exchange that identity for an AtlasMedia session without showing a form.
  async function tryIngressBootstrap() {
    if (state.token) return false;
    try {
      var response = await fetch(apiUrl('/auth/ingress'), {
        method: 'POST',
        headers: { 'X-Nemesis-Ingress': '1' }
      });
      if (!response.ok) return false;
      var result = await response.json();
      if (!result || !result.accessToken) return false;
      saveTokens(result.accessToken, result.refreshToken);
      return true;
    } catch (error) {
      return false;
    }
  }

  function pageShell(title, lead, content) {
    return el('main', { class: 'wrap' }, el('section', { class: 'card' },
      el('div', { class: 'brand' }, el('strong', { text: 'AtlasMedia' })),
      el('h1', { text: title }), el('p', { class: 'lead', text: lead }), content));
  }
  function errorHost() { return el('div', { role: 'alert' }); }
  function showError(host, message) {
    host.replaceChildren(el('div', { class: 'error-box', text: message }));
  }
  function renderLogin(message) {
    var errors = errorHost();
    if (message) showError(errors, message);

    var devForm = null;
    if (devLoginEnabled()) {
      devForm = el('form', null,
        el('div', { class: 'divider' }, 'Development login'),
        el('div', { class: 'field' },
          el('label', { text: 'Account id' }),
          el('input', { type: 'text', name: 'sub', value: state.devSub || 'local-user', autocomplete: 'off', required: true }),
          el('span', { class: 'hint', text: 'Any stable string identifies this local dev account.' })),
        el('div', { class: 'field-row' },
          el('div', { class: 'field' },
            el('label', { text: 'Email (optional)' }),
            el('input', { type: 'email', name: 'email', placeholder: 'viewer@example.com' })),
          el('div', { class: 'field' },
            el('label', { text: 'Profile name' }),
            el('input', { type: 'text', name: 'name', placeholder: 'Dev Viewer' }))),
        el('button', { class: 'btn primary', type: 'submit' }, 'Sign in for approval'));
      devForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        var form = event.currentTarget;
        var sub = form.elements.sub.value.trim();
        if (!sub) { showError(errors, 'Account id is required'); return; }
        var button = form.querySelector('button');
        button.disabled = true;
        button.textContent = 'Signing in…';
        try {
          var result = await rawRequest('/dev/login', {
            method: 'POST',
            auth: false,
            body: {
              sub: sub,
              email: form.elements.email.value.trim() || undefined,
              name: form.elements.name.value.trim() || undefined
            }
          });
          saveTokens(result.accessToken, result.refreshToken);
          state.devSub = sub;
          localStorage.setItem(DEVSUB_KEY, sub);
          await enterApprove();
        } catch (error) {
          showError(errors, error.message);
          button.disabled = false;
          button.textContent = 'Sign in for approval';
        }
      });
    }

    var tokenForm = el('form', null,
      el('div', { class: 'divider' }, 'Paste a token'),
      el('div', { class: 'field' },
        el('label', { text: 'Access token' }),
        el('textarea', { name: 'token', placeholder: 'eyJhbGciOi…', required: true })),
      el('div', { class: 'field' },
        el('label', { text: 'Refresh token (optional)' }),
        el('input', { type: 'text', name: 'refresh', placeholder: 'rt_…' })),
      el('button', { class: 'btn', type: 'submit' }, 'Use token'));
    tokenForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.currentTarget;
      saveTokens(form.elements.token.value.trim(), form.elements.refresh.value.trim());
      try {
        await enterApprove();
      } catch (error) {
        saveTokens('', '');
        showError(errors, error.message);
      }
    });

    var notice = devLoginEnabled() ? null :
      el('div', { class: 'banner' },
        'If you opened this page through Home Assistant, ingress sign-in above handles it. Otherwise paste an access token from the console, or use development login on a local server (NEMESIS_ALLOW_INSECURE_CONFIG=1).');

    app.replaceChildren(pageShell(
      'Approve device pairing',
      'Sign in, then confirm the code shown on your TV. The device receives your profile session only after you approve.',
      [notice, errors, devForm, tokenForm]));

  }

  async function enterApprove() {
    state.me = await api('/auth/me');
    renderApprove();
  }

  function renderApprove() {
    var errors = errorHost();
    var profile = state.me && state.me.profile ? state.me.profile : {};
    var who = el('div', { class: 'who' },
      profile.name || 'Signed in',
      el('small', { text: state.me && state.me.email ? state.me.email : '' }));

    var codeInput = el('input', {
      class: 'code',
      type: 'text', name: 'userCode', required: true, autocomplete: 'off',
      placeholder: 'ABCD-1234', maxlength: '16'
    });
    codeInput.value = state.code;

    var own = el('input', { type: 'checkbox', name: 'own' });
    var form = el('form', null,
      el('div', { class: 'field' },
        el('label', { text: 'Pairing code from your TV' }),
        codeInput,
        el('span', { class: 'hint', text: '8 characters shown on the TV screen, e.g. ABCD-1234.' })),
      profile.isMaster ? null : el('label', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:14px' }, own, 'Use my own library instead of the shared one'),
      el('button', { class: 'btn primary', type: 'submit' }, 'Approve this device'));
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var code = codeInput.value.trim().toUpperCase();
      if (!code) { showError(errors, 'Enter the pairing code from your TV'); return; }
      var button = form.querySelector('button');
      button.disabled = true;
      button.textContent = 'Approving…';
      try {
        var result = await api('/auth/device/approve', { method: 'POST', body: { userCode: code, ownProfile: own.checked } });
        renderSuccess(result);
      } catch (error) {
        showError(errors, error.message);
        button.disabled = false;
        button.textContent = 'Approve this device';
      }
    });

    var signOutButton = el('button', {
      class: 'btn ghost', type: 'button', onclick: async function () {
        try { await api('/auth/logout', { method: 'POST', body: {} }); } catch (ignored) { /* session may already be gone */ }
        saveTokens('', '');
        state.me = null;
        renderLogin();
      }
    }, 'Sign out');

    app.replaceChildren(pageShell(
      'Approve device pairing',
      'Check that this code matches your TV, then approve. TVs and tablets use the household’s master library unless you choose your own.',
      [who, errors, form, el('div', { class: 'signout-row' }, signOutButton)]));
  }

  function renderSuccess(result) {
    var profile = state.me && state.me.profile ? state.me.profile : {};
    app.replaceChildren(pageShell('Device approved', '', [
      el('div', { class: 'center' },
        el('div', { class: 'success-mark', text: '✓' }),
        el('p', null,
          'Code ',
          el('span', { class: 'success-code', text: result.userCode || '' }),
          ' approved for ',
          el('strong', { text: result.profileName || profile.name || 'your profile' }),
          '.'),
        el('p', { class: 'muted', text: 'Return to your TV — it will continue automatically.' }),
        el('p', null, el('a', { href: API_PREFIX + '/' }, 'Open the AtlasMedia console')))
    ]));
  }

  var retriedIngress = false;
  async function boot() {
    if (!state.token && !state.refresh) {
      var bootstrapped = await tryIngressBootstrap();
      if (!bootstrapped) { renderLogin(); return; }
    }
    try {
      await enterApprove();
    } catch (error) {
      saveTokens('', '');
      // A stale saved session (deleted profile, expired): retry once through Home Assistant ingress.
      if (!retriedIngress && await tryIngressBootstrap()) {
        retriedIngress = true;
        try { await enterApprove(); return; } catch (again) { saveTokens('', ''); renderLogin(again.message); return; }
      }
      renderLogin(error.message);
    }
  }

  boot();
})();
`;

export function renderDevicePage(options: { devLogin: boolean }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>AtlasMedia — Approve device pairing</title>
<link rel="icon" href="data:,">
<style>${DEVICE_CSS}</style>
</head>
<body data-dev-login="${options.devLogin ? '1' : '0'}">
<div id="app"><div class="wrap"><div class="muted">Loading…</div></div></div>
<script>${DEVICE_JS}</script>
</body>
</html>`;
}
