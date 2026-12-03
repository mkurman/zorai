const { execFile } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { pipeline } = require('stream');
const { localPort } = require('./languagetool.cjs');

const DOWNLOAD_URL = 'https://languagetool.org/download/LanguageTool-stable.zip';
const ALLOWED_HOSTS = Object.freeze(['languagetool.org']);
const MAX_REDIRECTS = 5;
const MAX_DOWNLOAD_BYTES = 1.5 * 1024 * 1024 * 1024;
const STALL_TIMEOUT_MS = 60000;
const START_TIMEOUT_MS = 60000;
const EXTRACT_TIMEOUT_MS = 10 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 250;
const MIN_JAVA_MAJOR = 17;
const LOCAL_LANGUAGETOOL_URL = 'http://127.0.0.1:8081';
const SERVER_JAR = 'languagetool-server.jar';
const JAVA_HELP = 'LanguageTool needs Java 17 or newer. On Ubuntu or Debian run: sudo apt install openjdk-21-jre-headless — then click Install LanguageTool again.';
const PYTHON_LIST_ZIP = 'import sys, zipfile\nprint("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))';

function isAllowedDownloadUrl(url) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function parseJavaMajor(output) {
    const match = /version "(\d+)(?:\.(\d+))?/.exec(String(output ?? ''));
    if (!match) return null;
    const major = Number(match[1]);
    return major === 1 ? Number(match[2] ?? 0) : major;
}

function unsafeZipEntry(entries) {
    return entries.find((entry) => entry.startsWith('/') || entry.startsWith('\\') || /^[a-z]:/i.test(entry) || entry.split(/[\\/]/).includes('..')) ?? null;
}

function abortError() {
    const error = new Error('Cancelled');
    error.name = 'AbortError';
    return error;
}

function runFile(execFileImpl, command, args, { signal, timeout = 30000 } = {}) {
    return new Promise((resolve, reject) => {
        execFileImpl(command, args, { signal, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
            if (error) {
                error.stderr = String(stderr ?? '');
                reject(error);
            } else {
                resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
            }
        });
    });
}

function requestOnce(httpsGet, url, signal) {
    return new Promise((resolve, reject) => {
        const request = httpsGet(url, { signal, headers: { 'user-agent': 'Zorai', accept: 'application/zip' } }, resolve);
        request.on('error', reject);
    });
}

async function openDownload(url, { httpsGet, signal }) {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (!isAllowedDownloadUrl(current)) throw new Error(`Refusing to download LanguageTool from ${current}`);
        const response = await requestOnce(httpsGet, current, signal);
        const status = response.statusCode;
        if ([301, 302, 303, 307, 308].includes(status)) {
            response.resume();
            if (!response.headers.location) throw new Error(`languagetool.org answered ${status} without a location`);
            current = new URL(response.headers.location, current).toString();
            continue;
        }
        if (status !== 200) {
            response.resume();
            throw new Error(`languagetool.org answered ${status}`);
        }
        return response;
    }
    throw new Error('Too many redirects while downloading LanguageTool');
}

function saveResponse(response, file, { fsModule, signal, maxBytes, stallMs, onProgress }) {
    const total = Number(response.headers['content-length']) || 0;
    if (total > maxBytes) {
        response.destroy();
        return Promise.reject(new Error('The LanguageTool download is unexpectedly large'));
    }
    return new Promise((resolve, reject) => {
        const out = fsModule.createWriteStream(file, { mode: 0o600 });
        let received = 0;
        let settled = false;
        let timer = null;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            if (error) {
                response.destroy();
                out.destroy();
                reject(error);
            } else if (total && received !== total) {
                reject(new Error('The LanguageTool download was incomplete'));
            } else {
                resolve({ received, total });
            }
        };
        const onAbort = () => finish(abortError());
        const arm = () => {
            clearTimeout(timer);
            timer = setTimeout(() => finish(new Error('The LanguageTool download stalled')), stallMs);
        };
        if (signal.aborted) return finish(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        arm();
        response.on('data', (chunk) => {
            received += chunk.length;
            if (received > maxBytes) return finish(new Error('The LanguageTool download is unexpectedly large'));
            arm();
            onProgress(received, total);
        });
        pipeline(response, out, (error) => finish(error || null));
    });
}

