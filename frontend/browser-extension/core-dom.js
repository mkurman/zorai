(function (root) {
  if (root.ZoraiWritingCoreDom) return;
  const L = root.ZoraiWritingCoreLogic;

  function isField(el) {
    return el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
  }

  function resolveEditable(node) {
    if (!node || node.nodeType !== 1) return null;
    if (isField(node)) return node;
    if (!node.isContentEditable) return null;
    let host = node;
    while (host.parentElement && host.parentElement.isContentEditable) host = host.parentElement;
    return host;
  }

  function isHiddenEl(win, el) {
    if (el.hidden || !el.getClientRects().length) return true;
    const cs = win.getComputedStyle(el);
    return cs.visibility === 'hidden' || cs.display === 'none';
  }

  function describe(win, el) {
    const field = isField(el);
    return {
      tagName: el.tagName,
      type: el.tagName === 'INPUT' ? el.type : '',
      autocomplete: el.getAttribute('autocomplete') || '',
      readOnly: field ? el.readOnly : el.getAttribute('aria-readonly') === 'true',
      disabled: field ? el.matches(':disabled') : el.getAttribute('aria-disabled') === 'true',
      hidden: isHiddenEl(win, el),
      isContentEditable: !field && el.isContentEditable,
      textLength: field ? el.value.length : (el.textContent || '').length,
    };
  }

  function rangeFor(st, start, end) {
    const a = L.offsetToPoint(st.segments, start, 'start');
    const b = L.offsetToPoint(st.segments, end, 'end');
    if (!a || !b) return null;
    const r = st.el.ownerDocument.createRange();
    try {
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
    } catch (_) {
      return null;
    }
    return r;
  }

  function exec(d, value) {
    try {
      return value === '' ? d.execCommand('delete', false) : d.execCommand('insertText', false, value);
    } catch (_) {
      return false;
    }
  }

  function fireInput(win, el, value) {
    el.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: value }));
  }

  function paste(win, el, value) {
    try {
      const data = new win.DataTransfer();
      data.setData('text/plain', value);
      const event = new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    } catch (_) {
      return false;
    }
  }

  function replaceText(win, st, start, end, value) {
    const el = st.el;
    const d = el.ownerDocument;
    el.focus();
    if (st.kind === 'field') {
      const before = st.text;
      const expected = before.slice(0, start) + value + before.slice(end);
      el.setSelectionRange(start, end);
      exec(d, value);
      if (el.value === before && before !== expected) {
        el.setRangeText(value, start, end, 'end');
        fireInput(win, el, value);
      }
      return;
    }
    let range;
    if (start === 0 && end === st.text.length) {
      range = d.createRange();
      range.selectNodeContents(el);
    } else {
      range = rangeFor(st, start, end);
    }
    if (!range) return;
    const sel = d.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const insert = () => {
      if (value && paste(win, el, value)) return;
      if (!exec(d, value)) {
        range.deleteContents();
        if (value) range.insertNode(d.createTextNode(value));
        fireInput(win, el, value);
      }
    };
    if (!value) {
      insert();
      return;
    }
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      d.removeEventListener('selectionchange', run);
      insert();
    };
    d.addEventListener('selectionchange', run);
    win.setTimeout(run, 50);
  }

  root.ZoraiWritingCoreDom = { isField, resolveEditable, describe, rangeFor, replaceText };
})(globalThis);
