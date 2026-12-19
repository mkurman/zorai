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
  const panelHost = globalThis.ZoraiWritingPanelHost.createPanelHost(window, { src: PANEL_URL, targetOrigin: new URL(PANEL_URL).origin });

  function closePanel() {
    panelHost.close();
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
    panelHost.open(session.anchor, panelRoutes(session));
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
