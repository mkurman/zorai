(function (root) {
  if (root.ZoraiWritingCoreWatch) return;

  const WATCH_MS = 400;

  function watchValue(win, el, owner, current, onChange, intervalMs = WATCH_MS) {
    if (!el || typeof el.value !== 'string') return () => {};
    const timer = win.setInterval(() => {
      const tracked = current();
      if (tracked !== owner) {
        win.clearInterval(timer);
        return;
      }
      if (el.value !== tracked.text) onChange();
    }, intervalMs);
    return () => win.clearInterval(timer);
  }

  function watchField(win, el, owner, current, onResize, onChange) {
    let ro = null;
    if (typeof win.ResizeObserver === 'function') {
      ro = new win.ResizeObserver(onResize);
      ro.observe(el);
    }
    const stop = watchValue(win, el, owner, current, onChange);
    return {
      disconnect() {
        if (ro) ro.disconnect();
        stop();
      },
    };
  }

  root.ZoraiWritingCoreWatch = { watchField, watchValue };
})(globalThis);
