const DEFAULT_PORT = 39217;
const STATUS_TTL_MS = 3000;
const MAX_TEXT_LENGTH = 20000;
const SETTINGS_KEY = 'settings';
const DISABLED_SITES_KEY = 'disabledSites';

function normalizeSettings(raw) {
  const value = raw || {};
  const port = Number(value.port);
  return {
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT,
    token: typeof value.token === 'string' ? value.token.trim() : '',
  };
}

function buildRequest(settings, path, body) {
  const s = normalizeSettings(settings);
  const headers = { Authorization: `Bearer ${s.token}` };
  const init = { method: 'GET', headers, cache: 'no-store', credentials: 'omit' };
  if (body !== undefined) {
    init.method = 'POST';
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return { url: `http://127.0.0.1:${s.port}${path}`, init };
}

function hostOf(origin) {
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : '';
  } catch (_) {
    return '';
  }
}

function failure(state, message) {
  const err = new Error(message || state);
  err.state = state;
  return err;
}

function stateFromStatus(status) {
  if (!status || typeof status !== 'object') return 'error';
  if (!status.enabled) return 'disabled';
  if (status.paused) return 'paused';
  return 'connected';
}

function createHandler(deps) {
  const storage = deps.storage;
  const fetchImpl = deps.fetch;
  const now = deps.now || (() => Date.now());
  let statusCache = null;

  async function loadSettings() {
    const got = await storage.get([SETTINGS_KEY]);
    return normalizeSettings(got && got[SETTINGS_KEY]);
  }

  async function loadDisabledSites() {
    const got = await storage.get([DISABLED_SITES_KEY]);
    const list = got && got[DISABLED_SITES_KEY];
    return Array.isArray(list) ? list : [];
  }

  async function siteEnabled(origin) {
    const host = hostOf(origin);
    if (!host) return false;
    const disabled = await loadDisabledSites();
    return !disabled.includes(host);
  }

  async function call(settings, path, body) {
    if (!settings.token) throw failure('unconfigured', 'Pairing token is not set');
    const req = buildRequest(settings, path, body);
    let res;
    try {
      res = await fetchImpl(req.url, req.init);
    } catch (_) {
      throw failure('unreachable', 'Zorai is not reachable');
    }
    if (res.status === 401 || res.status === 403) throw failure('bad-token', 'Zorai rejected the pairing token');
    if (!res.ok) throw failure('error', `Zorai returned HTTP ${res.status}`);
    return res.json();
  }

  async function status(force) {
    const settings = await loadSettings();
    const key = `${settings.port}:${settings.token}`;
    if (!force && statusCache && statusCache.key === key && now() - statusCache.at < STATUS_TTL_MS) {
      return statusCache.promise;
    }
    const promise = call(settings, '/v1/status').then(
      (data) => ({ state: stateFromStatus(data), status: data }),
      (err) => ({ state: err.state || 'error', error: err.message }),
    );
    statusCache = { key, at: now(), promise };
    return promise;
  }

  async function guardedPost(origin, path, body) {
    if (!(await siteEnabled(origin))) return null;
    return call(await loadSettings(), path, body);
  }

  const routes = {
    async status(msg) {
      const result = await status(false);
      return Object.assign({ host: hostOf(msg.origin), siteEnabled: await siteEnabled(msg.origin) }, result);
    },
    async check(msg) {
      const text = typeof msg.text === 'string' ? msg.text : '';
      if (text.length > MAX_TEXT_LENGTH) throw failure('too-large', 'Text is too long');
      const res = await guardedPost(msg.origin, '/v1/check', { text, origin: msg.origin });
      return res || { paused: false, allowed: false, matches: [] };
    },
    async rewrite(msg) {
      const text = typeof msg.text === 'string' ? msg.text : '';
      if (text.length > MAX_TEXT_LENGTH) throw failure('too-large', 'Text is too long');
      const res = await guardedPost(msg.origin, '/v1/rewrite', { text, instruction: String(msg.instruction || ''), origin: msg.origin });
      if (!res) throw failure('site-disabled', 'Writing assistant is off for this site');
      return res;
    },
    async dictionary(msg) {
      const word = typeof msg.word === 'string' ? msg.word.trim() : '';
      if (!word) throw failure('error', 'Empty word');
      return call(await loadSettings(), '/v1/dictionary', { word });
    },
    async dataset(msg) {
      if (!msg.event || typeof msg.event !== 'object') throw failure('error', 'Empty event');
      const site = typeof msg.site === 'string' && msg.site ? msg.site : hostOf(msg.origin);
      const res = await guardedPost(msg.origin, '/v1/dataset', { event: msg.event, site, origin: msg.origin });
      return res || { recorded: false };
    },
    async site(msg) {
      const host = typeof msg.host === 'string' ? msg.host : hostOf(msg.origin);
      if (!host) throw failure('error', 'Unsupported site');
      const disabled = (await loadDisabledSites()).filter((h) => h !== host);
      if (!msg.enabled) disabled.push(host);
      await storage.set({ [DISABLED_SITES_KEY]: disabled });
      return { host, siteEnabled: !!msg.enabled };
    },
    async turnOff() {
      const res = await call(await loadSettings(), '/v1/turn-off', {});
      statusCache = null;
      return res;
    },
    async openSettings() {
      return call(await loadSettings(), '/v1/open-settings', {});
    },
    async test(msg) {
      const settings = normalizeSettings({ port: msg.port, token: msg.token });
      try {
        const data = await call(settings, '/v1/status');
        return { state: stateFromStatus(data), status: data };
      } catch (err) {
        return { state: err.state || 'error', error: err.message };
      }
    },
  };

  async function handle(msg, sender) {
    const route = msg && typeof msg.type === 'string' && Object.prototype.hasOwnProperty.call(routes, msg.type) ? routes[msg.type] : null;
    if (!route) return { ok: false, state: 'error', error: 'Unknown message' };
    const origin = typeof msg.origin === 'string' ? msg.origin : (sender && sender.origin) || '';
    try {
      return { ok: true, data: await route(Object.assign({}, msg, { origin })) };
    } catch (err) {
      return { ok: false, state: err.state || 'error', error: err.message };
    }
  }

  return {
    handle,
    invalidate() {
      statusCache = null;
    },
  };
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  const handler = createHandler({
    storage: chrome.storage.local,
    fetch: (url, init) => fetch(url, init),
  });
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    handler.handle(msg, sender).then(sendResponse);
    return true;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) handler.invalidate();
  });
}
