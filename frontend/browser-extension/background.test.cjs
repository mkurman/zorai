const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
vm.runInThisContext(source);
const { createHandler, buildRequest } = globalThis;

function memoryStorage(initial) {
  const data = Object.assign({}, initial);
  return {
    data,
    async get(keys) {
      const out = {};
      for (const k of keys) if (k in data) out[k] = data[k];
      return out;
    },
    async set(values) {
      Object.assign(data, values);
    },
  };
}

function fakeFetch(responder) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await responder(url, init);
    return { status: r.status || 200, ok: (r.status || 200) < 400, json: async () => r.body };
  };
  fn.calls = calls;
  return fn;
}

const paired = { settings: { port: 40001, token: 'a'.repeat(64) } };
const okStatus = { version: 1, enabled: true, paused: false, languageTool: { url: 'x', reachable: true }, ai: true };

test('every request goes only to loopback with the bearer token, so the token is never sent elsewhere', () => {
  const get = buildRequest({ port: 40001, token: 'tok' }, '/v1/status');
  assert.equal(get.url, 'http://127.0.0.1:40001/v1/status');
  assert.equal(get.init.method, 'GET');
  assert.equal(get.init.headers.Authorization, 'Bearer tok');
  assert.equal(get.init.body, undefined);
  const post = buildRequest({ port: 40001, token: 'tok' }, '/v1/check', { text: 'hi', origin: 'https://a.test' });
  assert.equal(post.init.method, 'POST');
  assert.equal(post.init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(post.init.body), { text: 'hi', origin: 'https://a.test' });
  assert.equal(post.init.credentials, 'omit');
});

test('an invalid stored port falls back to the Zorai default instead of hitting a random port', () => {
  assert.equal(buildRequest({ port: 'abc', token: 't' }, '/v1/status').url, 'http://127.0.0.1:39217/v1/status');
  assert.equal(buildRequest({ port: 70000, token: 't' }, '/v1/status').url, 'http://127.0.0.1:39217/v1/status');
});

test('check forwards text and page origin so Zorai can apply its own site allow/block list', async () => {
  const fetch = fakeFetch(() => ({ body: { paused: false, allowed: true, matches: [{ offset: 0, length: 3 }] } }));
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  const res = await h.handle({ type: 'check', text: 'Teh', origin: 'https://mail.example.com' }, {});
  assert.equal(res.ok, true);
  assert.equal(res.data.matches.length, 1);
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, 'http://127.0.0.1:40001/v1/check');
  assert.deepEqual(fetch.calls[0].body, { text: 'Teh', origin: 'https://mail.example.com' });
});

test('text typed on a site the user switched off never leaves the browser', async () => {
  const fetch = fakeFetch(() => ({ body: {} }));
  const storage = memoryStorage(Object.assign({ disabledSites: ['secret.example.com'] }, paired));
  const h = createHandler({ storage, fetch });
  const check = await h.handle({ type: 'check', text: 'private', origin: 'https://secret.example.com' }, {});
  assert.equal(check.ok, true);
  assert.equal(check.data.allowed, false);
  assert.equal(check.data.matches.length, 0);
  const rewrite = await h.handle({ type: 'rewrite', text: 'private', instruction: 'fix', origin: 'https://secret.example.com' }, {});
  assert.equal(rewrite.ok, false);
  assert.equal(fetch.calls.length, 0);
});

test('pages without an http(s) origin are treated as off, so file:// and extension pages are not checked', async () => {
  const fetch = fakeFetch(() => ({ body: {} }));
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  const res = await h.handle({ type: 'check', text: 'x', origin: 'file://' }, {});
  assert.equal(res.data.allowed, false);
  assert.equal(fetch.calls.length, 0);
});

test('toggling a site off and on again round-trips through local storage', async () => {
  const storage = memoryStorage(paired);
  const h = createHandler({ storage, fetch: fakeFetch(() => ({ body: okStatus })) });
  await h.handle({ type: 'site', host: 'a.example.com', enabled: false }, {});
  assert.deepEqual([...storage.data.disabledSites], ['a.example.com']);
  let status = await h.handle({ type: 'status', origin: 'https://a.example.com' }, {});
  assert.equal(status.data.siteEnabled, false);
  await h.handle({ type: 'site', host: 'a.example.com', enabled: true }, {});
  status = await h.handle({ type: 'status', origin: 'https://a.example.com' }, {});
  assert.equal(status.data.siteEnabled, true);
});

test('status is cached briefly so focusing many fields does not hammer Zorai', async () => {
  let t = 1000;
  const fetch = fakeFetch(() => ({ body: okStatus }));
  const h = createHandler({ storage: memoryStorage(paired), fetch, now: () => t });
  await h.handle({ type: 'status', origin: 'https://a.test' }, {});
  await h.handle({ type: 'status', origin: 'https://b.test' }, {});
  assert.equal(fetch.calls.length, 1);
  t += 5000;
  await h.handle({ type: 'status', origin: 'https://a.test' }, {});
  assert.equal(fetch.calls.length, 2);
  h.invalidate();
  await h.handle({ type: 'status', origin: 'https://a.test' }, {});
  assert.equal(fetch.calls.length, 3);
});

