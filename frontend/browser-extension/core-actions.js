(function (root) {
  if (root.ZoraiWritingCoreActions) return;
  const L = root.ZoraiWritingCoreLogic;
  const D = root.ZoraiWritingCoreDom;
  const CONTEXT_CHARS = 200;

  function createActions(ctx) {
    const { opts, win, ignored, dictionary, readInto, schedule, closePopover, refreshPopover, dropMatches } = ctx;

    function record(event) {
      if (typeof opts.record !== 'function') return;
      Promise.resolve()
        .then(() => opts.record(event))
        .catch(() => {});
    }

    function selectedRange(st) {
      try {
        if (st.kind === 'field') {
          const a = st.el.selectionStart;
          const b = st.el.selectionEnd;
          return typeof a === 'number' && typeof b === 'number' && b > a ? [a, b] : null;
        }
        const sel = st.el.ownerDocument.getSelection();
        if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
        const r = sel.getRangeAt(0);
        const a = L.pointToOffset(st.segments, r.startContainer, r.startOffset);
        const b = L.pointToOffset(st.segments, r.endContainer, r.endOffset);
        return a !== null && b !== null && b > a ? [a, b] : null;
      } catch (_) {
        return null;
      }
    }

    function suggestion(type, m, replacement) {
      const cur = ctx.current();
      const text = cur ? cur.text : '';
      const end = m.offset + m.length;
      const event = {
        type,
        rule_id: m.ruleId,
        category: m.category,
        issue_type: m.issueType,
        message: m.message,
        original: m.word,
        context_before: text.slice(Math.max(0, m.offset - CONTEXT_CHARS), m.offset),
        context_after: text.slice(end, end + CONTEXT_CHARS),
      };
      if (replacement !== undefined) event.replacement = replacement;
      return event;
    }

    return {
      openPanel(anchor) {
        const st = ctx.current();
        if (!st || typeof opts.openPanel !== 'function') return;
        readInto(st);
        const range = selectedRange(st);
        const start = range ? range[0] : 0;
        const end = range ? range[1] : st.text.length;
        const text = st.text.slice(start, end);
        opts.openPanel({
          text,
          matches: L.matchesInRange(st.matches, start, end),
          error: st.error,
          notice: st.notice,
          appearance: ctx.appearance(),
          aiRewrites: typeof opts.rewrite === 'function',
          anchor: anchor || st.el.getBoundingClientRect(),
          replace(next) {
            readInto(st);
            if (!range) D.replaceText(win, st, 0, st.text.length, next);
            else if (st.text.slice(start, end) === text) D.replaceText(win, st, start, end, next);
          },
        });
      },
      replace(value) {
        const cur = ctx.current();
        const popup = ctx.popup();
        if (!cur || !popup || !popup.match) return;
        const m = popup.match;
        readInto(cur);
        closePopover();
        if (cur.text.slice(m.offset, m.offset + m.length) !== m.word) {
          schedule(0);
          return;
        }
        record(suggestion('suggestion_accepted', m, value));
        D.replaceText(win, cur, m.offset, m.offset + m.length, value);
      },
      addWord() {
        const popup = ctx.popup();
        if (!popup || !popup.match) return;
        const word = popup.match.word;
        record(suggestion('word_added', popup.match));
        dictionary.add(word);
        closePopover();
        dropMatches((m) => m.spelling && m.word === word);
        Promise.resolve()
          .then(() => opts.addToDictionary && opts.addToDictionary(word))
          .catch(() => {});
      },
      ignore() {
        const popup = ctx.popup();
        if (!popup || !popup.match) return;
        const m = popup.match;
        const key = L.ignoreKey(m.ruleId, m.word);
        record(suggestion('suggestion_ignored', m));
        ignored.add(key);
        closePopover();
        dropMatches((x) => L.ignoreKey(x.ruleId, x.word) === key);
      },
      rewrite(instruction) {
        const cur = ctx.current();
        const p = ctx.popup();
        if (!cur || !p || !opts.rewrite) return;
        readInto(cur);
        const source = cur.text;
        p.rewrite = { status: 'loading' };
        refreshPopover();
        Promise.resolve()
          .then(() => opts.rewrite(source, instruction))
          .then(
            (res) => {
              if (ctx.popup() !== p) return;
              if (!res || res.error || typeof res.text !== 'string' || !res.text) {
                p.rewrite = { status: 'error', error: (res && res.error) || 'No rewrite returned' };
              } else {
                p.rewrite = { status: 'preview', text: res.text, source, rewriteId: res.rewrite_id || null };
              }
              refreshPopover();
            },
            (err) => {
              if (ctx.popup() !== p) return;
              p.rewrite = { status: 'error', error: (err && err.message) || 'Rewrite failed' };
              refreshPopover();
            },
          );
      },
      applyRewrite() {
        const cur = ctx.current();
        const popup = ctx.popup();
        if (!cur || !popup || popup.rewrite.status !== 'preview') return;
        const { text, source, rewriteId } = popup.rewrite;
        readInto(cur);
        if (cur.text !== source) {
          popup.rewrite = { status: 'error', error: 'The text changed since the rewrite was requested.' };
          refreshPopover();
          return;
        }
        closePopover();
        if (rewriteId) record({ type: 'rewrite_applied', rewrite_id: rewriteId, final: text });
        D.replaceText(win, cur, 0, source.length, text);
      },
      cancelRewrite() {
        const popup = ctx.popup();
        if (!popup) return;
        if (popup.rewrite && popup.rewrite.status === 'preview' && popup.rewrite.rewriteId) record({ type: 'rewrite_discarded', rewrite_id: popup.rewrite.rewriteId });
        popup.rewrite = { status: 'idle' };
        refreshPopover();
      },
    };
  }

  root.ZoraiWritingCoreActions = { createActions };
})(globalThis);
