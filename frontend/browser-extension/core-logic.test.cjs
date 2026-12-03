const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadLogic() {
  vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'core-logic.js'), 'utf8'));
  return globalThis.ZoraiWritingCoreLogic;
}

const L = loadLogic();

function txt(value) {
  return { nodeType: 3, nodeName: '#text', nodeValue: value, childNodes: [], parentNode: null };
}

function el(tag, children) {
  const node = { nodeType: 1, nodeName: tag.toUpperCase(), childNodes: children || [], parentNode: null };
  for (const c of node.childNodes) c.parentNode = node;
  return node;
}

function textAt(point) {
  return point.node.nodeValue;
}

test('password fields are never sent to the checker', () => {
  assert.equal(L.skipReason({ tagName: 'INPUT', type: 'password' }), 'password');
  assert.equal(L.skipReason({ tagName: 'input', type: 'PASSWORD' }), 'password');
});

test('fields the browser marks as credentials, card data or one-time codes are skipped even when shown as text', () => {
  for (const autocomplete of ['cc-number', 'billing cc-csc', 'one-time-code', 'current-password', 'section-a new-password']) {
    assert.equal(L.skipReason({ tagName: 'INPUT', type: 'text', autocomplete }), 'autocomplete', autocomplete);
  }
  assert.equal(L.skipReason({ tagName: 'INPUT', type: 'text', autocomplete: 'name' }), null);
});

test('fields the user cannot edit are skipped because a fix could never be applied', () => {
  assert.equal(L.skipReason({ tagName: 'TEXTAREA', readOnly: true }), 'readonly');
  assert.equal(L.skipReason({ tagName: 'TEXTAREA', disabled: true }), 'disabled');
  assert.equal(L.skipReason({ tagName: 'TEXTAREA', hidden: true }), 'hidden');
});

test('non-prose inputs are skipped so emails, numbers and URLs are not flagged as typos', () => {
  for (const type of ['email', 'number', 'tel', 'url', 'checkbox', 'date']) {
    assert.equal(L.skipReason({ tagName: 'INPUT', type }), 'type', type);
  }
  assert.equal(L.skipReason({ tagName: 'INPUT', type: 'text' }), null);
  assert.equal(L.skipReason({ tagName: 'INPUT', type: 'search' }), null);
  assert.equal(L.skipReason({ tagName: 'TEXTAREA' }), null);
  assert.equal(L.skipReason({ tagName: 'DIV', isContentEditable: true }), null);
  assert.equal(L.skipReason({ tagName: 'DIV' }), 'not-editable');
});

test('text above the server limit is not tracked because the server would reject it', () => {
  assert.equal(L.skipReason({ tagName: 'TEXTAREA', textLength: L.MAX_TEXT_LENGTH }), null);
  assert.equal(L.skipReason({ tagName: 'TEXTAREA', textLength: L.MAX_TEXT_LENGTH + 1 }), 'too-large');
});

test('matches with offsets outside the checked text are dropped so we never underline the wrong characters', () => {
  const text = 'Teh cat';
  const out = L.filterMatches(
    [
      { offset: 0, length: 3, ruleId: 'MORFOLOGIK', category: 'TYPOS', replacements: ['The'] },
      { offset: 5, length: 10, ruleId: 'X' },
      { offset: -1, length: 2, ruleId: 'X' },
      { offset: 1.5, length: 2, ruleId: 'X' },
      { offset: 2, length: 0, ruleId: 'X' },
    ],
    text,
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].word, 'Teh');
  assert.equal(out[0].spelling, true);
});

test('at most five replacements are offered and a no-op replacement is hidden', () => {
  const [m] = L.filterMatches(
    [{ offset: 0, length: 3, ruleId: 'R', replacements: ['Teh', 'The', 'Tea', 'Ten', 'Tech', 'Tee', 'Toe'] }],
    'Teh',
  );
  assert.deepEqual(m.replacements, ['The', 'Tea', 'Ten', 'Tech', 'Tee']);
});

test('"Ignore" hides the same rule on the same word for the rest of the session but not other words', () => {
  const ignored = new Set([L.ignoreKey('RULE', 'teh')]);
  const out = L.filterMatches(
    [
      { offset: 0, length: 3, ruleId: 'RULE' },
      { offset: 4, length: 3, ruleId: 'RULE' },
    ],
    'teh hte',
    { ignored },
  );
  assert.deepEqual(out.map((m) => m.word), ['hte']);
});