function createLanguageToolInstaller(options) {
    const {
        rootDir,
        store,
        log = () => {},
        onState = () => {},
        beforeActivate = () => {},
        isReachable,
        httpsGet = https.get,
        execFileImpl = execFile,
        fsModule = fs,
        stallMs = STALL_TIMEOUT_MS,
        startTimeoutMs = START_TIMEOUT_MS,
        pollMs = 1000,
    } = options;
    const installDir = rootDir;
    const currentDir = path.join(installDir, 'current');
    const partFile = path.join(installDir, 'download.zip.part');
    const zipFile = path.join(installDir, 'download.zip');
    let state = { phase: 'idle', received: 0, total: 0, message: '' };
    let controller = null;
    let lastProgressAt = 0;

    function set(next) {
        state = { received: 0, total: 0, message: '', ...next };
        onState(state);
        return state;
    }

    function progress(received, total) {
        state = { phase: 'downloading', received, total, message: '' };
        const now = Date.now();
        if (now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
        lastProgressAt = now;
        onState(state);
    }

    function remove(target) {
        try {
            fsModule.rmSync(target, { recursive: true, force: true });
        } catch (error) {
            log('warn', 'writing-assistant: could not remove LanguageTool install leftovers', { path: target, error: error.message });
        }
    }

    async function javaMajor(signal) {
        try {
            const { stdout, stderr } = await runFile(execFileImpl, 'java', ['-version'], { signal });
            return parseJavaMajor(`${stderr}\n${stdout}`);
        } catch (error) {
            if (signal.aborted) throw abortError();
            log('info', 'writing-assistant: java not usable', { error: error.message });
            return null;
        }
    }

    async function zipTool(signal) {
        try {
            const { stdout } = await runFile(execFileImpl, 'unzip', ['-Z1', zipFile], { signal, timeout: EXTRACT_TIMEOUT_MS });
            return { entries: stdout.split('\n').map((line) => line.replace(/\r$/, '')).filter(Boolean), extract: (dir) => runFile(execFileImpl, 'unzip', ['-q', '-o', zipFile, '-d', dir], { signal, timeout: EXTRACT_TIMEOUT_MS }) };
        } catch (error) {
            if (error.code !== 'ENOENT') throw new Error(`Could not read the LanguageTool download: ${error.stderr || error.message}`);
        }
        const { stdout } = await runFile(execFileImpl, 'python3', ['-I', '-c', PYTHON_LIST_ZIP, zipFile], { signal, timeout: EXTRACT_TIMEOUT_MS });
        return { entries: stdout.split('\n').map((line) => line.replace(/\r$/, '')).filter(Boolean), extract: (dir) => runFile(execFileImpl, 'python3', ['-I', '-m', 'zipfile', '-e', zipFile, dir], { signal, timeout: EXTRACT_TIMEOUT_MS }) };
    }

    function findServerRoot(dir) {
        if (fsModule.existsSync(path.join(dir, SERVER_JAR))) return dir;
        for (const entry of fsModule.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory() && fsModule.existsSync(path.join(dir, entry.name, SERVER_JAR))) return path.join(dir, entry.name);
        }
        return null;
    }

    function activate(sourceDir) {
        const previous = path.join(installDir, `previous-${Date.now()}`);
        const hadCurrent = fsModule.existsSync(currentDir);
        if (hadCurrent) fsModule.renameSync(currentDir, previous);
        try {
            fsModule.renameSync(sourceDir, currentDir);
        } catch (error) {
            if (hadCurrent) fsModule.renameSync(previous, currentDir);
            throw error;
        }
        if (hadCurrent) remove(previous);
    }

    async function extract(signal) {
        const tool = await zipTool(signal);
        if (!tool.entries.length) throw new Error('The LanguageTool download is empty');
        const unsafe = unsafeZipEntry(tool.entries);
        if (unsafe) throw new Error(`The LanguageTool download contains an unsafe path: ${unsafe}`);
        const staging = fsModule.mkdtempSync(path.join(installDir, 'extract-'));
        try {
            await tool.extract(staging);
            const serverRoot = findServerRoot(staging);
            if (!serverRoot) throw new Error(`${SERVER_JAR} was not found in the LanguageTool download`);
            activate(serverRoot);
        } finally {
            remove(staging);
        }
        return path.join(currentDir, SERVER_JAR);
    }

    function wait(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(abortError());
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', onAbort);
                resolve();
            }, ms);
            const onAbort = () => {
                clearTimeout(timer);
                reject(abortError());
            };
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }

    async function waitUntilReachable(url, signal) {
        const deadline = Date.now() + startTimeoutMs;
        while (Date.now() < deadline) {
            if (await isReachable(url)) return true;
            await wait(pollMs, signal);
        }
        return false;
    }

    async function run(signal) {
        try {
            set({ phase: 'checking-java' });
            const major = await javaMajor(signal);
            if (!major || major < MIN_JAVA_MAJOR) {
                log('info', 'writing-assistant: LanguageTool install needs Java', { major });
                return set({ phase: 'needs-java', message: major ? `Found Java ${major}. ${JAVA_HELP}` : JAVA_HELP });
            }
            fsModule.mkdirSync(installDir, { recursive: true, mode: 0o700 });
            set({ phase: 'downloading' });
            log('info', 'writing-assistant: downloading LanguageTool', { url: DOWNLOAD_URL });
            const response = await openDownload(DOWNLOAD_URL, { httpsGet, signal });
            const { received, total } = await saveResponse(response, partFile, { fsModule, signal, maxBytes: MAX_DOWNLOAD_BYTES, stallMs, onProgress: progress });
            fsModule.renameSync(partFile, zipFile);
            set({ phase: 'extracting', received, total });
            const serverJar = await extract(signal);
            remove(zipFile);
            if (signal.aborted) throw abortError();
            set({ phase: 'starting' });
            const settings = store.get();
            const patch = localPort(settings.languageToolUrl) ? { serverJar } : { serverJar, languageToolUrl: LOCAL_LANGUAGETOOL_URL };
            beforeActivate();
            const next = store.update(patch);
            log('info', 'writing-assistant: LanguageTool installed', { serverJar });
            if (!next.enabled) return set({ phase: 'done', message: 'LanguageTool is installed. It starts when you turn the Writing Assistant on.' });
            if (await waitUntilReachable(next.languageToolUrl, signal)) return set({ phase: 'done', message: 'LanguageTool is installed and running.' });
            return set({ phase: 'error', message: `LanguageTool is installed but did not answer at ${next.languageToolUrl} within ${Math.round(startTimeoutMs / 1000)} seconds. Try Start LanguageTool, or check that port ${localPort(next.languageToolUrl)} is free.` });
        } catch (error) {
            remove(partFile);
            remove(zipFile);
            if (signal.aborted || error?.name === 'AbortError') {
                log('info', 'writing-assistant: LanguageTool install cancelled');
                return set({ phase: 'cancelled', message: 'Install cancelled.' });
            }
            log('warn', 'writing-assistant: LanguageTool install failed', { error: error.message });
            return set({ phase: 'error', message: error.message });
        }
    }

    function install() {
        if (controller) return { started: false, state };
        controller = new AbortController();
        lastProgressAt = 0;
        const current = controller;
        void run(current.signal).finally(() => {
            if (controller === current) controller = null;
        });
        return { started: true, state };
    }

    function cancel() {
        if (!controller) return { cancelled: false, state };
        controller.abort();
        return { cancelled: true, state };
    }

    function adoptExisting() {
        if (store.get().serverJar) return false;
        const jar = path.join(currentDir, SERVER_JAR);
        if (!fsModule.existsSync(jar)) return false;
        store.update({ serverJar: jar });
        log('info', 'writing-assistant: using installed LanguageTool', { serverJar: jar });
        return true;
    }

    return { install, cancel, adoptExisting, state: () => state, isRunning: () => Boolean(controller) };
}

module.exports = { ALLOWED_HOSTS, DOWNLOAD_URL, LOCAL_LANGUAGETOOL_URL, createLanguageToolInstaller, isAllowedDownloadUrl, parseJavaMajor, unsafeZipEntry };
