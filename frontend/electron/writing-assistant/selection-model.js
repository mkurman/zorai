(function (root) {
    const DEFAULT_APPEARANCE = { spellingColor: '#e5484d', grammarColor: '#f5a524', underline: 'wavy', thickness: 2 };
    const UNDERLINES = ['wavy', 'solid', 'dotted', 'dashed'];
    const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

    function applyReplacement(text, matches, index, replacement) {
        const target = matches[index];
        if (!target) return { text, matches };
        const end = target.offset + target.length;
        const nextText = text.slice(0, target.offset) + replacement + text.slice(end);
        const delta = replacement.length - target.length;
        const nextMatches = [];
        matches.forEach((match, position) => {
            if (position === index) return;
            const matchEnd = match.offset + match.length;
            if (matchEnd <= target.offset) nextMatches.push(match);
            else if (match.offset >= end) nextMatches.push({ ...match, offset: match.offset + delta });
        });
        return { text: nextText, matches: nextMatches };
    }

    function shiftMatches(previous, next, matches) {
        if (previous === next) return matches;
        const limit = Math.min(previous.length, next.length);
        let start = 0;
        while (start < limit && previous[start] === next[start]) start += 1;
        let tail = 0;
        while (tail < limit - start && previous[previous.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
        const oldEnd = previous.length - tail;
        const delta = next.length - previous.length;
        const result = [];
        for (const match of matches) {
            const matchEnd = match.offset + match.length;
            if (matchEnd < start) result.push(match);
            else if (match.offset > oldEnd) result.push({ ...match, offset: match.offset + delta });
        }
        return result;
    }

    function matchAt(matches, position) {
        let found = -1;
        matches.forEach((match, index) => {
            if (position < match.offset || position > match.offset + match.length) return;
            if (found < 0 || match.length < matches[found].length) found = index;
        });
        return found;
    }

    function segments(text, matches) {
        const ordered = [...matches].map((match, index) => ({ match, index })).sort((a, b) => a.match.offset - b.match.offset);
        const parts = [];
        let cursor = 0;
        for (const { match, index } of ordered) {
            if (match.offset < cursor) continue;
            if (match.offset > cursor) parts.push({ text: text.slice(cursor, match.offset), index: -1 });
            parts.push({ text: text.slice(match.offset, match.offset + match.length), index });
            cursor = match.offset + match.length;
        }
        if (cursor < text.length) parts.push({ text: text.slice(cursor), index: -1 });
        return parts;
    }

    function isSpelling(match) {
        return match.category === 'TYPOS' || match.issueType === 'misspelling';
    }

    function normalizeAppearance(appearance) {
        const source = appearance && typeof appearance === 'object' ? appearance : {};
        const color = (value, fallback) => (typeof value === 'string' && COLOR.test(value.trim()) ? value.trim() : fallback);
        const thickness = Number(source.thickness);
        return {
            spellingColor: color(source.spellingColor, DEFAULT_APPEARANCE.spellingColor),
            grammarColor: color(source.grammarColor, DEFAULT_APPEARANCE.grammarColor),
            underline: UNDERLINES.includes(source.underline) ? source.underline : DEFAULT_APPEARANCE.underline,
            thickness: [1, 2, 3].includes(thickness) ? thickness : DEFAULT_APPEARANCE.thickness,
        };
    }

    function checkBanner(result) {
        if (!result) return null;
        if (result.error) return { kind: 'error', message: String(result.error) };
        if (result.notice) return { kind: 'notice', message: String(result.notice) };
        if (result.paused) return { kind: 'notice', message: 'Writing Assistant is paused' };
        if (result.allowed === false) return { kind: 'notice', message: 'Writing Assistant is turned off' };
        return null;
    }

    function pushHistory(history, text, limit = 50) {
        if (history.length > 0 && history[history.length - 1] === text) return history;
        return [...history, text].slice(-limit);
    }

    function suggestionEvent(type, text, match, replacement) {
        const end = match.offset + match.length;
        const event = {
            type,
            rule_id: match.ruleId ?? '',
            category: match.category ?? '',
            issue_type: match.issueType ?? '',
            message: match.message || match.shortMessage || '',
            original: text.slice(match.offset, end),
            context_before: text.slice(Math.max(0, match.offset - 200), match.offset),
            context_after: text.slice(end, end + 200),
        };
        if (replacement !== undefined) event.replacement = replacement;
        return event;
    }

    root.ZoraiSelectionModel = { applyReplacement, checkBanner, pushHistory, isSpelling, matchAt, normalizeAppearance, segments, shiftMatches, suggestionEvent };
})(globalThis);
