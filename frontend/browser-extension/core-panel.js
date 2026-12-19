(function (root) {
  const PANEL_WIDTH = 560;
  const PANEL_HEIGHT = 440;

  function placePanel(win, host, anchor) {
    const width = Math.min(PANEL_WIDTH, win.innerWidth - 16);
    const height = Math.min(PANEL_HEIGHT, win.innerHeight - 16);
    let top = anchor.bottom + 8;
    if (top + height > win.innerHeight - 8) top = anchor.top - 8 - height;
    top = Math.max(8, Math.min(top, win.innerHeight - height - 8));
    const left = Math.max(8, Math.min(anchor.right - width, win.innerWidth - width - 8));
    const style = {
      all: 'initial', position: 'fixed', 'z-index': '2147483647', display: 'block',
      left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px',
    };
    for (const key of Object.keys(style)) host.style.setProperty(key, style[key], 'important');
  }

  function createPanelHost(win, frameSource) {
    const doc = win.document;
    let panel = null;

    function close() {
      if (!panel) return;
      const current = panel;
      panel = null;
      current.port.close();
      current.host.remove();
      doc.removeEventListener('mousedown', current.onOutside, true);
      doc.removeEventListener('keydown', current.onKey, true);
    }

    function open(anchor, routes) {
      if (panel) {
        close();
        return;
      }
      const host = doc.createElement('zorai-writing-panel');
      placePanel(win, host, anchor);
      const shadow = host.attachShadow({ mode: 'closed' });
      const frame = doc.createElement('iframe');
      if (frameSource.srcdoc != null) frame.srcdoc = frameSource.srcdoc;
      else frame.src = frameSource.src;
      frame.allow = 'clipboard-write';
      frame.title = 'Zorai Writing Assistant';
      frame.style.cssText = 'display:block;width:100%;height:100%;border:1px solid rgba(127,127,127,.35);border-radius:10px;'
        + 'box-shadow:0 12px 32px rgba(0,0,0,.35);background:transparent;color-scheme:normal;';
      shadow.appendChild(frame);
      const channel = new MessageChannel();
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
      frame.addEventListener('load', () => frame.contentWindow.postMessage({ type: 'zorai-panel-port' }, frameSource.targetOrigin, [channel.port2]), { once: true });
      const onOutside = (event) => {
        const path = event.composedPath ? event.composedPath() : [event.target];
        if (path.includes(host) || path.some((node) => node && node.tagName === 'ZORAI-WRITING-ASSISTANT')) return;
        close();
      };
      const onKey = (event) => {
        if (event.key === 'Escape') close();
      };
      panel = { host, port: channel.port1, onOutside, onKey };
      doc.addEventListener('mousedown', onOutside, true);
      doc.addEventListener('keydown', onKey, true);
      doc.documentElement.appendChild(host);
    }

    return { open, close, isOpen: () => !!panel };
  }

  root.ZoraiWritingPanelHost = { createPanelHost, placePanel };
})(globalThis);
