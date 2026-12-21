(function (root) {
  if (root.ZoraiWritingCoreLogic) return;

  const MAX_TEXT_LENGTH = 20000;
  const MAX_REPLACEMENTS = 5;
  const TEXT_INPUT_TYPES = new Set(['', 'text', 'search']);
  const SENSITIVE_AUTOCOMPLETE = new Set(['one-time-code', 'current-password', 'new-password']);
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR',
    'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT',
    'TH', 'THEAD', 'TR', 'UL',
  ]);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

  function skipReason(desc, maxLength) {
    if (!desc) return 'none';
    const limit = typeof maxLength === 'number' ? maxLength : MAX_TEXT_LENGTH;
    const tag = String(desc.tagName || '').toUpperCase();
    if (tag === 'INPUT') {
      const type = String(desc.type || '').toLowerCase();
      if (type === 'password') return 'password';
      if (!TEXT_INPUT_TYPES.has(type)) return 'type';
    } else if (tag !== 'TEXTAREA' && !desc.isContentEditable) {
      return 'not-editable';
    }
    const tokens = String(desc.autocomplete || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.some((t) => t.startsWith('cc-') || SENSITIVE_AUTOCOMPLETE.has(t))) return 'autocomplete';
    if (desc.readOnly) return 'readonly';
    if (desc.disabled) return 'disabled';
    if (desc.hidden) return 'hidden';
    if ((desc.textLength || 0) > limit) return 'too-large';
    return null;
  }

  function categoryId(match) {
    const c = match && match.category;
    if (c && typeof c === 'object') return String(c.id || '');
    return String(c || '');
  }

  function isSpelling(match) {
    return categoryId(match).toUpperCase() === 'TYPOS' || String((match && match.issueType) || '') === 'misspelling';
  }

  function ignoreKey(ruleId, word) {
    return String(ruleId || '') + '\u0000' + String(word || '');
  }

  function filterMatches(raw, text, options) {
    const ignored = (options && options.ignored) || new Set();
    const dictionary = (options && options.dictionary) || new Set();
    if (!Array.isArray(raw) || typeof text !== 'string') return [];
    const out = [];
    for (const m of raw) {
      if (!m || typeof m !== 'object') continue;
      const offset = m.offset;
      const length = m.length;
      if (!Number.isInteger(offset) || !Number.isInteger(length)) continue;
      if (offset < 0 || length <= 0 || offset + length > text.length) continue;
      const word = text.slice(offset, offset + length);
      if (ignored.has(ignoreKey(m.ruleId, word))) continue;
      const spelling = isSpelling(m);
      if (spelling && dictionary.has(word)) continue;
      const replacements = Array.isArray(m.replacements)
        ? m.replacements
            .map((r) => (r && typeof r === 'object' ? r.value : r))
            .filter((r) => typeof r === 'string' && r !== word)
            .slice(0, MAX_REPLACEMENTS)
        : [];
      out.push({
        offset,
        length,
        word,
        spelling,
        message: String(m.message || m.shortMessage || ''),
        shortMessage: String(m.shortMessage || ''),
        replacements,
        ruleId: String(m.ruleId || ''),
        category: categoryId(m),
        issueType: String(m.issueType || ''),
      });
    }
    out.sort((a, b) => a.offset - b.offset || b.length - a.length);
    const result = [];
    let lastEnd = -1;
    for (const m of out) {
      if (m.offset < lastEnd) continue;
      result.push(m);
      lastEnd = m.offset + m.length;
    }
    return result;
  }

  function isStale(request, current) {
    if (!request || !current) return true;
    return request.seq !== current.seq || request.text !== current.text;
  }

  function rebaseMatches(matches, oldText, newText) {
    if (!Array.isArray(matches) || oldText === newText) return matches || [];
    const oldLen = oldText.length;
    const newLen = newText.length;
    let prefix = 0;
    while (prefix < oldLen && prefix < newLen && oldText[prefix] === newText[prefix]) prefix++;
    let suffix = 0;
    const maxSuffix = Math.min(oldLen, newLen) - prefix;
    while (suffix < maxSuffix && oldText[oldLen - 1 - suffix] === newText[newLen - 1 - suffix]) suffix++;
    const oldEnd = oldLen - suffix;
    const delta = newLen - oldLen;
    const out = [];
    for (const m of matches) {
      const end = m.offset + m.length;
      if (end < prefix) out.push(m);
      else if (m.offset > oldEnd) out.push(Object.assign({}, m, { offset: m.offset + delta }));
    }
    return out;
  }

  function matchAtOffset(matches, offset) {
    if (!Array.isArray(matches) || typeof offset !== 'number') return -1;
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      if (offset >= m.offset && offset <= m.offset + m.length) return i;
    }
    return -1;
  }

  function extractText(rootNode) {
    let text = '';
    const segments = [];
    function boundary() {
      if (text.length && text[text.length - 1] !== '\n') text += '\n';
    }
    function walk(node) {
      const kids = node.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        if (child.nodeType === 3) {
          const value = child.nodeValue || '';
          if (value.length) {
            segments.push({ node: child, start: text.length, end: text.length + value.length });
            text += value;
          }
        } else if (child.nodeType === 1) {
          const tag = String(child.nodeName || '').toUpperCase();
          if (SKIP_TAGS.has(tag)) continue;
          if (tag === 'BR') {
            text += '\n';
            continue;
          }
          const block = BLOCK_TAGS.has(tag);
          if (block) boundary();
          walk(child);
          if (block) boundary();
        }
      }
    }
    if (rootNode) walk(rootNode);
    const lastEnd = segments.length ? segments[segments.length - 1].end : 0;
    while (text.length > lastEnd && text[text.length - 1] === '\n') text = text.slice(0, -1);
    return { text, segments };
  }

  function offsetToPoint(segments, offset, bias) {
    if (!segments || !segments.length) return null;
    if (bias === 'end') {
      for (const s of segments) {
        if (offset > s.start && offset <= s.end) return { node: s.node, offset: offset - s.start };
      }
      for (let i = segments.length - 1; i >= 0; i--) {
        const s = segments[i];
        if (s.end <= offset) return { node: s.node, offset: s.end - s.start };
      }
      return { node: segments[0].node, offset: 0 };
    }
    for (const s of segments) {
      if (offset >= s.start && offset < s.end) return { node: s.node, offset: offset - s.start };
    }
    for (const s of segments) {
      if (s.start >= offset) return { node: s.node, offset: 0 };
    }
    const last = segments[segments.length - 1];
    return { node: last.node, offset: last.end - last.start };
  }

  function isWithin(node, ancestor) {
    for (let n = node; n; n = n.parentNode) if (n === ancestor) return true;
    return false;
  }

  function pointToOffset(segments, container, offset) {
    if (!segments || !container) return null;
    if (container.nodeType === 3) {
      for (const s of segments) {
        if (s.node === container) return s.start + Math.max(0, Math.min(offset, s.end - s.start));
      }
      return null;
    }
    const kids = container.childNodes || [];
    for (let i = Math.min(offset, kids.length) - 1; i >= 0; i--) {
      for (let j = segments.length - 1; j >= 0; j--) {
        if (isWithin(segments[j].node, kids[i])) return segments[j].end;
      }
    }
    for (let i = offset; i < kids.length; i++) {
      for (const s of segments) if (isWithin(s.node, kids[i])) return s.start;
    }
    return segments.length && isWithin(segments[0].node, container) ? 0 : null;
  }

  function matchesInRange(matches, start, end) {
    return (matches || [])
      .filter((m) => m.offset >= start && m.offset + m.length <= end)
      .map((m) => Object.assign({}, m, { offset: m.offset - start }));
  }

  const DEFAULT_APPEARANCE = Object.freeze({ spellingColor: '#e5484d', grammarColor: '#f5a524', underline: 'wavy', thickness: 2 });
  const UNDERLINE_STYLES = new Set(['wavy', 'solid', 'dotted', 'dashed']);
  const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  const BUTTON_SIZE = 24;
  const BUTTON_MARGIN = 4;
  const MAX_OFFSET = 10000;
  const DEFAULT_BUTTON_OFFSET = Object.freeze({ dx: -28, dy: -28 });

  function sanitizeAppearance(raw) {
    const a = raw && typeof raw === 'object' ? raw : {};
    const color = (v, d) => (typeof v === 'string' && HEX_COLOR.test(v) ? v.toLowerCase() : d);
    const thickness = Number(a.thickness);
    return {
      spellingColor: color(a.spellingColor, DEFAULT_APPEARANCE.spellingColor),
      grammarColor: color(a.grammarColor, DEFAULT_APPEARANCE.grammarColor),
      underline: UNDERLINE_STYLES.has(a.underline) ? a.underline : DEFAULT_APPEARANCE.underline,
      thickness: thickness === 1 || thickness === 2 || thickness === 3 ? thickness : DEFAULT_APPEARANCE.thickness,
    };
  }

  function sanitizeOffset(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const dx = Number(raw.dx);
    const dy = Number(raw.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    const clamp = (n) => Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, Math.round(n)));
    return { dx: clamp(dx), dy: clamp(dy) };
  }

  function clampToViewport(left, top, size, vw, vh) {
    const maxLeft = Math.max(BUTTON_MARGIN, vw - size - BUTTON_MARGIN);
    const maxTop = Math.max(BUTTON_MARGIN, vh - size - BUTTON_MARGIN);
    return {
      left: Math.max(BUTTON_MARGIN, Math.min(left, maxLeft)),
      top: Math.max(BUTTON_MARGIN, Math.min(top, maxTop)),
    };
  }

  function buttonPlacement(rect, offset, vw, vh) {
    const o = sanitizeOffset(offset);
    if (o) return clampToViewport(rect.right + o.dx, rect.bottom + o.dy, BUTTON_SIZE, vw, vh);
    const d = DEFAULT_BUTTON_OFFSET;
    const top = Math.max(rect.top + 2, rect.bottom + d.dy);
    return clampToViewport(rect.right + d.dx, top, BUTTON_SIZE, vw, vh);
  }

  function offsetFrom(rect, left, top) {
    return sanitizeOffset({ dx: left - rect.right, dy: top - rect.bottom });
  }

  function buttonState(s) {
    if (!s.active) {
      if (s.reason === 'off') return { kind: 'off', title: 'Zorai writing assistant is off. Turn it on in Zorai settings.' };
      if (s.reason === 'paused') return { kind: 'paused', title: 'Zorai writing assistant is paused in Zorai.' };
      return null;
    }
    if (s.blocked) return null;
    if (s.paused) return { kind: 'paused', title: 'Zorai writing assistant is paused in Zorai.' };
    if (s.busy) return { kind: 'checking', title: 'Zorai: checking…' };
    if (s.error) return { kind: 'error', title: 'Zorai error: ' + s.error };
    const matches = Array.isArray(s.matches) ? s.matches : [];
    if (matches.length) {
      const n = matches.length;
      return {
        kind: 'issues',
        count: n,
        spelling: matches.some((m) => m.spelling),
        title: `Zorai: ${n} issue${n === 1 ? '' : 's'}. Click for options, drag to move.`,
      };
    }
    if (s.notice) return { kind: 'notice', title: String(s.notice) };
    if (s.empty) return { kind: 'idle', title: 'Zorai writing assistant is ready. Click for options, drag to move.' };
    return { kind: 'clean', title: 'Zorai: no issues found. Click for options, drag to move.' };
  }

  function buttonMenuItems({ issues, canRewrite, hasText, rewriteAvailable }) {
    const items = [];
    if (issues) items.push({ id: 'issues', icon: 'issues', label: `Show ${issues} issue${issues === 1 ? '' : 's'}` });
    if (rewriteAvailable) {
      const hint = hasText ? 'This text is too long to rewrite' : 'Type some text first';
      items.push({ id: 'rewrite', icon: 'rewrite', label: 'Rewrite: fix, shorten, formal or friendly', disabled: !canRewrite, hint: canRewrite ? undefined : hint });
      items.push({ id: 'improve', icon: 'improve', label: 'Improve the whole text', disabled: !canRewrite, hint: canRewrite ? undefined : hint });
    }
    return items;
  }

  function contextMenuItems({ canOpenSettings, canTurnOff, moved }) {
    const items = [];
    if (moved) items.push({ id: 'reset', icon: 'reset', label: 'Move button back' });
    if (canOpenSettings) items.push({ id: 'settings', icon: 'settings', label: 'Writing Assistant settings' });
    if (canTurnOff) items.push({ id: 'off', icon: 'power', label: 'Turn off writing assistant', danger: true });
    return items;
  }

  root.ZoraiWritingCoreLogic = {
    buttonMenuItems,
    contextMenuItems,
    MAX_TEXT_LENGTH,
    skipReason,
    isSpelling,
    ignoreKey,
    filterMatches,
    isStale,
    rebaseMatches,
    matchAtOffset,
    extractText,
    offsetToPoint,
    pointToOffset,
    matchesInRange,
    DEFAULT_APPEARANCE,
    BUTTON_SIZE,
    DEFAULT_BUTTON_OFFSET,
    sanitizeAppearance,
    sanitizeOffset,
    clampToViewport,
    buttonPlacement,
    offsetFrom,
    buttonState,
  };
})(globalThis);
