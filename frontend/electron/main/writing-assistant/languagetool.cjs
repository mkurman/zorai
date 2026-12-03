const { spawn } = require('child_process');

const MAX_TEXT_CHARS = 20000;
const MAX_REPLACEMENTS = 5;
const LANGUAGETOOL_MISSING_NOTICE = "Spelling and grammar checks need LanguageTool. Install it in one click in Settings → Writing Assistant.";
const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

function toMatch(raw) {
    const offset = Number(raw?.offset);
    const length = Number(raw?.length);
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0) return null;
    return {
        offset,
        length,
        message: String(raw?.message ?? ''),
        shortMessage: String(raw?.shortMessage ?? ''),
        replacements: (Array.isArray(raw?.replacements) ? raw.replacements : [])
            .map((entry) => (typeof entry?.value === 'string' ? entry.value : ''))
            .filter(Boolean)
            .slice(0, MAX_REPLACEMENTS),
        ruleId: String(raw?.rule?.id ?? ''),
        category: String(raw?.rule?.category?.id ?? ''),
        issueType: String(raw?.rule?.issueType ?? ''),
    };
}

function normalizeMatches(text, rawMatches, dictionary = []) {
    const known = new Set(dictionary.map((word) => word.toLowerCase()));
    return (Array.isArray(rawMatches) ? rawMatches : [])
        .map(toMatch)
        .filter((match) => match && match.offset + match.length <= text.length)
        .filter((match) => !known.has(text.slice(match.offset, match.offset + match.length).toLowerCase()));
}

async function checkWithLanguageTool({ url, text, dictionary = [], fetchImpl = fetch, timeoutMs = 15000 }) {
    if (typeof text !== 'string' || !text.trim()) return [];
    if (text.length > MAX_TEXT_CHARS) throw new Error(`text is longer than ${MAX_TEXT_CHARS} characters`);
    const body = new URLSearchParams({ text, language: 'auto', preferredVariants: 'en-US,de-DE,pt-PT,ca-ES' });
    const response = await fetchImpl(`${url}/v2/check`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`LanguageTool answered ${response.status}`);
    const payload = await response.json();
    return normalizeMatches(text, payload?.matches, dictionary);
}

function isConnectionFailure(error) {
    if (!error) return false;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
    if (CONNECTION_ERROR_CODES.has(error.code) || CONNECTION_ERROR_CODES.has(error.cause?.code)) return true;
    return /fetch failed|ECONNREFUSED|unreachable|timed? ?out/i.test(String(error.message ?? ''));
}

async function checkTextResult({ url, text, dictionary = [], checkImpl = checkWithLanguageTool }) {
    try {
        return { reachable: true, matches: await checkImpl({ url, text, dictionary }) };
    } catch (error) {
        if (isConnectionFailure(error)) return { reachable: false, matches: [], notice: LANGUAGETOOL_MISSING_NOTICE };
        return { reachable: null, matches: [], error: `LanguageTool: ${error.message}` };
    }
}

async function isLanguageToolReachable(url, { fetchImpl = fetch, timeoutMs = 1500 } = {}) {
    try {
        const response = await fetchImpl(`${url}/v2/languages`, { signal: AbortSignal.timeout(timeoutMs) });
        return response.ok;
    } catch {
        return false;
    }
}

function localPort(url) {
    try {
        const parsed = new URL(url);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) return null;
        return Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    } catch {
        return null;
    }
}

function createManagedLanguageTool({ spawnImpl = spawn, log = () => {} } = {}) {
    let child = null;
    let childKey = '';

    function stop() {
        if (child) {
            child.kill();
            log('info', 'writing-assistant: stopped LanguageTool server');
        }
        child = null;
        childKey = '';
    }

    function ensure({ serverJar, languageToolUrl }) {
        const port = localPort(languageToolUrl);
        if (!serverJar || !port) {
            stop();
            return false;
        }
        const key = `${serverJar}:${port}`;
        if (child && childKey === key) return true;
        stop();
        child = spawnImpl('java', ['-cp', serverJar, 'org.languagetool.server.HTTPServer', '--port', String(port)], {
            stdio: 'ignore',
            detached: false,
        });
        childKey = key;
        const current = child;
        current.on('error', (error) => log('warn', 'writing-assistant: LanguageTool server failed to start', { error: error.message }));
        current.on('exit', (code) => {
            if (child === current) {
                child = null;
                childKey = '';
            }
            log('info', 'writing-assistant: LanguageTool server exited', { code });
        });
        log('info', 'writing-assistant: started LanguageTool server', { port });
        return true;
    }

    return { ensure, stop, isRunning: () => Boolean(child) };
}

module.exports = {
    LANGUAGETOOL_MISSING_NOTICE,
    MAX_TEXT_CHARS,
    checkTextResult,
    checkWithLanguageTool,
    createManagedLanguageTool,
    isConnectionFailure,
    isLanguageToolReachable,
    localPort,
    normalizeMatches,
};
