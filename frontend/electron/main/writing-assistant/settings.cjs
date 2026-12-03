const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    paused: false,
    languageToolUrl: 'http://127.0.0.1:8081',
    serverJar: '',
    port: 39217,
    aiRewrites: true,
    inZorai: true,
    siteMode: 'blocklist',
    sites: [],
    dictionary: [],
    shortcut: 'CommandOrControl+Alt+G',
    rewrite: Object.freeze({ provider: '', model: '', effort: '' }),
    appearance: Object.freeze({ spellingColor: '#e5484d', grammarColor: '#f5a524', underline: 'wavy', thickness: 2 }),
    dataset: Object.freeze({ enabled: false }),
});

const REWRITE_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const UNDERLINE_STYLES = new Set(['wavy', 'solid', 'dotted', 'dashed']);

function normalizeColor(value, fallback) {
    const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(raw) ? raw : fallback;
}

function normalizeAppearance(input) {
    const source = input && typeof input === 'object' ? input : {};
    const defaults = DEFAULT_SETTINGS.appearance;
    const thickness = Number(source.thickness);
    return {
        spellingColor: normalizeColor(source.spellingColor, defaults.spellingColor),
        grammarColor: normalizeColor(source.grammarColor, defaults.grammarColor),
        underline: UNDERLINE_STYLES.has(source.underline) ? source.underline : defaults.underline,
        thickness: [1, 2, 3].includes(thickness) ? thickness : defaults.thickness,
    };
}

function normalizeRewrite(input) {
    const source = input && typeof input === 'object' ? input : {};
    const text = (value) => (typeof value === 'string' ? value.trim() : '');
    const provider = text(source.provider);
    const effort = text(source.effort).toLowerCase();
    return { provider, model: provider ? text(source.model) : '', effort: REWRITE_EFFORTS.has(effort) ? effort : '' };
}

function normalizeSite(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return '';
    try {
        return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname;
    } catch {
        return '';
    }
}

function uniqueStrings(values, normalize) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    for (const value of values) {
        const normalized = normalize(value);
        if (normalized) seen.add(normalized);
    }
    return [...seen];
}

function normalizeSettings(input) {
    const source = input && typeof input === 'object' ? input : {};
    const port = Number(source.port);
    const url = typeof source.languageToolUrl === 'string' && /^https?:\/\//i.test(source.languageToolUrl.trim())
        ? source.languageToolUrl.trim().replace(/\/+$/, '')
        : DEFAULT_SETTINGS.languageToolUrl;
    return {
        enabled: Boolean(source.enabled),
        paused: Boolean(source.paused),
        languageToolUrl: url,
        serverJar: typeof source.serverJar === 'string' ? source.serverJar.trim() : '',
        port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_SETTINGS.port,
        aiRewrites: source.aiRewrites === undefined ? DEFAULT_SETTINGS.aiRewrites : Boolean(source.aiRewrites),
        inZorai: source.inZorai === undefined ? DEFAULT_SETTINGS.inZorai : Boolean(source.inZorai),
        siteMode: source.siteMode === 'allowlist' ? 'allowlist' : 'blocklist',
        sites: uniqueStrings(source.sites, normalizeSite),
        dictionary: uniqueStrings(source.dictionary, (word) => String(word ?? '').trim()),
        shortcut: typeof source.shortcut === 'string' ? source.shortcut.trim() : DEFAULT_SETTINGS.shortcut,
        rewrite: normalizeRewrite(source.rewrite),
        appearance: normalizeAppearance(source.appearance),
        dataset: { enabled: source.dataset?.enabled === true },
    };
}

function isOriginAllowed(settings, origin) {
    if (!origin) return true;
    let host = '';
    try {
        host = new URL(origin).hostname.toLowerCase();
    } catch {
        return settings.siteMode !== 'allowlist';
    }
    const listed = settings.sites.some((site) => host === site || host.endsWith(`.${site}`));
    return settings.siteMode === 'allowlist' ? listed : !listed;
}

function deferredTurnOff(store, defer = setImmediate) {
    defer(() => store.update({ enabled: false }));
    return { ok: true };
}

function createWritingAssistantStore(directory, { fsModule = fs } = {}) {
    const settingsFile = path.join(directory, 'settings.json');
    const tokenFile = path.join(directory, 'token');
    let settings = null;
    const listeners = new Set();

    function ensureDirectory() {
        fsModule.mkdirSync(directory, { recursive: true, mode: 0o700 });
    }

    function load() {
        if (settings) return settings;
        try {
            settings = normalizeSettings(JSON.parse(fsModule.readFileSync(settingsFile, 'utf8')));
        } catch {
            settings = normalizeSettings({});
        }
        return settings;
    }

    function update(patch) {
        const previous = load();
        settings = normalizeSettings({ ...previous, ...(patch && typeof patch === 'object' ? patch : {}) });
        ensureDirectory();
        fsModule.writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
        for (const listener of listeners) listener(settings, previous);
        return settings;
    }

    function readToken() {
        try {
            return fsModule.readFileSync(tokenFile, 'utf8').trim();
        } catch {
            return '';
        }
    }

    function token() {
        const existing = readToken();
        return /^[0-9a-f]{64}$/.test(existing) ? existing : regenerateToken();
    }

    function regenerateToken() {
        ensureDirectory();
        const next = crypto.randomBytes(32).toString('hex');
        fsModule.writeFileSync(tokenFile, `${next}\n`, { mode: 0o600 });
        return next;
    }

    return {
        directory,
        tokenFile,
        get: load,
        update,
        token,
        regenerateToken,
        onChange(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

module.exports = { DEFAULT_SETTINGS, createWritingAssistantStore, deferredTurnOff, isOriginAllowed, normalizeAppearance, normalizeRewrite, normalizeSettings, normalizeSite };