test('words added to the dictionary stop being flagged as spelling, but grammar issues on them remain', () => {
  const dictionary = new Set(['Zorai']);
  const out = L.filterMatches(
    [
      { offset: 0, length: 5, ruleId: 'SPELL', category: 'TYPOS' },
      { offset: 0, length: 5, ruleId: 'CAPS', category: 'GRAMMAR', issueType: 'grammar' },
    ],
    'Zorai',
    { dictionary },
  );
  assert.deepEqual(out.map((m) => m.ruleId), ['CAPS']);
});

test('misspelling issueType counts as spelling even without the TYPOS category', () => {
  assert.equal(L.isSpelling({ issueType: 'misspelling', category: 'MISC' }), true);
  assert.equal(L.isSpelling({ category: { id: 'TYPOS' } }), true);
  assert.equal(L.isSpelling({ category: 'GRAMMAR', issueType: 'grammar' }), false);
});

test('overlapping matches are reduced so underlines never nest', () => {
  const out = L.filterMatches(
    [
      { offset: 4, length: 2, ruleId: 'B' },
      { offset: 0, length: 6, ruleId: 'A' },
      { offset: 7, length: 2, ruleId: 'C' },
    ],
    'abcdefghij',
  );
  assert.deepEqual(out.map((m) => m.ruleId), ['A', 'C']);
});

test('a response for older text or an older request is stale and must not be painted', () => {
  assert.equal(L.isStale({ seq: 2, text: 'abc' }, { seq: 2, text: 'abc' }), false);
  assert.equal(L.isStale({ seq: 1, text: 'abc' }, { seq: 2, text: 'abc' }), true);
  assert.equal(L.isStale({ seq: 2, text: 'abc' }, { seq: 2, text: 'abcd' }), true);
});

test('typing keeps underlines that the edit did not touch and moves the ones after it', () => {
  const old = 'teh cat sat on teh mat';
  const matches = [
    { offset: 0, length: 3, ruleId: 'A' },
    { offset: 4, length: 3, ruleId: 'B' },
    { offset: 15, length: 3, ruleId: 'C' },
  ];
  const next = 'teh cat XX sat on teh mat';
  const out = L.rebaseMatches(matches, old, next);
  assert.deepEqual(out.map((m) => [m.ruleId, next.slice(m.offset, m.offset + m.length)]), [
    ['A', 'teh'],
    ['B', 'cat'],
    ['C', 'teh'],
  ]);
});

test('an edit inside or right next to a flagged word drops its underline until the next check', () => {
  const matches = [{ offset: 0, length: 3, ruleId: 'A' }];
  assert.deepEqual(L.rebaseMatches(matches, 'teh', 'the'), []);
  assert.deepEqual(L.rebaseMatches(matches, 'teh', 'tehs'), []);
});

test('a caret anywhere on a flagged word, including its edges, selects that match', () => {
  const matches = [{ offset: 4, length: 3 }, { offset: 10, length: 2 }];
  assert.equal(L.matchAtOffset(matches, 4), 0);
  assert.equal(L.matchAtOffset(matches, 7), 0);
  assert.equal(L.matchAtOffset(matches, 8), -1);
  assert.equal(L.matchAtOffset(matches, 11), 1);
  assert.equal(L.matchAtOffset(matches, null), -1);
});

test('contenteditable text uses one newline per <br> and per block boundary, matching what is sent to the checker', () => {
  const root = el('div', [
    el('div', [txt('Hello '), el('b', [txt('wrold')])]),
    el('div', [el('br')]),
    el('p', [txt('Line'), el('br'), txt('two')]),
    el('script', [txt('ignored()')]),
  ]);
  const { text, segments } = L.extractText(root);
  assert.equal(text, 'Hello wrold\n\nLine\ntwo');
  assert.equal(segments.length, 4);
});

