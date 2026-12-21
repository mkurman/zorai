const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
const scripts = manifest.content_scripts[0].js;

for (const file of scripts.filter((f) => f !== 'content.js')) vm.runInThisContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), { filename: file });

test('every overlay module loads before the files that depend on it, and content.js stays last because Zorai injects all but it', () => {
  assert.equal(scripts[scripts.length - 1], 'content.js');
  const at = (f) => scripts.indexOf(f);
  for (const dep of ['core-logic.js', 'core-dom.js', 'core-ui.js', 'core-button.js', 'core-actions.js', 'core-watch.js']) {
    assert.ok(at(dep) >= 0 && at(dep) < at('core.js'), dep);
  }
  assert.ok(at('core-logic.js') < at('core-ui.js') && at('core-logic.js') < at('core-button.js'));
  assert.equal(typeof globalThis.ZoraiWritingCore.attach, 'function');
});

test('overlay files stay small enough to review', () => {
  for (const file of scripts) {
    const lines = fs.readFileSync(path.join(__dirname, file), 'utf8').split('\n').length;
    assert.ok(lines < 500, `${file} has ${lines} lines`);
  }
});

test('the underline stylesheet only ever contains sanitized appearance values', () => {
  const U = globalThis.ZoraiWritingCoreUi;
  const css = U.highlightCss({
    spellingColor: 'red } body { display: none',
    grammarColor: '#0f0',
    underline: 'wavy } * {',
    thickness: '3; color: red',
  });
  assert.doesNotMatch(css, /display|body|\* \{|color: red/);
  assert.match(css, /underline wavy #e5484d 2px/);
  assert.match(css, /underline wavy #0f0 2px/);
  assert.match(U.highlightCss({ underline: 'dashed', thickness: 1, spellingColor: '#123456' }), /underline dashed #123456 1px/);
});

function actionsFixture(record) {
  const replaced = [];
  const D = globalThis.ZoraiWritingCoreDom;
  const original = D.replaceText;
  D.replaceText = (_win, _cur, start, end, value) => replaced.push({ start, end, value });
  const text = 'I saw teh cat';
  const match = { offset: 6, length: 3, word: 'teh', ruleId: 'R', category: 'TYPOS', issueType: 'misspelling', message: 'Typo', spelling: true };
  const cur = { text, matches: [match] };
  let popup = { match, rewrite: { status: 'idle' } };
  const actions = globalThis.ZoraiWritingCoreActions.createActions({
    opts: record === undefined ? {} : { record },
    win: {},
    ignored: new Set(),
    dictionary: new Set(),
    current: () => cur,
    popup: () => popup,
    readInto() {},
    schedule() {},
    closePopover() { popup = null; },
    refreshPopover() {},
    dropMatches() {},
  });
  return { actions, replaced, restore: () => { D.replaceText = original; }, setPopup: (next) => { popup = next; } };
}

test('a failing dataset hook never stops the fix from being applied', async () => {
  for (const record of [() => { throw new Error('boom'); }, () => Promise.reject(new Error('boom')), undefined]) {
    const fx = actionsFixture(record);
    try {
      fx.actions.replace('the');
      assert.deepEqual(fx.replaced, [{ start: 6, end: 9, value: 'the' }]);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      fx.restore();
    }
  }
});

test('accepting, ignoring and adding a word are recorded with the flagged span and its surroundings', async () => {
  const events = [];
  for (const act of ['replace', 'ignore', 'addWord']) {
    const fx = actionsFixture((event) => events.push(event));
    try {
      if (act === 'replace') fx.actions.replace('the');
      else fx.actions[act]();
    } finally {
      fx.restore();
    }
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.map((e) => e.type), ['suggestion_accepted', 'suggestion_ignored', 'word_added']);
  assert.deepEqual(events[0], { type: 'suggestion_accepted', rule_id: 'R', category: 'TYPOS', issue_type: 'misspelling', message: 'Typo', original: 'teh', context_before: 'I saw ', context_after: ' cat', replacement: 'the' });
  assert.equal('replacement' in events[1], false);
});

test('applying or cancelling a previewed rewrite is recorded against the rewrite it came from', async () => {
  const events = [];
  const fx = actionsFixture((event) => events.push(event));
  try {
    fx.setPopup({ match: null, rewrite: { status: 'preview', text: 'I saw the cat', source: 'I saw teh cat', rewriteId: 'rw-1' } });
    fx.actions.cancelRewrite();
    fx.setPopup({ match: null, rewrite: { status: 'preview', text: 'I saw the cat', source: 'I saw teh cat', rewriteId: 'rw-2' } });
    fx.actions.applyRewrite();
  } finally {
    fx.restore();
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, [{ type: 'rewrite_discarded', rewrite_id: 'rw-1' }, { type: 'rewrite_applied', rewrite_id: 'rw-2', final: 'I saw the cat' }]);
  assert.deepEqual(fx.replaced, [{ start: 0, end: 13, value: 'I saw the cat' }]);
});

test('text cleared by the page itself (e.g. after sending a message) is noticed without an input event', () => {
  const timers = [];
  const win = {
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval: (id) => { timers[id - 1] = null; },
  };
  const el = { value: 'teh draft' };
  let cur = { el, text: 'teh draft' };
  let changes = 0;
  globalThis.ZoraiWritingCoreWatch.watchValue(win, el, cur, () => cur, () => { changes += 1; cur.text = el.value; });
  timers[0]();
  assert.equal(changes, 0);
  el.value = '';
  timers[0]();
  assert.equal(changes, 1);
  cur = { el, text: '' };
  timers[0]();
  assert.equal(timers[0], null);
  assert.equal(changes, 1);
});

test('the full panel gets the field text and issues, and Replace swaps the whole current field text even if it changed meanwhile', () => {
  const D = globalThis.ZoraiWritingCoreDom;
  const original = D.replaceText;
  const replaced = [];
  D.replaceText = (_win, st, start, end, value) => replaced.push({ el: st.el, start, end, value });
  const match = { offset: 6, length: 3, word: 'teh', ruleId: 'R', category: 'TYPOS', spelling: true };
  const el = { value: 'I saw teh cat', getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 20 }) };
  const cur = { el, text: el.value, matches: [match], error: null, notice: null };
  let session = null;
  try {
    const actions = globalThis.ZoraiWritingCoreActions.createActions({
      opts: { openPanel: (s) => { session = s; }, rewrite: () => null },
      win: {},
      ignored: new Set(),
      dictionary: new Set(),
      current: () => cur,
      popup: () => null,
      readInto: (st) => { st.text = st.el.value; },
      schedule() {},
      closePopover() {},
      refreshPopover() {},
      dropMatches() {},
      appearance: () => ({ underline: 'wavy' }),
    });
    actions.openPanel({ left: 1, top: 2, right: 3, bottom: 4 });
    assert.equal(session.text, 'I saw teh cat');
    assert.deepEqual(session.matches, [match]);
    assert.equal(session.aiRewrites, true);
    assert.deepEqual(session.anchor, { left: 1, top: 2, right: 3, bottom: 4 });
    el.value = 'I saw teh cat!!';
    session.replace('I saw the cat.');
    assert.deepEqual(replaced, [{ el, start: 0, end: 15, value: 'I saw the cat.' }]);
  } finally {
    D.replaceText = original;
  }
});

test('with part of the field selected, the full panel checks only that part and Replace writes back only over it', () => {
  const D = globalThis.ZoraiWritingCoreDom;
  const original = D.replaceText;
  const replaced = [];
  D.replaceText = (_win, st, start, end, value) => replaced.push({ start, end, value });
  const inside = { offset: 10, length: 3, word: 'teh', ruleId: 'R', category: 'TYPOS', spelling: true };
  const outside = { offset: 0, length: 4, word: 'Keep', ruleId: 'R', category: 'TYPOS', spelling: true };
  const el = { kind: 'field', value: 'Keep this teh part. Rest.', selectionStart: 5, selectionEnd: 19, getBoundingClientRect: () => ({ left: 0, top: 0, right: 1, bottom: 1 }) };
  const cur = { el, kind: 'field', text: el.value, matches: [outside, inside], error: null, notice: null };
  let session = null;
  try {
    const actions = globalThis.ZoraiWritingCoreActions.createActions({
      opts: { openPanel: (s) => { session = s; } },
      win: {},
      ignored: new Set(),
      dictionary: new Set(),
      current: () => cur,
      popup: () => null,
      readInto: (st) => { st.text = st.el.value; },
      schedule() {},
      closePopover() {},
      refreshPopover() {},
      dropMatches() {},
      appearance: () => ({}),
    });
    actions.openPanel(null);
    assert.equal(session.text, 'this teh part.');
    assert.deepEqual(session.matches.map((m) => [m.word, m.offset]), [['teh', 5]]);
    session.replace('this the part.');
    assert.deepEqual(replaced, [{ start: 5, end: 19, value: 'this the part.' }]);
  } finally {
    D.replaceText = original;
  }
});
