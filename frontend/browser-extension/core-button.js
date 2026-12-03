(function (root) {
  if (root.ZoraiWritingCoreButton) return;
  const L = root.ZoraiWritingCoreLogic;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STORAGE_KEY = 'zorai.writingAssistant.buttonOffset';
  const DRAG_THRESHOLD = 4;

  const ICONS = {
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    pause: ['M9 6v12', 'M15 6v12'],
    power: ['M12 3v9', 'M6.3 6.8a8 8 0 1 0 11.4 0'],
    alert: ['M12 6.5v7', 'M12 17v.5'],
    info: ['M12 10.5v7', 'M12 6.5v.5'],
    settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19 12h2M3 12h2M12 3v2M12 19v2M17 7l1.4-1.4M5.6 18.4L7 17M17 17l1.4 1.4M5.6 5.6L7 7'],
    reset: ['M4 12a8 8 0 1 0 2.3-5.7', 'M4 4v4h4'],
    rewrite: ['M4 20h4L19 9l-4-4L4 16v4z', 'M13.5 6.5l4 4'],
    improve: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z'],
    issues: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
  };

  const STATE_ICONS = { clean: 'check', idle: 'improve', notice: 'info', paused: 'pause', off: 'power', error: 'alert' };

  const CSS_TEXT = `
.fab {
  position: fixed; width: 24px; height: 24px; border-radius: 12px; pointer-events: auto; cursor: grab;
  display: flex; align-items: center; justify-content: center; z-index: 2; touch-action: none;
  font: 700 11px/1 system-ui, -apple-system, "Segoe UI", sans-serif; color: #fff; background: #6b4fd8;
  box-shadow: 0 1px 4px rgba(0,0,0,.35); border: 0; padding: 0; margin: 0; user-select: none;
}
.fab.dragging { cursor: grabbing; box-shadow: 0 4px 12px rgba(0,0,0,.35); }
.fab svg, .mi svg { width: 14px; height: 14px; display: block; }
.fab.clean { background: #2f9e6b; }
.fab.issues { background: var(--zw-grammar); }
.fab.issues.spelling { background: var(--zw-spelling); }
.fab.notice, .fab.paused, .fab.off { background: #8b8b96; }
.fab.off { opacity: .8; }
.fab.error { background: #c8333a; }
.spin {
  width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(255,255,255,.35);
  border-top-color: #fff; animation: zw-spin .8s linear infinite;
}
@keyframes zw-spin { to { transform: rotate(360deg); } }
.menu {
  position: fixed; display: flex; gap: 2px; padding: 3px; pointer-events: auto; z-index: 3;
  background: #ffffff; border: 1px solid #d9d9e3; border-radius: 17px; box-shadow: 0 4px 14px rgba(0,0,0,.18);
}
.mi {
  width: 26px; height: 26px; border-radius: 13px; border: 0; margin: 0; padding: 0; cursor: pointer;
  display: flex; align-items: center; justify-content: center; background: transparent; color: #3b3b46;
}
.mi:hover, .mi:focus-visible { background: #ececf3; outline: none; }
.mi.danger { color: #c8333a; }
.mi:disabled { opacity: .4; cursor: default; background: transparent; }
.menu.labelled { flex-direction: column; border-radius: 10px; padding: 4px; min-width: 190px; }
.menu.labelled .mi { width: auto; height: 28px; border-radius: 6px; justify-content: flex-start; gap: 8px; padding: 0 10px; font: 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif; }
@media (prefers-color-scheme: dark) {
  .menu { background: #23232b; border-color: #3a3a46; box-shadow: 0 4px 14px rgba(0,0,0,.5); }
  .mi { color: #dcdce6; }
  .mi:hover, .mi:focus-visible { background: #393945; }
  .mi.danger { color: #ff7a80; }
}
`;

  function icon(doc, name) {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name] || []) {
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  function stateKey(state) {
    return [state.kind, state.count || 0, state.spelling ? 1 : 0, state.title].join('|');
  }

  function createButton(ui, hooks) {
    const doc = ui.host.ownerDocument;
    const win = doc.defaultView || root;
    const style = doc.createElement('style');
    style.textContent = CSS_TEXT;
    const fab = doc.createElement('button');
    fab.type = 'button';
    fab.className = 'fab';
    const menu = doc.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    fab.hidden = true;
    menu.hidden = true;
    ui.layer.append(style, fab, menu);
    for (const node of [fab, menu]) node.addEventListener('mousedown', (e) => e.preventDefault());
    let anchor = null;
    let key = '';
    let drag = null;
    let suppressClick = false;

    function place(left, top) {
      const l = left + 'px';
      const t = top + 'px';
      if (fab.style.left === l && fab.style.top === t) return;
      fab.style.left = l;
      fab.style.top = t;
      if (!menu.hidden) placeMenu();
    }

    fab.addEventListener('pointerdown', (e) => {
      suppressClick = false;
      if (e.button !== 0 || !anchor) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: parseFloat(fab.style.left) || 0, top: parseFloat(fab.style.top) || 0, moved: false };
      try {
        fab.setPointerCapture(e.pointerId);
      } catch (_) {}
      win.addEventListener('pointermove', onDragMove, true);
      win.addEventListener('pointerup', endDrag, true);
      win.addEventListener('pointercancel', endDrag, true);
    });
    function onDragMove(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      e.preventDefault();
      if (!drag.moved) {
        drag.moved = true;
        fab.classList.add('dragging');
        hideMenu();
      }
      const p = L.clampToViewport(drag.left + dx, drag.top + dy, L.BUTTON_SIZE, win.innerWidth, win.innerHeight);
      place(p.left, p.top);
    }
    function stopTracking() {
      win.removeEventListener('pointermove', onDragMove, true);
      win.removeEventListener('pointerup', endDrag, true);
      win.removeEventListener('pointercancel', endDrag, true);
    }
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      stopTracking();
      const moved = drag.moved;
      drag = null;
      fab.classList.remove('dragging');
      try {
        fab.releasePointerCapture(e.pointerId);
      } catch (_) {}
      if (!moved || !anchor) return;
      suppressClick = true;
      win.setTimeout(() => {
        suppressClick = false;
      }, 0);
      const offset = L.offsetFrom(anchor, parseFloat(fab.style.left) || 0, parseFloat(fab.style.top) || 0);
      if (offset && hooks.onMove) hooks.onMove(offset);
    }
    fab.addEventListener('dragstart', (e) => e.preventDefault());
    fab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (hooks.onContextMenu) hooks.onContextMenu();
    });
    fab.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      if (hooks.onClick) hooks.onClick();
    });

    function renderState(state) {
      const next = stateKey(state);
      if (next === key) return;
      key = next;
      fab.className = 'fab ' + state.kind + (state.spelling ? ' spelling' : '');
      fab.title = state.title;
      fab.setAttribute('aria-label', state.title);
      fab.textContent = '';
      if (state.kind === 'checking') fab.appendChild(doc.createElement('span')).className = 'spin';
      else if (state.kind === 'issues') fab.textContent = state.count > 99 ? '99+' : String(state.count);
      else fab.appendChild(icon(doc, STATE_ICONS[state.kind] || 'check'));
    }

    function show(rect, state, offset) {
      ui.mount();
      anchor = rect;
      renderState(state);
      const vw = win.innerWidth;
      const vh = win.innerHeight;
      fab.hidden = rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw;
      if (fab.hidden) hideMenu();
      if (drag && drag.moved) return;
      const p = L.buttonPlacement(rect, offset, vw, vh);
      place(p.left, p.top);
    }

    function hide() {
      fab.hidden = true;
      anchor = null;
      key = '';
      drag = null;
      stopTracking();
      hideMenu();
    }

    function placeMenu() {
      const f = fab.getBoundingClientRect();
      const w = menu.offsetWidth;
      const h = menu.offsetHeight;
      let left = f.left - w - 6;
      if (left < 4) left = f.right + 6;
      const p = L.clampToViewport(left, f.top + (f.height - h) / 2, 0, win.innerWidth - w, win.innerHeight - h);
      menu.style.left = p.left + 'px';
      menu.style.top = p.top + 'px';
    }

    function showMenu(items, options = {}) {
      menu.textContent = '';
      menu.className = 'menu' + (options.labelled ? ' labelled' : '');
      for (const item of items) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'mi' + (item.danger ? ' danger' : '');
        b.title = item.hint || item.label;
        b.disabled = Boolean(item.disabled);
        b.setAttribute('aria-label', item.label);
        b.setAttribute('role', 'menuitem');
        b.appendChild(icon(doc, item.icon));
        if (options.labelled) b.appendChild(doc.createTextNode(item.label));
        b.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (hooks.onMenu) hooks.onMenu(item.id);
        });
        menu.appendChild(b);
      }
      menu.hidden = false;
      placeMenu();
    }

    function hideMenu() {
      menu.hidden = true;
      menu.textContent = '';
    }

    function rect() {
      return fab.hidden ? null : fab.getBoundingClientRect();
    }

    return { show, hide, showMenu, hideMenu, isMenuOpen: () => !menu.hidden, rect };
  }

  function localPositionStore(win) {
    return {
      load() {
        try {
          return L.sanitizeOffset(JSON.parse(win.localStorage.getItem(STORAGE_KEY)));
        } catch (_) {
          return null;
        }
      },
      save(offset) {
        try {
          win.localStorage.setItem(STORAGE_KEY, JSON.stringify(offset));
        } catch (_) {}
      },
    };
  }

  root.ZoraiWritingCoreButton = { createButton, localPositionStore };
})(globalThis);