test('every text offset maps back to the same character in the DOM, so underlines land on the flagged word', () => {
  const root = el('div', [
    el('p', [txt('Teh '), el('i', [txt('quikc')]), txt(' fox')]),
    el('p', [txt('jumpd')]),
  ]);
  const { text, segments } = L.extractText(root);
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') continue;
    const start = L.offsetToPoint(segments, i, 'start');
    assert.equal(textAt(start)[start.offset], text[i], `offset ${i}`);
    const end = L.offsetToPoint(segments, i + 1, 'end');
    assert.equal(textAt(end)[end.offset - 1], text[i], `end offset ${i + 1}`);
  }
  const word = text.indexOf('jumpd');
  const a = L.offsetToPoint(segments, word, 'start');
  const b = L.offsetToPoint(segments, word + 5, 'end');
  assert.equal(a.node, b.node);
  assert.equal(a.node.nodeValue.slice(a.offset, b.offset), 'jumpd');
});

test('a match spanning a block boundary starts and ends inside real text nodes', () => {
  const first = txt('end');
  const second = txt('start');
  const root = el('div', [el('div', [first]), el('div', [second])]);
  const { text, segments } = L.extractText(root);
  assert.equal(text, 'end\nstart');
  assert.deepEqual(L.offsetToPoint(segments, 3, 'start'), { node: second, offset: 0 });
  assert.deepEqual(L.offsetToPoint(segments, 4, 'end'), { node: first, offset: 3 });
});

test('caret positions convert back to the same offsets used for matches', () => {
  const a = txt('Hello ');
  const b = txt('wrold');
  const bold = el('b', [b]);
  const line = el('div', [a, bold]);
  const second = txt('next');
  const root = el('div', [line, el('div', [second])]);
  const { segments } = L.extractText(root);
  assert.equal(L.pointToOffset(segments, b, 2), 8);
  assert.equal(L.pointToOffset(segments, line, 1), 6);
  assert.equal(L.pointToOffset(segments, line, 2), 11);
  assert.equal(L.pointToOffset(segments, second, 0), 12);
  assert.equal(L.pointToOffset(segments, txt('elsewhere'), 0), null);
});

test('appearance colours that are not plain hex are replaced by defaults, so settings can never inject CSS', () => {
  const hostile = [
    'red; } * { display: none } .x {',
    '#fff;background:url(https://evil.test)',
    'url(javascript:alert(1))',
    'var(--x)',
    '#12345',
    '#ggg',
    'expression(alert(1))',
    '#fff\n}',
  ];
  for (const value of hostile) {
    const a = L.sanitizeAppearance({ spellingColor: value, grammarColor: value });
    assert.equal(a.spellingColor, L.DEFAULT_APPEARANCE.spellingColor, value);
    assert.equal(a.grammarColor, L.DEFAULT_APPEARANCE.grammarColor, value);
  }
  assert.deepEqual(L.sanitizeAppearance({ spellingColor: '#ABC', grammarColor: '#00ff88', underline: 'dotted', thickness: 3 }), {
    spellingColor: '#abc',
    grammarColor: '#00ff88',
    underline: 'dotted',
    thickness: 3,
  });
});

test('unknown underline styles and thicknesses fall back to defaults instead of reaching the stylesheet', () => {
  for (const raw of [null, 'x', 42, {}, { underline: 'double; color: red', thickness: 9 }, { underline: 'WAVY', thickness: '2px' }]) {
    assert.deepEqual(L.sanitizeAppearance(raw), Object.assign({}, L.DEFAULT_APPEARANCE));
  }
  assert.equal(L.sanitizeAppearance({ thickness: '1' }).thickness, 1);
});

test('a missing spelling engine is shown as a neutral notice, not as an error, so the user is not alarmed', () => {
  const base = { active: true, busy: false, matches: [], empty: false };
  const notice = L.buttonState(Object.assign({}, base, { notice: 'Spelling engine unavailable' }));
  assert.equal(notice.kind, 'notice');
  assert.equal(notice.title, 'Spelling engine unavailable');
  const error = L.buttonState(Object.assign({}, base, { error: 'HTTP 500' }));
  assert.equal(error.kind, 'error');
  assert.match(error.title, /HTTP 500/);
});

