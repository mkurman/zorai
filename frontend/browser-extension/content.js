(function () {
  const core = globalThis.ZoraiWritingCore;
  if (!core || globalThis.__zoraiWritingContent) return;
  globalThis.__zoraiWritingContent = true;

  const origin = location.origin;
  const CODE_EDITORS = '.monaco-editor, .cm-editor, .CodeMirror, .ace_editor, .xterm';
  const RECHECK_MS = 10000;
  const POSITIONS_KEY = 'buttonPositions';
  let active = false;
  let handle = null;
  let lastStatusAt = 0;
  let reason = null;
  let turnedOff = 0;

  function alive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function shutdown() {
    active = false;
    closePanel();
    if (handle) handle.detach();
    handle = null;
  }

  function setActive(next) {
    if (next === active) return;
    active = next;
    if (handle) handle.refresh();
  }

  async function send(msg) {
    if (!alive()) {
      shutdown();
      throw new Error('Extension disconnected');
    }
    let res;
    try {
      res = await chrome.runtime.sendMessage(Object.assign({ origin }, msg));
    } catch (err) {
      if (!alive()) shutdown();
      throw err;
    }
    if (!res || !res.ok) throw new Error((res && res.error) || 'Request failed');
    return res.data;
  }

  function applyStatus(s) {
    if (turnedOff && s.state !== 'connected') turnedOff = 2;
    if (turnedOff === 2 && s.state === 'connected') turnedOff = 0;
    const off = !!turnedOff || s.state === 'disabled';
    reason = !s.siteEnabled ? null : off ? 'off' : s.state === 'paused' ? 'paused' : null;
    if (handle && s.status && s.status.appearance) handle.setAppearance(s.status.appearance);
    setActive(!turnedOff && s.state === 'connected' && !!s.siteEnabled);
    if (handle && !active) handle.refresh();
  }

  function refreshState() {
    lastStatusAt = Date.now();
    send({ type: 'status' }).then(applyStatus, () => {
      reason = turnedOff ? 'off' : null;
      setActive(false);
      if (handle) handle.refresh();
    });
  }

  function storedPositions() {
    return chrome.storage.local.get([POSITIONS_KEY]).then((got) => {
      const map = got && got[POSITIONS_KEY];
      return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    });
  }

  const PANEL_URL = chrome.runtime.getURL('panel/selection.html');
  const PANEL_ORIGIN = new URL(PANEL_URL).origin;
  const PANEL_WIDTH = 560;
  const PANEL_HEIGHT = 440;
  let panel = null;

  function closePanel() {
    if (!panel) return;
    const current = panel;
    panel = null;
    current.port.close();
    current.host.remove();
    document.removeEventListener('mousedown', current.onOutside, true);
    document.removeEventListener('keydown', current.onKey, true);
  }

  function placePanel(host, anchor) {
    const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
    const height = Math.min(PANEL_HEIGHT, window.innerHeight - 16);
    let top = anchor.bottom + 8;
    if (top + height > window.innerHeight - 8) top = anchor.top - 8 - height;
    top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
    const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
    const style = {
      all: 'initial', position: 'fixed', 'z-index': '2147483647', display: 'block',
      left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px',
    };
    for (const key of Object.keys(style)) host.style.setProperty(key, style[key], 'important');
  }

  function panelRoutes(session) {
    return {
      init: () => ({
        text: session.text,
        matches: session.matches,
        error: session.error,
        notice: session.notice,
        appearance: session.appearance,
        aiRewrites: session.aiRewrites,
      }),
      check: (text) => send({ type: 'check', text: String(text || '') }).then((res) => Object.assign({}, res, {
        matches: globalThis.ZoraiWritingCoreLogic.filterMatches(res && res.matches, String(text || '')),
      })),
      rewrite: (text, instruction) => send({ type: 'rewrite', text: String(text || ''), instruction: String(instruction || '') }),
      addToDictionary: (word) => send({ type: 'dictionary', word: String(word || '') }),
      record: (event) => send({ type: 'dataset', event, site: location.hostname }),
      openSettings: () => send({ type: 'openSettings' }),
      replace: (text, closeAfter) => {
        session.replace(String(text || ''));
        if (closeAfter) closePanel();
        return { ok: true };
      },
      close: () => closePanel(),
    };
  }

  function openPanel(session) {
    if (panel) {
      closePanel();
      return;
    }
    const host = document.createElement('zorai-writing-panel');
    placePanel(host, session.anchor);
    const shadow = host.attachShadow({ mode: 'closed' });
    const frame = document.createElement('iframe');
    frame.src = PANEL_URL;
    frame.allow = 'clipboard-write';
    frame.title = 'Zorai Writing Assistant';
    frame.style.cssText = 'display:block;width:100%;height:100%;border:1px solid rgba(127,127,127,.35);border-radius:10px;'
      + 'box-shadow:0 12px 32px rgba(0,0,0,.35);background:transparent;color-scheme:normal;';
    shadow.appendChild(frame);
    const channel = new MessageChannel();
    const routes = panelRoutes(session);
    channel.port1.onmessage = ({ data }) => {
      if (!data || typeof data.method !== 'string' || !Object.prototype.hasOwnProperty.call(routes, data.method)) return;
      const reply = (message) => {
        try {
          channel.port1.postMessage(Object.assign({ id: data.id }, message));
        } catch (_) {}
      };
      Promise.resolve()
        .then(() => routes[data.method](...(Array.isArray(data.args) ? data.args : [])))
        .then((result) => reply({ ok: true, result }), (err) => reply({ ok: false, error: (err && err.message) || 'Request failed' }));
    };
    frame.addEventListener('load', () => frame.contentWindow.postMessage({ type: 'zorai-panel-port' }, PANEL_ORIGIN, [channel.port2]), { once: true });
    const onOutside = (event) => {
      const path = event.composedPath ? event.composedPath() : [event.target];
      if (path.includes(host) || path.some((node) => node && node.tagName === 'ZORAI-WRITING-ASSISTANT')) return;
      closePanel();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') closePanel();
    };
    panel = { host, port: channel.port1, onOutside, onKey };
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    document.documentElement.appendChild(host);
  }

  handle = core.attach({
    openPanel,
    debounceMs: 700,
    isActive: () => active && alive(),
    inactiveReason: () => reason,
    shouldSkip: (el) => !!(el.closest && el.closest(CODE_EDITORS)),
    check: (text) =>
      send({ type: 'check', text }).then((res) => {
        if (res.paused) reason = 'paused';
        if (res.paused || res.allowed === false) setActive(false);
        return res;
      }),
    rewrite: (text, instruction) => send({ type: 'rewrite', text, instruction }),
    addToDictionary: (word) => send({ type: 'dictionary', word }),
    record: (event) => send({ type: 'dataset', event, site: location.hostname }),
    turnOff: () =>
      send({ type: 'turnOff' }).then((res) => {
        turnedOff = 1;
        reason = 'off';
        setActive(false);
        return res;
      }),
    openSettings: () => send({ type: 'openSettings' }),
    loadPosition: () => storedPositions().then((map) => map[origin] || null),
    savePosition: (offset) =>
      storedPositions().then((map) => chrome.storage.local.set({ [POSITIONS_KEY]: Object.assign(map, { [origin]: offset }) })),
  });

  document.addEventListener('focusin', refreshState, true);
  document.addEventListener(
    'input',
    () => {
      if (!active && Date.now() - lastStatusAt > RECHECK_MS) refreshState();
    },
    true,
  );
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshState();
  });
  try {
    chrome.storage.onChanged.addListener(refreshState);
  } catch (_) {}
  refreshState();
})();
