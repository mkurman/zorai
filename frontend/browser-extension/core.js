(function (root) {
  if (root.ZoraiWritingCore) return;
  const L = root.ZoraiWritingCoreLogic;
  const U = root.ZoraiWritingCoreUi;
  const D = root.ZoraiWritingCoreDom;
  const B = root.ZoraiWritingCoreButton;
  const A = root.ZoraiWritingCoreActions;
  const { isField, resolveEditable, rangeFor } = D;

  function attach(options) {
    const opts = options || {};
    const doc = root.document;
    const win = doc.defaultView || root;
    const debounceMs = typeof opts.debounceMs === 'number' ? opts.debounceMs : 700;
    const ui = U.createUi(doc);
    const button = B.createButton(ui, { onClick: onButtonClick, onMenu, onMove, onContextMenu });
    const positions = opts.loadPosition && opts.savePosition
      ? { load: opts.loadPosition, save: opts.savePosition }
      : B.localPositionStore(win);
    const ignored = new Set();
    const dictionary = new Set();
    const cache = new WeakMap();
    const highlightScopes = new Set();
    const listeners = [];
    let cur = null;
    let popup = null;
    let frame = 0;
    let detached = false;
    let turnedOff = false;
    let appearance = L.sanitizeAppearance(opts.appearance);
    let offset = null;
    ui.setAppearance(appearance);

    function isActive() {
      try {
        return !detached && !turnedOff && (opts.isActive ? !!opts.isActive() : true);
      } catch (_) {
        return false;
      }
    }

    function inactiveReason() {
      if (turnedOff) return 'off';
      try {
        return opts.inactiveReason ? opts.inactiveReason() : null;
      } catch (_) {
        return null;
      }
    }

    function userSkip(el) {
      try {
        return !!(opts.shouldSkip && opts.shouldSkip(el));
      } catch (_) {
        return true;
      }
    }

    function on(target, type, fn, opt) {
      target.addEventListener(type, fn, opt);
      listeners.push([target, type, fn, opt]);
    }

    function pathOf(e) {
      return e.composedPath ? e.composedPath() : [e.target];
    }

    function inHost(e) {
      return pathOf(e).includes(ui.host);
    }

    function trackable(el) {
      return !!el && !L.skipReason(D.describe(win, el)) && !userSkip(el);
    }

    function readInto(st) {
      if (st.kind === 'field') {
        st.text = st.el.value;
        st.segments = [];
      } else {
        const r = L.extractText(st.el);
        st.text = r.text;
        st.segments = r.segments;
      }
    }

    function deepActive() {
      let a = doc.activeElement;
      while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      return a;
    }

    function track(el) {
      if (cur && cur.el === el) return;
      release();
      if (!trackable(el)) return;
      const kind = isField(el) ? 'field' : 'editable';
      cur = {
        el, kind, text: '', segments: [], ranges: [], matches: [], seq: 0, timer: 0, busy: false, ro: null,
        error: null, notice: null, paused: false, blocked: false,
      };
      if (kind === 'editable') {
        const rootNode = el.getRootNode();
        const scope = rootNode && rootNode.nodeType === 11 && rootNode.host ? rootNode : doc;
        U.ensureHighlightSheet(scope, appearance);
        highlightScopes.add(scope);
      }
      cur.ro = root.ZoraiWritingCoreWatch.watchField(win, el, cur, () => cur, schedulePosition, () => onInput({ target: el }));
      readInto(cur);
      const cached = cache.get(el);
      const fresh = cached && cached.text === cur.text;
      if (fresh) Object.assign(cur, { matches: cached.matches, notice: cached.notice });
      render();
      if (!fresh) schedule(0);
    }

    function release() {
      if (!cur) return;
      clearTimeout(cur.timer);
      if (cur.ro) cur.ro.disconnect();
      if (!cur.busy && !cur.error) cache.set(cur.el, { text: cur.text, matches: cur.matches, notice: cur.notice });
      cur = null;
      closePopover();
      ui.hideMirror();
      button.hide();
      U.clearHighlights(win);
    }

    function paintHighlights(matches) {
      const spelling = [];
      const grammar = [];
      cur.ranges = matches.map((m) => {
        const r = rangeFor(cur, m.offset, m.offset + m.length);
        if (r) (m.spelling ? spelling : grammar).push(r);
        return r;
      });
      if (spelling.length || grammar.length) U.setHighlights(win, spelling, grammar);
      else U.clearHighlights(win);
    }

    function checkable(st) {
      return !!st.text.trim() && st.text.length <= L.MAX_TEXT_LENGTH;
    }

    function render() {
      if (!cur) return;
      const active = isActive();
      const matches = active ? cur.matches : [];
      if (cur.kind === 'field') {
        if (matches.length) ui.renderMirror(cur.el, cur.text, matches);
        else ui.hideMirror();
      } else {
        paintHighlights(matches);
      }
      updateButton(active);
      if (!active) closePopover();
      else if (popup) refreshPopover();
    }

    function updateButton(active) {
      if (!cur) return;
      const state = L.buttonState({
        active,
        reason: active ? null : inactiveReason(),
        blocked: cur.blocked,
        paused: cur.paused,
        busy: cur.busy,
        error: cur.error,
        notice: cur.notice,
        matches: active ? cur.matches : [],
        empty: !checkable(cur),
      });
      if (!state) {
        button.hide();
        return;
      }
      button.show(cur.el.getBoundingClientRect(), state, offset);
      if (!active) button.hideMenu();
    }

    function schedule(delay) {
      if (!cur) return;
      const st = cur;
      clearTimeout(st.timer);
      st.timer = setTimeout(() => runCheck(st), delay);
    }

    function runCheck(st) {
      if (st !== cur) return;
      if (!isActive()) {
        render();
        return;
      }
      readInto(st);
      if (!checkable(st)) {
        st.matches = [];
        st.busy = false;
        st.error = null;
        render();
        return;
      }
      const request = { seq: ++st.seq, text: st.text };
      st.busy = true;
      render();
      Promise.resolve()
        .then(() => opts.check(request.text, st.el))
        .then(
          (res) => {
            if (st !== cur || L.isStale(request, { seq: st.seq, text: st.text })) return;
            const r = res && typeof res === 'object' ? res : {};
            st.busy = false;
            st.paused = !!r.paused;
            st.blocked = r.allowed === false;
            st.error = r.error ? String(r.error) : null;
            st.notice = !st.error && typeof r.notice === 'string' && r.notice ? r.notice : null;
            st.matches = L.filterMatches(r.matches, st.text, { ignored, dictionary });
            render();
          },
          (err) => {
            if (st !== cur || st.seq !== request.seq) return;
            st.busy = false;
            st.error = (err && err.message) || 'Check failed';
            render();
          },
        );
    }

    function schedulePosition() {
      if (frame || !cur) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        if (!cur) return;
        if (!cur.el.isConnected) {
          release();
          return;
        }
        const active = isActive();
        updateButton(active);
        if (!active) return;
        if (cur.kind === 'field') ui.syncMirror(cur.el);
        if (popup) {
          const rect = anchorRect();
          if (rect) ui.placePopover(rect);
        }
      });
    }

    function rangeRect(r) {
      if (!r) return null;
      const rects = r.getClientRects();
      return rects.length ? rects[0] : r.getBoundingClientRect();
    }

    function anchorRect() {
      if (!cur || !popup) return null;
      if (popup.index >= 0) {
        const r = cur.kind === 'field' ? ui.mirrorMatchRect(popup.index) : rangeRect(cur.ranges[popup.index]);
        if (r) return r;
      }
      const b = button.rect();
      if (b) return b;
      const f = cur.el.getBoundingClientRect();
      const left = Math.max(f.left, f.right - 320);
      return { left, right: f.right, top: f.bottom, bottom: f.bottom };
    }

    function sameMatch(a, b) {
      return a.offset === b.offset && a.length === b.length && a.ruleId === b.ruleId;
    }

    function openPopover(index) {
      popup = { match: index >= 0 ? cur.matches[index] : null, index, rewrite: { status: 'idle' } };
      refreshPopover();
    }

    function closePopover() {
      popup = null;
      ui.hidePopover();
    }

    function refreshPopover() {
      if (!popup || !cur) return;
      if (popup.match) {
        popup.index = cur.matches.findIndex((m) => sameMatch(m, popup.match));
        if (popup.index < 0) {
          closePopover();
          return;
        }
        popup.match = cur.matches[popup.index];
      }
      ui.renderPopover(anchorRect(), { match: popup.match, rewrite: popup.rewrite }, handlers);
    }

    function dropMatches(predicate) {
      if (!cur) return;
      cur.matches = cur.matches.filter((m) => !predicate(m));
      render();
    }

    const handlers = A.createActions({
      opts,
      win,
      ignored,
      dictionary,
      current: () => cur,
      popup: () => popup,
      readInto,
      schedule,
      closePopover,
      refreshPopover,
      dropMatches,
      appearance: () => appearance,
    });

    function onButtonClick() {
      if (!cur || !isActive() || cur.paused) return;
      if (popup || button.isMenuOpen()) {
        closePopover();
        button.hideMenu();
        return;
      }
      if (opts.openPanel) return void (closePopover(), handlers.openPanel(button.rect()));
      const items = L.buttonMenuItems({ issues: cur.matches.length, canRewrite: checkable(cur), hasText: !!cur.text.trim(), rewriteAvailable: !!opts.rewrite });
      if (opts.turnOff) items.push({ id: 'off', icon: 'power', label: 'Turn off the writing assistant', danger: true });
      if (items.length) button.showMenu(items);
    }

    function onContextMenu() {
      if (!cur) return;
      closePopover();
      const items = L.contextMenuItems({ canOpenSettings: !!opts.openSettings, canTurnOff: !!opts.turnOff, moved: !!offset });
      if (items.length) button.showMenu(items, { labelled: true });
    }

    function onMenu(id) {
      button.hideMenu();
      if (!cur) return;
      if (id === 'issues' && cur.matches.length) openPopover(0);
      else if (id === 'rewrite') openPopover(-1);
      else if (id === 'improve') {
        openPopover(-1);
        handlers.rewrite('improve');
      } else if (id === 'off') turnOff();
      else if (id === 'settings') Promise.resolve().then(() => opts.openSettings()).catch(() => {});
      else if (id === 'reset') {
        offset = null;
        Promise.resolve().then(() => positions.save(null)).catch(() => {});
        render();
      }
    }

    function onMove(next) {
      offset = next;
      Promise.resolve()
        .then(() => positions.save(next))
        .catch(() => {});
    }

    function turnOff() {
      if (!opts.turnOff) return;
      const fail = (message) => {
        if (detached || !cur) return;
        cur.error = message;
        render();
      };
      Promise.resolve()
        .then(() => opts.turnOff())
        .then(
          (res) => {
            if (res && (res.error || res.ok === false)) return fail(String(res.error || 'Could not turn off'));
            if (detached) return;
            turnedOff = true;
            if (cur) clearTimeout(cur.timer);
            closePopover();
            render();
          },
          (err) => fail((err && err.message) || 'Could not turn off'),
        );
    }

    function caretOffset() {
      const el = cur.el;
      if (cur.kind === 'field') {
        try {
          return el.selectionStart === el.selectionEnd ? el.selectionStart : null;
        } catch (_) {
          return null;
        }
      }
      const sel = el.ownerDocument.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed || !el.contains(sel.anchorNode)) return null;
      return L.pointToOffset(cur.segments, sel.anchorNode, sel.anchorOffset);
    }

    function onFocusIn(e) {
      if (inHost(e)) return;
      track(resolveEditable(pathOf(e)[0]));
    }

    function onFocusOut(e) {
      if (!cur || inHost(e) || !doc.hasFocus()) return;
      if (resolveEditable(pathOf(e)[0]) !== cur.el) return;
      if (e.relatedTarget && cur.el.contains(e.relatedTarget)) return;
      release();
    }

    function onInput(e) {
      if (!cur || resolveEditable(pathOf(e)[0]) !== cur.el) return;
      if (!trackable(cur.el)) {
        release();
        return;
      }
      const old = cur.text;
      readInto(cur);
      cur.matches = L.rebaseMatches(cur.matches, old, cur.text);
      closePopover();
      render();
      schedule(debounceMs);
    }

    function onClick(e) {
      if (!cur || inHost(e) || !pathOf(e).includes(cur.el)) return;
      const i = isActive() ? L.matchAtOffset(cur.matches, caretOffset()) : -1;
      if (i >= 0) openPopover(i);
      else closePopover();
    }

    function onMouseDown(e) {
      if (inHost(e)) return;
      if (popup) closePopover();
      button.hideMenu();
    }

    function onKeyDown(e) {
      if ((popup || button.isMenuOpen()) && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePopover();
        button.hideMenu();
      }
    }

    on(doc, 'focusin', onFocusIn, true);
    on(doc, 'focusout', onFocusOut, true);
    on(doc, 'input', onInput, true);
    on(doc, 'click', onClick, true);
    on(doc, 'mousedown', onMouseDown, true);
    on(doc, 'keydown', onKeyDown, true);
    on(doc, 'scroll', schedulePosition, { capture: true, passive: true });
    on(win, 'resize', schedulePosition, { passive: true });

    track(resolveEditable(deepActive()));

    Promise.resolve()
      .then(() => positions.load())
      .then((saved) => {
        const o = L.sanitizeOffset(saved);
        if (o && !detached) {
          offset = o;
          schedulePosition();
        }
      })
      .catch(() => {});

    return {
      detach() {
        if (detached) return;
        release();
        detached = true;
        for (const [target, type, fn, opt] of listeners) target.removeEventListener(type, fn, opt);
        listeners.length = 0;
        if (frame) win.cancelAnimationFrame(frame);
        ui.destroy();
        U.removeHighlightSheets(highlightScopes);
        highlightScopes.clear();
      },
      setAppearance(next) {
        if (detached) return;
        appearance = L.sanitizeAppearance(next);
        ui.setAppearance(appearance);
        U.updateHighlightSheets(highlightScopes, appearance);
      },
      refresh() {
        if (detached) return;
        turnedOff = false;
        if (!cur) {
          track(resolveEditable(deepActive()));
          return;
        }
        render();
        if (isActive()) schedule(0);
      },
    };
  }

  root.ZoraiWritingCore = { attach };
})(globalThis);
