(function (root) {
  if (root.ZoraiWritingCoreUi) return;
  const L = root.ZoraiWritingCoreLogic;

  const HIGHLIGHT_SPELLING = 'zorai-wa-spelling';
  const HIGHLIGHT_GRAMMAR = 'zorai-wa-grammar';

  const CSS_TEXT = `
:host { all: initial; }
.layer, .layer * { box-sizing: border-box; }
.layer [hidden] { display: none !important; }
.layer { --zw-spelling: #e5484d; --zw-grammar: #f5a524; --zw-style: wavy; --zw-thickness: 2px; }
.mirror {
  position: fixed; overflow: hidden; pointer-events: none; color: transparent; margin: 0;
  border-style: solid; border-color: transparent; background: transparent; z-index: 1;
}
.u { text-decoration-line: underline; text-decoration-style: var(--zw-style); text-decoration-thickness: var(--zw-thickness);
  text-underline-offset: 3px; text-decoration-skip-ink: none; }
.u.spelling { text-decoration-color: var(--zw-spelling); }
.u.grammar { text-decoration-color: var(--zw-grammar); }
.popover {
  position: fixed; width: 320px; max-height: 60vh; overflow: auto; pointer-events: auto; z-index: 3;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1d1d24; background: #ffffff;
  border: 1px solid #d9d9e3; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.18); padding: 10px;
  text-align: left; user-select: none;
}
.kind { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: #6b6b78; }
.kind.spelling { color: #c8333a; }
.kind.grammar { color: #a86c00; }
.msg { margin: 4px 0 8px; }
.row { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
button.b {
  font: inherit; font-size: 12px; border-radius: 6px; padding: 4px 9px; cursor: pointer;
  border: 1px solid #d9d9e3; background: #f4f4f8; color: inherit; margin: 0;
}
button.b:hover { background: #e9e9f1; }
button.b.primary { background: #6b4fd8; border-color: #6b4fd8; color: #fff; }
button.b.primary:hover { background: #5a3fc4; }
button.b.fix { font-weight: 600; background: #eef8f2; border-color: #b7e0c8; color: #1f6b46; }
.sep { border-top: 1px solid #e6e6ee; margin: 8px 0; }
.label { font-size: 11px; color: #6b6b78; }
.preview {
  white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow: auto; padding: 8px;
  background: #f7f7fb; border: 1px solid #e6e6ee; border-radius: 6px; margin: 6px 0; user-select: text;
}
.error { color: #c8333a; margin: 6px 0; }
@media (prefers-color-scheme: dark) {
  .popover { color: #ececf2; background: #23232b; border-color: #3a3a46; box-shadow: 0 8px 24px rgba(0,0,0,.5); }
  .kind { color: #a0a0ae; }
  .kind.spelling { color: #ff7a80; }
  .kind.grammar { color: #f0b23c; }
  button.b { background: #2e2e38; border-color: #444452; }
  button.b:hover { background: #393945; }
  button.b.fix { background: #1d3a2b; border-color: #2d5a42; color: #8fe0b4; }
  .sep { border-color: #3a3a46; }
  .label { color: #a0a0ae; }
  .preview { background: #1b1b22; border-color: #3a3a46; }
  .error { color: #ff7a80; }
}
`;

  function highlightCss(appearance) {
    const a = L.sanitizeAppearance(appearance);
    const deco = (color) => `text-decoration: underline ${a.underline} ${color} ${a.thickness}px; text-decoration-skip-ink: none;`;
    return `
::highlight(${HIGHLIGHT_SPELLING}) { ${deco(a.spellingColor)} }
::highlight(${HIGHLIGHT_GRAMMAR}) { ${deco(a.grammarColor)} }
`;
  }

  const MIRROR_PROPS = [
    'direction', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontSizeAdjust',
    'fontFamily', 'fontFeatureSettings', 'fontKerning', 'fontVariationSettings', 'textAlign', 'textTransform',
    'textIndent', 'letterSpacing', 'wordSpacing', 'tabSize', 'wordBreak', 'overflowWrap', 'textRendering',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  ];

  const REWRITES = [['fix', 'Fix'], ['shorten', 'Shorten'], ['formal', 'Formal'], ['friendly', 'Friendly']];

  function px(value) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : 0;
  }

  function el(doc, tag, cls, text) {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function createUi(doc) {
    const win = doc.defaultView || root;
    const host = doc.createElement('zorai-writing-assistant');
    const hostStyle = {
      all: 'initial', position: 'fixed', top: '0', left: '0', width: '0', height: '0',
      'z-index': '2147483647', 'pointer-events': 'none', display: 'block', overflow: 'visible',
    };
    for (const k of Object.keys(hostStyle)) host.style.setProperty(k, hostStyle[k], 'important');
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.appendChild(el(doc, 'style', null, CSS_TEXT));
    const layer = el(doc, 'div', 'layer');
    shadow.appendChild(layer);
    const mirror = el(doc, 'div', 'mirror');
    const popover = el(doc, 'div', 'popover');
    popover.setAttribute('role', 'dialog');
    mirror.hidden = true;
    popover.hidden = true;
    layer.append(mirror, popover);
    popover.addEventListener('mousedown', (e) => e.preventDefault());
    let spans = [];
    let mirrorSig = '';

    function setAppearance(appearance) {
      const a = L.sanitizeAppearance(appearance);
      layer.style.setProperty('--zw-spelling', a.spellingColor);
      layer.style.setProperty('--zw-grammar', a.grammarColor);
      layer.style.setProperty('--zw-style', a.underline);
      layer.style.setProperty('--zw-thickness', a.thickness + 'px');
    }

    function mount() {
      const parent = doc.documentElement;
      if (parent && host.parentNode !== parent) parent.appendChild(host);
    }

    function renderMirror(field, text, matches) {
      mount();
      mirror.textContent = '';
      spans = [];
      let pos = 0;
      for (const m of matches) {
        if (m.offset > pos) mirror.appendChild(doc.createTextNode(text.slice(pos, m.offset)));
        const span = el(doc, 'span', 'u ' + (m.spelling ? 'spelling' : 'grammar'), text.slice(m.offset, m.offset + m.length));
        mirror.appendChild(span);
        spans.push(span);
        pos = m.offset + m.length;
      }
      mirror.appendChild(doc.createTextNode(text.slice(pos) + (field.tagName === 'TEXTAREA' ? '​' : '')));
      mirror.hidden = !matches.length;
      mirrorSig = '';
      syncMirror(field);
    }

    function syncMirror(field) {
      if (mirror.hidden) return;
      const rect = field.getBoundingClientRect();
      const sig = [rect.left, rect.top, rect.width, rect.height, field.scrollTop, field.scrollLeft].join(',');
      if (sig === mirrorSig) return;
      mirrorSig = sig;
      const cs = win.getComputedStyle(field);
      const s = mirror.style;
      for (const p of MIRROR_PROPS) s[p] = cs[p];
      const scrollbar = Math.max(0, field.offsetWidth - field.clientWidth - px(cs.borderLeftWidth) - px(cs.borderRightWidth));
      s.paddingRight = px(cs.paddingRight) + scrollbar + 'px';
      s.left = rect.left + 'px';
      s.top = rect.top + 'px';
      s.width = rect.width + 'px';
      s.height = rect.height + 'px';
      if (field.tagName === 'TEXTAREA') {
        s.whiteSpace = cs.whiteSpace === 'nowrap' || cs.whiteSpace === 'pre' ? 'pre' : 'pre-wrap';
        s.lineHeight = cs.lineHeight;
      } else {
        const inner = field.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom);
        s.whiteSpace = 'pre';
        s.lineHeight = Math.max(0, inner) + 'px';
      }
      mirror.scrollTop = field.scrollTop;
      mirror.scrollLeft = field.scrollLeft;
    }

    function hideMirror() {
      mirror.hidden = true;
      mirror.textContent = '';
      spans = [];
      mirrorSig = '';
    }

    function mirrorMatchRect(index) {
      const span = spans[index];
      if (!span) return null;
      const rects = span.getClientRects();
      return rects.length ? rects[0] : span.getBoundingClientRect();
    }

    function placePopover(rect) {
      const vw = win.innerWidth;
      const vh = win.innerHeight;
      const width = Math.min(320, vw - 16);
      popover.style.width = width + 'px';
      const height = popover.offsetHeight;
      let top = rect.bottom + 6;
      if (top + height > vh - 8 && rect.top - 6 - height >= 8) top = rect.top - 6 - height;
      top = Math.max(8, Math.min(top, vh - height - 8));
      const left = Math.max(8, Math.min(rect.left, vw - width - 8));
      popover.style.left = left + 'px';
      popover.style.top = top + 'px';
    }

    function button(label, cls, onClick) {
      const b = el(doc, 'button', 'b' + (cls ? ' ' + cls : ''), label);
      b.type = 'button';
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      });
      return b;
    }

    function renderPopover(rect, view, h) {
      mount();
      popover.textContent = '';
      const m = view.match;
      if (m) {
        const kind = m.spelling ? 'spelling' : 'grammar';
        const label = m.spelling ? 'Spelling' : m.issueType === 'style' ? 'Style' : 'Grammar';
        popover.appendChild(el(doc, 'div', 'kind ' + kind, label));
        popover.appendChild(el(doc, 'div', 'msg', m.message || m.shortMessage || 'Possible issue'));
        if (m.replacements.length) {
          const row = el(doc, 'div', 'row');
          for (const r of m.replacements) row.appendChild(button(r === '' ? '(remove)' : r, 'fix', () => h.replace(r)));
          popover.appendChild(row);
        }
        const actions = el(doc, 'div', 'row');
        if (m.spelling) actions.appendChild(button('Add to dictionary', '', h.addWord));
        actions.appendChild(button('Ignore', '', h.ignore));
        popover.appendChild(actions);
        popover.appendChild(el(doc, 'div', 'sep'));
      }
      const rw = view.rewrite || { status: 'idle' };
      if (rw.status === 'preview') {
        popover.appendChild(el(doc, 'div', 'label', 'Rewrite preview'));
        popover.appendChild(el(doc, 'div', 'preview', rw.text));
        const row = el(doc, 'div', 'row');
        row.append(button('Apply', 'primary', h.applyRewrite), button('Cancel', '', h.cancelRewrite));
        popover.appendChild(row);
      } else {
        popover.appendChild(el(doc, 'div', 'label', rw.status === 'loading' ? 'Rewriting…' : 'Rewrite whole text'));
        if (rw.status !== 'loading') {
          const row = el(doc, 'div', 'row');
          for (const [instruction, label] of REWRITES) row.appendChild(button(label, '', () => h.rewrite(instruction)));
          popover.appendChild(row);
        }
        if (rw.status === 'error') popover.appendChild(el(doc, 'div', 'error', rw.error || 'Rewrite failed'));
      }
      popover.hidden = false;
      placePopover(rect);
    }

    function hidePopover() {
      popover.hidden = true;
      popover.textContent = '';
    }

    function destroy() {
      hideMirror();
      hidePopover();
      host.remove();
    }

    return {
      host,
      layer,
      mount,
      setAppearance,
      renderMirror,
      syncMirror,
      hideMirror,
      mirrorMatchRect,
      renderPopover,
      placePopover,
      hidePopover,
      isPopoverOpen: () => !popover.hidden,
      destroy,
    };
  }

  const sheets = new WeakMap();

  function ensureHighlightSheet(scope, appearance) {
    if (!scope || sheets.has(scope)) return;
    const doc = scope.ownerDocument || scope;
    const css = highlightCss(appearance);
    try {
      const sheet = new (doc.defaultView || root).CSSStyleSheet();
      sheet.replaceSync(css);
      scope.adoptedStyleSheets = scope.adoptedStyleSheets.concat(sheet);
      sheets.set(scope, { sheet });
    } catch (_) {
      const style = doc.createElement('style');
      style.textContent = css;
      (scope.head || scope).appendChild(style);
      sheets.set(scope, { style });
    }
  }

  function updateHighlightSheets(scopes, appearance) {
    const css = highlightCss(appearance);
    for (const scope of scopes) {
      const entry = sheets.get(scope);
      if (!entry) continue;
      try {
        if (entry.sheet) entry.sheet.replaceSync(css);
        if (entry.style) entry.style.textContent = css;
      } catch (_) {}
    }
  }

  function removeHighlightSheets(scopes) {
    for (const scope of scopes) {
      const entry = sheets.get(scope);
      if (!entry) continue;
      if (entry.sheet) {
        try {
          scope.adoptedStyleSheets = scope.adoptedStyleSheets.filter((s) => s !== entry.sheet);
        } catch (_) {}
      }
      if (entry.style) entry.style.remove();
      sheets.delete(scope);
    }
  }

  function highlightsSupported(win) {
    const w = win || root;
    return !!(w.CSS && w.CSS.highlights && typeof w.Highlight === 'function');
  }

  function setHighlights(win, spellingRanges, grammarRanges) {
    if (!highlightsSupported(win)) return false;
    win.CSS.highlights.set(HIGHLIGHT_SPELLING, new win.Highlight(...spellingRanges));
    win.CSS.highlights.set(HIGHLIGHT_GRAMMAR, new win.Highlight(...grammarRanges));
    return true;
  }

  function clearHighlights(win) {
    if (!highlightsSupported(win)) return;
    win.CSS.highlights.delete(HIGHLIGHT_SPELLING);
    win.CSS.highlights.delete(HIGHLIGHT_GRAMMAR);
  }

  root.ZoraiWritingCoreUi = {
    createUi,
    highlightCss,
    ensureHighlightSheet,
    updateHighlightSheets,
    removeHighlightSheets,
    highlightsSupported,
    setHighlights,
    clearHighlights,
  };
})(globalThis);