test('status reports why the extension is inactive so the popup can tell the user what to fix', async () => {
  const cases = [
    [() => ({ body: okStatus }), 'connected'],
    [() => ({ body: Object.assign({}, okStatus, { paused: true }) }), 'paused'],
    [() => ({ body: Object.assign({}, okStatus, { enabled: false }) }), 'disabled'],
    [() => ({ status: 401, body: {} }), 'bad-token'],
    [() => { throw new TypeError('Failed to fetch'); }, 'unreachable'],
  ];
  for (const [responder, expected] of cases) {
    const h = createHandler({ storage: memoryStorage(paired), fetch: fakeFetch(responder) });
    const res = await h.handle({ type: 'status', origin: 'https://a.test' }, {});
    assert.equal(res.data.state, expected);
  }
});

test('turn off asks Zorai to stop and drops the cached status so the next status reflects the stopped API', async () => {
  let stopped = false;
  const fetch = fakeFetch((url) => {
    if (url.endsWith('/v1/turn-off')) {
      stopped = true;
      return { body: { ok: true } };
    }
    if (stopped) throw new TypeError('Failed to fetch');
    return { body: okStatus };
  });
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  assert.equal((await h.handle({ type: 'status', origin: 'https://a.test' }, {})).data.state, 'connected');
  const res = await h.handle({ type: 'turnOff', origin: 'https://a.test' }, {});
  assert.deepEqual(res, { ok: true, data: { ok: true } });
  const call = fetch.calls.find((c) => c.url.endsWith('/v1/turn-off'));
  assert.equal(call.url, 'http://127.0.0.1:40001/v1/turn-off');
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(call.body, {});
  assert.equal(call.init.headers.Authorization, `Bearer ${'a'.repeat(64)}`);
  assert.equal((await h.handle({ type: 'status', origin: 'https://a.test' }, {})).data.state, 'unreachable');
});

test('an unpaired extension does not contact Zorai at all', async () => {
  const fetch = fakeFetch(() => ({ body: okStatus }));
  const h = createHandler({ storage: memoryStorage({}), fetch });
  const res = await h.handle({ type: 'status', origin: 'https://a.test' }, {});
  assert.equal(res.data.state, 'unconfigured');
  assert.equal(fetch.calls.length, 0);
});

test('test-connection uses the values typed in options, not the saved ones', async () => {
  const fetch = fakeFetch(() => ({ body: okStatus }));
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  const res = await h.handle({ type: 'test', port: 41000, token: ' fresh ' }, {});
  assert.equal(res.data.state, 'connected');
  assert.equal(fetch.calls[0].url, 'http://127.0.0.1:41000/v1/status');
  assert.equal(fetch.calls[0].init.headers.Authorization, 'Bearer fresh');
});

test('oversized text is refused before any request, matching the server 20 000 char limit', async () => {
  const fetch = fakeFetch(() => ({ body: {} }));
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  const res = await h.handle({ type: 'check', text: 'x'.repeat(20001), origin: 'https://a.test' }, {});
  assert.equal(res.ok, false);
  assert.equal(fetch.calls.length, 0);
});

test('unknown message types are rejected instead of being forwarded', async () => {
  const fetch = fakeFetch(() => ({ body: {} }));
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  for (const type of ['toString', 'constructor', 'check-selection', undefined]) {
    const res = await h.handle({ type }, {});
    assert.equal(res.ok, false, String(type));
  }
  assert.equal(fetch.calls.length, 0);
});

test('the service worker ignores messages from other extensions', async () => {
  let listener = null;
  const chrome = {
    runtime: { id: 'self', onMessage: { addListener: (fn) => (listener = fn) } },
    storage: { local: memoryStorage(paired), onChanged: { addListener() {} } },
  };
  const fetchCalls = [];
  const context = vm.createContext({ chrome, fetch: async (url) => { fetchCalls.push(url); return { status: 200, ok: true, json: async () => okStatus }; }, URL, Date, JSON, Promise, Error, Object, Array, Number });
  vm.runInContext(source, context);
  const foreign = listener({ type: 'status', origin: 'https://a.test' }, { id: 'other' }, () => {});
  assert.equal(foreign, false);
  const reply = await new Promise((resolve) => listener({ type: 'status', origin: 'https://a.test' }, { id: 'self' }, resolve));
  assert.equal(reply.data.state, 'connected');
  assert.equal(fetchCalls.length, 1);
});

test('dataset events from a site switched off in the extension never reach Zorai', async () => {
  const fetch = fakeFetch(() => ({ body: { recorded: true } }));
  const storage = memoryStorage(Object.assign({ disabledSites: ['secret.example.com'] }, paired));
  const h = createHandler({ storage, fetch });
  const res = await h.handle({ type: 'dataset', event: { type: 'suggestion_ignored' }, site: 'secret.example.com', origin: 'https://secret.example.com' }, {});
  assert.deepEqual(res, { ok: true, data: { recorded: false } });
  assert.equal(fetch.calls.length, 0);
});

test('dataset events go to the local API with the page host and origin so Zorai can apply its own block list', async () => {
  const fetch = fakeFetch(() => ({ body: { recorded: true } }));
  const h = createHandler({ storage: memoryStorage(paired), fetch });
  const event = { type: 'suggestion_ignored', original: 'teh' };
  const res = await h.handle({ type: 'dataset', event, site: 'docs.example.com', origin: 'https://docs.example.com' }, {});
  assert.equal(res.ok, true);
  assert.equal(fetch.calls[0].url, 'http://127.0.0.1:40001/v1/dataset');
  assert.deepEqual(fetch.calls[0].body, { event, site: 'docs.example.com', origin: 'https://docs.example.com' });
});
