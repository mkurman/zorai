const { applyReplacement, checkBanner, isSpelling, pushHistory, matchAt, normalizeAppearance, segments, shiftMatches, suggestionEvent } = window.ZoraiSelectionModel;
const api = window.zoraiSelection;
const state = { text: '', original: '', history: [], lastSet: null, viewingOriginal: false, matches: [], active: -1, busy: false, banner: null, ignored: new Set(), checkId: 0, rewrite: null };
const $ = (id) => document.getElementById(id);
const editor = $('text');
const backdrop = $('backdrop');
const RECHECK_MS = 700;
let recheckTimer = null;

function record(event) {
    Promise.resolve().then(() => api.record?.(event)).catch(() => {});
}

function discardRewrite() {
    if (state.rewrite && state.rewrite.text === state.text) record({ type: 'rewrite_discarded', rewrite_id: state.rewrite.id });
    state.rewrite = null;
}

function matchKey(match, text) {
    return `${match.ruleId ?? ''}:${text.slice(match.offset, match.offset + match.length).toLowerCase()}`;
}

function setStatus(message, hasIssues = false) {
    $('status').textContent = message;
    $('status').classList.toggle('issues', hasIssues);
}

function updateStatus() {
    if (state.viewingOriginal) {
        setStatus('Original text');
        return;
    }
    if (state.busy || !state.text.trim()) return;
    const count = state.matches.length;
    if (count > 0) setStatus(`${count} issue${count === 1 ? '' : 's'}`, true);
    else if (state.banner) setStatus(state.banner.kind === 'error' ? 'Check failed' : 'Spelling check unavailable');
    else setStatus('No issues found');
}

function renderBanner() {
    const banner = state.banner;
    $('banner').hidden = !banner;
    if (!banner) return;
    $('banner').classList.toggle('error', banner.kind === 'error');
    $('banner').setAttribute('role', banner.kind === 'error' ? 'alert' : 'status');
    $('banner-message').textContent = banner.message;
    $('banner-settings').hidden = banner.kind === 'error';
}

function renderBackdrop() {
    if (state.viewingOriginal) {
        backdrop.replaceChildren(document.createTextNode(state.original));
        return;
    }
    const nodes = segments(state.text, state.matches).map((part) => {
        if (part.index < 0) return document.createTextNode(part.text);
        const mark = document.createElement('mark');
        mark.textContent = part.text;
        if (isSpelling(state.matches[part.index])) mark.classList.add('spell');
        if (part.index === state.active) mark.classList.add('active');
        return mark;
    });
    nodes.push(document.createTextNode('​'));
    backdrop.replaceChildren(...nodes);
    backdrop.scrollTop = editor.scrollTop;
}

function renderIssue() {
    const match = state.viewingOriginal ? null : state.matches[state.active];
    $('issue').hidden = !match;
    if (!match) return;
    const spelling = isSpelling(match);
    $('issue').classList.toggle('spell', spelling);
    $('issue-kind').textContent = spelling ? 'Spelling' : 'Grammar';
    $('issue-message').textContent = match.message || match.shortMessage || 'Possible issue';
    $('issue-replacements').replaceChildren(...(match.replacements ?? []).slice(0, 8).map((replacement) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chip';
        button.textContent = replacement || '(remove)';
        button.addEventListener('click', () => replaceActive(replacement));
        return button;
    }));
    $('issue-dictionary').hidden = !spelling;
}

function renderHistory() {
    const changed = state.original !== state.text;
    $('undo').disabled = state.viewingOriginal || state.history.length === 0;
    $('original').disabled = !changed && !state.viewingOriginal;
    const originalLabel = state.viewingOriginal ? 'Show edited text' : 'Show original text';
    $('original').title = originalLabel;
    $('original').setAttribute('aria-label', originalLabel);
    $('original').setAttribute('aria-pressed', String(state.viewingOriginal));
    $('original').classList.toggle('active', state.viewingOriginal);
    $('use-original').hidden = !state.viewingOriginal;
    editor.readOnly = state.viewingOriginal;
    const shown = state.viewingOriginal ? state.original : state.text;
    if (editor.value !== shown) editor.value = shown;
    document.body.classList.toggle('viewing-original', state.viewingOriginal);
    for (const button of document.querySelectorAll('#ai button, #recheck')) button.disabled = state.viewingOriginal || state.busy;
    $('original').disabled = $('original').disabled || state.busy;
}

