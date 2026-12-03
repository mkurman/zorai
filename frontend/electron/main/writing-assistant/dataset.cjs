const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { isOriginAllowed, normalizeSite } = require('./settings.cjs');

const MAX_FIELD_CHARS = 20000;
const FILE_PATTERN = /^events-\d{4}-\d{2}\.jsonl$/;
const SOURCES = new Set(['zorai', 'chrome', 'popup']);
const SUGGESTION_FIELDS = ['rule_id', 'category', 'issue_type', 'message', 'original', 'context_before', 'context_after'];
const EVENT_FIELDS = Object.freeze({
    suggestion_accepted: [...SUGGESTION_FIELDS, 'replacement'],
    suggestion_ignored: SUGGESTION_FIELDS,
    word_added: SUGGESTION_FIELDS,
    rewrite: ['rewrite_id', 'instruction', 'before', 'after', 'provider', 'model', 'effort', 'error'],
    rewrite_applied: ['rewrite_id', 'final'],
    rewrite_discarded: ['rewrite_id', 'final'],
    final_text: ['original', 'final', 'action'],
});
const REQUIRED_FIELDS = Object.freeze({
    rewrite_applied: ['rewrite_id'],
    rewrite_discarded: ['rewrite_id'],
    rewrite: ['rewrite_id'],
    final_text: ['final', 'action'],
});
const FINAL_ACTIONS = new Set(['copy', 'replace']);

function buildEvent(input, { now = () => new Date(), randomUUID = crypto.randomUUID } = {}) {
    const source = input && typeof input === 'object' ? input : null;
    const fields = source ? EVENT_FIELDS[source.type] : null;
    if (!fields || !Object.prototype.hasOwnProperty.call(EVENT_FIELDS, source.type)) return { error: 'unknown event type' };
    if (!SOURCES.has(source.source)) return { error: 'unknown source' };
    const event = { v: 1, id: randomUUID(), at: now().toISOString(), type: source.type, source: source.source };
    if (source.source === 'chrome') {
        const site = normalizeSite(source.site);
        if (site) event.site = site;
    }
    let truncated = false;
    for (const field of fields) {
        const value = source[field];
        if (value === undefined || value === null) continue;
        const text = String(value);
        if (text.length > MAX_FIELD_CHARS) truncated = true;
        event[field] = text.slice(0, MAX_FIELD_CHARS);
    }
    for (const field of REQUIRED_FIELDS[source.type] ?? []) {
        if (event[field] === undefined) return { error: `missing ${field}` };
    }
    if (source.type === 'final_text' && !FINAL_ACTIONS.has(event.action)) return { error: 'unknown action' };
    if (truncated) event.truncated = true;
    return { event };
}

function countNewlines(fsModule, file) {
    return new Promise((resolve, reject) => {
        let count = 0;
        fsModule.createReadStream(file)
            .on('data', (chunk) => {
                for (let index = chunk.indexOf(10); index !== -1; index = chunk.indexOf(10, index + 1)) count += 1;
            })
            .on('end', () => resolve(count))
            .on('error', reject);
    });
}

function createDataset({ directory, getSettings, fsModule = fs, now, randomUUID, onRecorded = () => {} }) {
    const fsp = fsModule.promises;
    let tail = Promise.resolve();
    let cache = null;
    const isEnabled = () => getSettings().dataset.enabled === true;

    const enqueue = (task) => {
        const run = tail.then(task);
        tail = run.catch(() => {});
        return run;
    };

    async function monthlyFiles() {
        let names = [];
        try {
            names = await fsp.readdir(directory);
        } catch (error) {
            if (error.code === 'ENOENT') return [];
            throw error;
        }
        return names.filter((name) => FILE_PATTERN.test(name)).sort().map((name) => path.join(directory, name));
    }

    async function scan() {
        const files = await monthlyFiles();
        let events = 0;
        let bytes = 0;
        for (const file of files) {
            bytes += (await fsp.stat(file)).size;
            events += await countNewlines(fsModule, file);
        }
        return { events, bytes, files: files.length, directory };
    }

    async function append(event) {
        if (!isEnabled()) return { recorded: false };
        const line = `${JSON.stringify(event)}\n`;
        const file = path.join(directory, `events-${event.at.slice(0, 7)}.jsonl`);
        await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
        let created = false;
        try {
            await fsp.access(file);
        } catch {
            created = true;
        }
        await fsp.appendFile(file, line, { mode: 0o600 });
        if (cache) cache = { ...cache, events: cache.events + 1, bytes: cache.bytes + Buffer.byteLength(line), files: cache.files + (created ? 1 : 0) };
        onRecorded();
        return { recorded: true, id: event.id };
    }

    return {
        directory,
        record(input, source, site = null) {
            if (!isEnabled()) return Promise.resolve({ recorded: false });
            const host = source === 'chrome' ? normalizeSite(site) : '';
            if (source === 'chrome' && (!host || !isOriginAllowed(getSettings(), `https://${host}`))) return Promise.resolve({ recorded: false, error: 'blocked site' });
            const fields = input && typeof input === 'object' ? input : {};
            const { event, error } = buildEvent({ ...fields, source, site: host }, { now, randomUUID });
            if (error) return Promise.resolve({ recorded: false, error });
            return enqueue(() => append(event));
        },
        stats() {
            return enqueue(async () => {
                if (!cache) cache = await scan();
                return { ...cache };
            });
        },
        peek: () => (cache ? { ...cache } : null),
        deleteAll() {
            return enqueue(async () => {
                for (const file of await monthlyFiles()) await fsp.unlink(file);
                cache = { events: 0, bytes: 0, files: 0, directory };
                return { ...cache };
            });
        },
        exportTo(filePath) {
            return enqueue(async () => {
                const target = path.resolve(String(filePath ?? ''));
                const files = await monthlyFiles();
                await fsp.writeFile(target, '', { mode: 0o600 });
                for (const file of files) await pipeline(fsModule.createReadStream(file), fsModule.createWriteStream(target, { flags: 'a', mode: 0o600 }));
                return { path: target, files: files.length, bytes: (await fsp.stat(target)).size };
            });
        },
        ensureDirectory: () => fsp.mkdir(directory, { recursive: true, mode: 0o700 }),
        flush: () => tail,
    };
}

module.exports = { EVENT_FIELDS, MAX_FIELD_CHARS, buildEvent, createDataset };