test('the button reports every state the user needs to tell apart', () => {
  const base = { active: true, busy: false, matches: [], empty: false };
  const s = (extra) => L.buttonState(Object.assign({}, base, extra));
  assert.equal(s({ busy: true, matches: [{ spelling: true }] }).kind, 'checking');
  assert.equal(s({}).kind, 'clean');
  assert.equal(s({ empty: true }).kind, 'idle');
  assert.equal(s({ paused: true }).kind, 'paused');
  const issues = s({ matches: [{ spelling: false }, { spelling: true }] });
  assert.deepEqual([issues.kind, issues.count, issues.spelling], ['issues', 2, true]);
  assert.equal(s({ matches: [{ spelling: false }] }).spelling, false);
  assert.equal(L.buttonState({ active: false, reason: 'off' }).kind, 'off');
  assert.equal(L.buttonState({ active: false, reason: 'paused' }).kind, 'paused');
  assert.equal(L.buttonState({ active: false, reason: null }), null);
  assert.equal(s({ blocked: true }), null);
  for (const st of [s({}), s({ busy: true }), s({ error: 'x' }), s({ matches: [{}] }), L.buttonState({ active: false, reason: 'off' })]) {
    assert.ok(st.title && st.title.length > 5, st.kind);
  }
});

test('a dragged button is kept fully inside the viewport so it can never be lost off-screen', () => {
  const size = L.BUTTON_SIZE;
  assert.deepEqual(L.clampToViewport(-500, -20, size, 800, 600), { left: 4, top: 4 });
  assert.deepEqual(L.clampToViewport(5000, 9000, size, 800, 600), { left: 800 - size - 4, top: 600 - size - 4 });
  assert.deepEqual(L.clampToViewport(100, 200, size, 800, 600), { left: 100, top: 200 });
  const far = L.buttonPlacement({ left: 0, top: 0, right: 300, bottom: 100 }, { dx: 9000, dy: -9000 }, 800, 600);
  assert.deepEqual(far, { left: 800 - size - 4, top: 4 });
});

test('the remembered position is relative to the field, so the button follows whichever field is focused', () => {
  const offset = L.offsetFrom({ right: 400, bottom: 300 }, 380, 250);
  assert.deepEqual(offset, { dx: -20, dy: -50 });
  assert.deepEqual(L.buttonPlacement({ left: 0, top: 0, right: 600, bottom: 500 }, offset, 1000, 1000), { left: 580, top: 450 });
  assert.deepEqual(L.buttonPlacement({ left: 0, top: 0, right: 600, bottom: 500 }, null, 1000, 1000), {
    left: 600 + L.DEFAULT_BUTTON_OFFSET.dx,
    top: 500 + L.DEFAULT_BUTTON_OFFSET.dy,
  });
  for (const bad of [null, {}, { dx: 'a', dy: 1 }, { dx: Infinity, dy: 0 }]) assert.equal(L.sanitizeOffset(bad), null);
});

test('an empty field still offers rewrite and improve, disabled with the reason, so the button never looks dead', () => {
  const items = L.buttonMenuItems({ issues: 0, canRewrite: false, hasText: false, rewriteAvailable: true });
  assert.deepEqual(items.map((i) => i.id), ['rewrite', 'improve']);
  assert.ok(items.every((i) => i.disabled && i.hint === 'Type some text first'));
  const ready = L.buttonMenuItems({ issues: 2, canRewrite: true, hasText: true, rewriteAvailable: true });
  assert.deepEqual(ready.map((i) => i.id), ['issues', 'rewrite', 'improve']);
  assert.ok(ready.every((i) => !i.disabled));
});

test('right-click offers moving the button back only after it was moved, plus settings and turn off', () => {
  assert.deepEqual(L.contextMenuItems({ canOpenSettings: true, canTurnOff: true, moved: false }).map((i) => i.id), ['settings', 'off']);
  assert.deepEqual(L.contextMenuItems({ canOpenSettings: false, canTurnOff: true, moved: true }).map((i) => i.id), ['reset', 'off']);
});

test('by default the button stays inside a short one-line field instead of covering what sits above it', () => {
  const oneLine = { left: 40, top: 150, right: 400, bottom: 176 };
  const p = L.buttonPlacement(oneLine, null, 1000, 1000);
  assert.ok(p.top >= oneLine.top, `top ${p.top} escaped above the field`);
  assert.equal(p.left, 400 - 28);
  const dragged = L.buttonPlacement(oneLine, { dx: -28, dy: -80 }, 1000, 1000);
  assert.equal(dragged.top, 176 - 80);
});