function render() {
    renderHistory();
    renderBackdrop();
    renderIssue();
    renderBanner();
    updateStatus();
}

function setText(text, caret) {
    state.text = text;
    editor.value = text;
    if (typeof caret === 'number') editor.setSelectionRange(caret, caret);
}

function remember() {
    state.history = pushHistory(state.history, state.text);
}

function setProgrammatic(text, caret) {
    remember();
    setText(text, caret);
    state.lastSet = text;
}

function undo() {
    if (state.history.length === 0) return;
    discardRewrite();
    const previous = state.history[state.history.length - 1];
    state.history = state.history.slice(0, -1);
    setText(previous, previous.length);
    state.lastSet = state.history.length > 0 ? previous : null;
    state.matches = [];
    state.active = -1;
    render();
    void runCheck();
}

function replaceActive(replacement) {
    const target = state.matches[state.active];
    if (!target) return;
    record(suggestionEvent('suggestion_accepted', state.text, target, replacement));
    remember();
    state.lastSet = null;
    const next = applyReplacement(state.text, state.matches, state.active, replacement);
    state.matches = next.matches;
    setText(next.text, target.offset + replacement.length);
    state.lastSet = next.text;
    state.active = -1;
    editor.focus();
    render();
}

function acceptMatches(text, matches) {
    return (Array.isArray(matches) ? matches : []).filter((match) => !state.ignored.has(matchKey(match, text)));
}

async function runCheck() {
    clearTimeout(recheckTimer);
    const text = state.text;
    const id = ++state.checkId;
    if (!text.trim()) {
        state.matches = [];
        state.active = -1;
        render();
        return;
    }
    state.busy = true;
    setStatus('Checking…');
    const result = await api.check(text).catch((error) => ({ matches: [], error: error?.message || String(error) }));
    if (id !== state.checkId) return;
    state.busy = false;
    if (text !== state.text) return;
    state.matches = acceptMatches(text, result?.matches);
    state.banner = checkBanner(result);
    state.active = matchAt(state.matches, editor.selectionStart);
    render();
}

function scheduleCheck() {
    clearTimeout(recheckTimer);
    recheckTimer = setTimeout(() => void runCheck(), RECHECK_MS);
}

async function runRewrite(instruction) {
    state.busy = true;
    render();
    state.checkId += 1;
    setStatus('Rewriting…');
    const result = await api.rewrite(state.text, instruction).catch((error) => ({ text: '', error: error?.message || String(error) }));
    state.busy = false;
    if (result?.error || !result?.text) {
        state.banner = { kind: 'error', message: result?.error || 'The rewrite came back empty' };
        render();
        return;
    }
    setProgrammatic(result.text);
    state.rewrite = result.rewrite_id ? { id: result.rewrite_id, text: result.text } : null;
    if (state.rewrite) record({ type: 'rewrite_applied', rewrite_id: state.rewrite.id, final: result.text });
    state.matches = [];
    state.active = -1;
    state.banner = null;
    render();
    await runCheck();
}

function applyAppearance(appearance) {
    const value = normalizeAppearance(appearance);
    const style = document.documentElement.style;
    style.setProperty('--wa-spelling', value.spellingColor);
    style.setProperty('--wa-grammar', value.grammarColor);
    style.setProperty('--wa-underline', value.underline);
    style.setProperty('--wa-thickness', `${value.thickness}px`);
}

function selectAtCaret() {
    const index = editor.selectionStart === editor.selectionEnd ? matchAt(state.matches, editor.selectionStart) : -1;
    if (index === state.active) return;
    state.active = index;
    renderBackdrop();
    renderIssue();
}

editor.addEventListener('input', () => {
    const next = editor.value;
    state.matches = shiftMatches(state.text, next, state.matches);
    state.text = next;
    state.active = matchAt(state.matches, editor.selectionStart);
    render();
    scheduleCheck();
});
editor.addEventListener('scroll', () => { backdrop.scrollTop = editor.scrollTop; });
editor.addEventListener('click', selectAtCaret);
editor.addEventListener('keyup', (event) => {
    if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') selectAtCaret();
});
for (const button of document.querySelectorAll('#ai button')) {
    button.addEventListener('click', () => void runRewrite(button.dataset.instruction));
}
$('close').addEventListener('click', () => api.close());
$('banner-settings').addEventListener('click', () => api.openSettings());
$('recheck').addEventListener('click', () => void runCheck());
const CLOSE_AFTER_KEY = 'zorai.writingAssistant.closeAfterReplace';
const shownText = () => (state.viewingOriginal ? state.original : state.text);
try {
    $('close-after').checked = localStorage.getItem(CLOSE_AFTER_KEY) !== 'false';
} catch (_) {}
$('close-after').addEventListener('change', () => {
    try {
        localStorage.setItem(CLOSE_AFTER_KEY, String($('close-after').checked));
    } catch (_) {}
});
$('copy').addEventListener('click', () => void api.copy(shownText()).then(() => {
    record({ type: 'final_text', original: state.original, final: shownText(), action: 'copy' });
    $('copy').classList.add('done');
    $('copy').title = 'Copied';
    setTimeout(() => {
        $('copy').classList.remove('done');
        $('copy').title = 'Copy text';
    }, 1500);
}));
$('replace').addEventListener('click', async () => {
    $('replace').disabled = true;
    record({ type: 'final_text', original: state.original, final: shownText(), action: 'replace' });
    const result = await api.replace(shownText(), $('close-after').checked).catch((error) => ({ ok: false, error: error?.message || String(error) }));
    $('replace').disabled = false;
    if (result?.ok) return;
    state.banner = { kind: 'error', message: `Couldn't paste automatically (${result?.error || 'unknown error'}). The text is on your clipboard, so press Ctrl+V in your app.` };
    render();
});
$('undo').addEventListener('click', undo);
$('original').addEventListener('click', () => {
    state.viewingOriginal = !state.viewingOriginal;
    render();
    editor.focus();
});
$('use-original').addEventListener('click', () => {
    state.viewingOriginal = false;
    discardRewrite();
    setProgrammatic(state.original, state.original.length);
    state.matches = [];
    state.active = -1;
    render();
    void runCheck();
});
$('issue-ignore').addEventListener('click', () => {
    const match = state.matches[state.active];
    if (!match) return;
    record(suggestionEvent('suggestion_ignored', state.text, match));
    state.ignored.add(matchKey(match, state.text));
    state.matches = state.matches.filter((_, index) => index !== state.active);
    state.active = -1;
    render();
});
$('issue-dictionary').addEventListener('click', async () => {
    const match = state.matches[state.active];
    if (!match) return;
    const word = state.text.slice(match.offset, match.offset + match.length);
    record(suggestionEvent('word_added', state.text, match));
    await api.addToDictionary(word);
    state.matches = state.matches.filter((candidate) => state.text.slice(candidate.offset, candidate.offset + candidate.length).toLowerCase() !== word.toLowerCase());
    state.active = -1;
    render();
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') api.close();
    if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !state.viewingOriginal && state.lastSet !== null && state.lastSet === state.text) {
        event.preventDefault();
        undo();
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) $('replace').click();
});

function applyAccent(accent) {
    if (!accent) return;
    const style = document.documentElement.style;
    style.setProperty('--accent', accent);
    style.setProperty('--accent-soft', `color-mix(in srgb, ${accent} 14%, transparent)`);
}

api.onCommand?.((command) => {
    if (command.startsWith('rewrite:')) {
        if (!state.viewingOriginal && !state.busy && !$('ai').hidden) void runRewrite(command.slice('rewrite:'.length));
    } else if (command === 'undo-change') undo();
    else if (command === 'toggle-original' && !$('original').disabled) $('original').click();
    else if (command === 'recheck' && !state.viewingOriginal) void runCheck();
    else if (command === 'copy') $('copy').click();
    else if (command === 'replace') $('replace').click();
});

void api.init().then((payload) => {
    applyAccent(payload?.accent);
    applyAppearance(payload?.appearance);
    setText(payload?.text ?? '', 0);
    state.original = state.text;
    state.matches = acceptMatches(state.text, payload?.matches);
    state.active = state.matches.length > 0 ? 0 : -1;
    state.banner = checkBanner(payload);
    $('ai').hidden = !payload?.aiRewrites;
    render();
    if (!state.text) setStatus('Nothing selected');
    editor.focus();
});
