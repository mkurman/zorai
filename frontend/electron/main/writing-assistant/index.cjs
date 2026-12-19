const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { checkTextResult, createManagedLanguageTool, isLanguageToolReachable } = require('./languagetool.cjs');
const { createDataset } = require('./dataset.cjs');
const { createLanguageToolInstaller } = require('./languagetool-install.cjs');
const { checkSelectionScript, createShortcutManager } = require('./gnome-shortcut.cjs');
const { createSelectionPopup } = require('./selection.cjs');
const { createWritingAssistantServer } = require('./server.cjs');
const { createWritingAssistantStore, deferredTurnOff, isOriginAllowed } = require('./settings.cjs');
const { createWritingAssistantTray, normalizeTrayMenu } = require('./tray.cjs');
const { inZoraiAppearanceScript, inZoraiAttachScript, inZoraiDetachScript, overlayScriptFiles, selectionPanelHtml } = require('./overlay-injection.cjs');

const REACHABILITY_INTERVAL_MS = 30000;
const DATASET_BROADCAST_MS = 2000;

function rewriteQuery({ requestId, text, instruction, rewrite = {} }) {
    const query = { type: 'rewrite-text', request_id: requestId, text, instruction };
    if (rewrite.provider) query.provider = rewrite.provider;
    if (rewrite.provider && rewrite.model) query.model = rewrite.model;
    if (rewrite.effort) query.reasoning_effort = rewrite.effort;
    return query;
}

function hostOf(origin) {
    try {
        return new URL(origin).hostname;
    } catch {
        return '';
    }
}

function createWritingAssistant(options) {
    const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, clipboard, globalShortcut, shell, dialog, electronDir, dataDir, sendAgentQuery, getMainWindow, showMainWindow, sendAppCommand, log = () => {} } = options;
    const store = createWritingAssistantStore(path.join(dataDir, 'writing-assistant'));
    const scriptPath = path.join(store.directory, 'check-selection.sh');
    const languageTool = createManagedLanguageTool({ log });
    let languageToolReachable = false;
    let reachabilityTimer = null;
    let serverError = null;
    let datasetBroadcastTimer = null;
    const dataset = createDataset({
        directory: path.join(store.directory, 'dataset'),
        getSettings: () => store.get(),
        onRecorded: () => {
            if (datasetBroadcastTimer) return;
            datasetBroadcastTimer = setTimeout(() => {
                datasetBroadcastTimer = null;
                broadcast();
            }, DATASET_BROADCAST_MS);
        },
    });
    const attachedWindows = new WeakSet();
    const installer = createLanguageToolInstaller({
        rootDir: path.join(store.directory, 'languagetool'),
        store,
        log,
        isReachable: (url) => isLanguageToolReachable(url),
        beforeActivate: () => languageTool.stop(),
        onState: (state) => {
            if (state.phase === 'done' && store.get().enabled) void probeLanguageTool();
            broadcast();
        },
    });
    installer.adoptExisting();

    const service = {
        aiRewrites: () => store.get().aiRewrites,
        appearance: () => store.get().appearance,
        async check(text, origin) {
            const settings = store.get();
            if (!settings.enabled || settings.paused) return { paused: settings.paused, allowed: settings.enabled, matches: [] };
            if (origin && !isOriginAllowed(settings, origin)) return { paused: false, allowed: false, matches: [] };
            const { reachable, ...result } = await checkTextResult({ url: settings.languageToolUrl, text, dictionary: settings.dictionary });
            if (reachable !== null) setReachable(reachable);
            return { paused: false, allowed: true, ...result };
        },
        async rewrite(text, instruction, source = 'zorai', site = null) {
            const settings = store.get();
            if (!settings.enabled || settings.paused) return { text: '', error: 'Writing Assistant is paused' };
            if (!settings.aiRewrites) return { text: '', error: 'AI rewrites are turned off in Writing Assistant settings' };
            const requestId = crypto.randomUUID();
            let result;
            try {
                const data = await sendAgentQuery(
                    rewriteQuery({ requestId, text, instruction, rewrite: settings.rewrite }),
                    'text-rewritten',
                    90000,
                    { concurrencyKey: `rewrite-text/${requestId}`, matchEvent: (event) => event?.data?.request_id === requestId },
                );
                result = { text: String(data?.text ?? ''), error: data?.error ?? null, rewrite_id: requestId };
            } catch (error) {
                result = { text: '', error: error?.message || String(error), rewrite_id: requestId };
            }
            void service.record({
                type: 'rewrite',
                rewrite_id: requestId,
                instruction,
                before: text,
                after: result.text,
                provider: settings.rewrite.provider || 'default',
                model: settings.rewrite.model || 'default',
                effort: settings.rewrite.effort || 'default',
                error: result.error,
            }, source, site);
            return result;
        },
        record(event, source, site = null) {
            return dataset.record(event, source, site).catch((error) => {
                log('warn', 'writing-assistant: dataset write failed', { error: error?.message });
                return { recorded: false, error: 'write failed' };
            });
        },
        addToDictionary(word) {
            const trimmed = String(word ?? '').trim();
            if (trimmed) store.update({ dictionary: [...store.get().dictionary, trimmed] });
            return { ok: true };
        },
    };

    const openSettings = () => {
        showMainWindow();
        sendAppCommand('writing-assistant-settings');
    };

    const themeAccent = async () => {
        const webContents = getMainWindow()?.webContents;
        if (!webContents || webContents.isDestroyed()) return null;
        return webContents.executeJavaScript("getComputedStyle(document.documentElement).getPropertyValue('--zorai-accent')", true);
    };
    const selectionPopup = createSelectionPopup({ BrowserWindow, Menu, ipcMain, clipboard, electronDir, service, log, openSettings, themeAccent, pasteTokenFile: path.join(store.directory, 'remote-desktop-token') });
    const shortcuts = createShortcutManager({ globalShortcut, onTrigger: () => void selectionPopup.open(), scriptPath, log });

    const server = createWritingAssistantServer({
        getToken: () => store.token(),
        log,
        routes: {
            'GET /v1/status': () => status(),
            'POST /v1/check': (body) => service.check(String(body?.text ?? ''), typeof body?.origin === 'string' ? body.origin : null),
            'POST /v1/rewrite': (body) => {
                const settings = store.get();
                if (typeof body?.origin === 'string' && !isOriginAllowed(settings, body.origin)) return { text: '', error: 'Writing Assistant is off for this site' };
                return service.rewrite(String(body?.text ?? ''), String(body?.instruction ?? 'improve'), 'chrome', hostOf(body?.origin));
            },
            'POST /v1/dataset': (body) => {
                const origin = typeof body?.origin === 'string' ? body.origin : null;
                if (origin && !isOriginAllowed(store.get(), origin)) return { recorded: false, error: 'Writing Assistant is off for this site' };
                return service.record(body?.event, 'chrome', typeof body?.site === 'string' ? body.site : hostOf(origin));
            },
            'POST /v1/dictionary': (body) => service.addToDictionary(body?.word),
            'POST /v1/check-selection': () => selectionPopup.open(),
            'POST /v1/turn-off': () => deferredTurnOff(store),
            'POST /v1/open-settings': () => {
                openSettings();
                return { ok: true };
            },
        },
    });

    function status() {
        const settings = store.get();
        return {
            version: 1,
            enabled: settings.enabled,
            paused: settings.paused,
            languageTool: { url: settings.languageToolUrl, reachable: languageToolReachable },
            ai: settings.aiRewrites,
            appearance: settings.appearance,
        };
    }

    function setReachable(next) {
        if (languageToolReachable === next) return;
        languageToolReachable = next;
        refreshTray();
        broadcast();
    }

    async function probeLanguageTool() {
        setReachable(await isLanguageToolReachable(store.get().languageToolUrl));
    }

    const tray = createWritingAssistantTray({
        Tray,
        Menu,
        nativeImage,
        iconPath: path.join(electronDir, '..', 'assets', 'icon.png'),
        actions: {
            togglePause: () => store.update({ paused: !store.get().paused }),
            checkSelection: () => void selectionPopup.open(),
            openSettings,
            showZorai: () => showMainWindow(),
            newThread: (agentId) => {
                showMainWindow();
                sendAppCommand(agentId ? `new-thread:${agentId}` : 'new-surface');
            },
            openView: (view) => {
                showMainWindow();
                sendAppCommand(`open-view:${view}`);
            },
            turnOff: () => store.update({ enabled: false }),
            quit: () => app.quit(),
        },
    });

    let trayMenu = normalizeTrayMenu(null);

    function refreshTray() {
        const settings = store.get();
        tray.refresh({ enabled: settings.enabled, paused: settings.paused, languageToolReachable, shortcut: settings.shortcut, menu: trayMenu });
    }

    ipcMain.on('tray-menu', (event, menu) => {
        if (event.sender !== getMainWindow()?.webContents) return;
        trayMenu = normalizeTrayMenu(menu);
        refreshTray();
    });

    async function syncShortcut(settings, wasEnabled) {
        await shortcuts.sync(settings, { wasEnabled });
        broadcast();
    }

    function writeSelectionScript(settings) {
        fs.mkdirSync(store.directory, { recursive: true, mode: 0o700 });
        fs.writeFileSync(scriptPath, checkSelectionScript({ port: settings.port, tokenFile: store.tokenFile }), { mode: 0o700 });
    }

    function syncZoraiWindow(webContents = getMainWindow()?.webContents) {
        if (!webContents || webContents.isDestroyed()) return;
        const settings = store.get();
        const script = settings.enabled && settings.inZorai
            ? `${overlayScriptFiles(electronDir).map((file) => fs.readFileSync(file, 'utf8')).join('\n;\n')}\n;\n${inZoraiAttachScript(settings.appearance, selectionPanelHtml(electronDir))}`
            : inZoraiDetachScript();
        webContents.executeJavaScript(script, true).catch((error) => log('warn', 'writing-assistant: in-app overlay failed', { error: error.message }));
    }

    function pushZoraiAppearance(appearance) {
        const webContents = getMainWindow()?.webContents;
        if (!webContents || webContents.isDestroyed()) return;
        webContents.executeJavaScript(inZoraiAppearanceScript(appearance), true).catch((error) => log('warn', 'writing-assistant: in-app appearance update failed', { error: error.message }));
    }

    function broadcast() {
        const webContents = getMainWindow()?.webContents;
        if (webContents && !webContents.isDestroyed()) webContents.send('writing-assistant-changed', snapshot());
    }

    function snapshot() {
        return { settings: store.get(), token: store.token(), scriptPath, status: { ...status(), serverPort: server.port(), serverError, shortcut: shortcuts.state(), languageToolInstall: installer.state(), dataset: dataset.peek() } };
    }

    async function apply(settings, previous) {
        if (settings.enabled) {
            store.token();
            writeSelectionScript(settings);
            languageTool.ensure(settings);
            try {
                await server.start(settings.port);
                serverError = null;
            } catch (error) {
                serverError = error.message;
            }
            if (!reachabilityTimer) reachabilityTimer = setInterval(() => void probeLanguageTool(), REACHABILITY_INTERVAL_MS);
            void probeLanguageTool();
        } else {
            server.stop();
            languageTool.stop();
            if (reachabilityTimer) clearInterval(reachabilityTimer);
            reachabilityTimer = null;
            serverError = null;
        }
        if (!previous || previous.enabled !== settings.enabled || previous.shortcut !== settings.shortcut) void syncShortcut(settings, Boolean(previous?.enabled));
        if (!previous || previous.enabled !== settings.enabled || previous.inZorai !== settings.inZorai) syncZoraiWindow();
        else if (settings.enabled && settings.inZorai && JSON.stringify(previous.appearance) !== JSON.stringify(settings.appearance)) pushZoraiAppearance(settings.appearance);
        refreshTray();
        broadcast();
    }

    store.onChange((settings, previous) => void apply(settings, previous));

    ipcMain.handle('writing-assistant-get', () => snapshot());
    ipcMain.handle('writing-assistant-update', (_event, patch) => {
        store.update(patch);
        return snapshot();
    });
    ipcMain.handle('writing-assistant-regenerate-token', () => {
        store.regenerateToken();
        return snapshot();
    });
    ipcMain.handle('writing-assistant-check', (_event, text) => service.check(String(text ?? ''), null));
    ipcMain.handle('writing-assistant-rewrite', (_event, text, instruction) => service.rewrite(String(text ?? ''), String(instruction ?? 'improve')));
    ipcMain.handle('writing-assistant-record', (_event, event) => service.record(event, 'zorai'));
    ipcMain.handle('writing-assistant-dataset-stats', () => dataset.stats());
    ipcMain.handle('writing-assistant-dataset-open', async () => {
        await dataset.ensureDirectory();
        const error = await shell.openPath(dataset.directory);
        return { ok: !error, error: error || null };
    });
    ipcMain.handle('writing-assistant-dataset-export', async (event) => {
        const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
            defaultPath: path.join(app.getPath('downloads'), `writing-assistant-dataset-${new Date().toISOString().slice(0, 10)}.jsonl`),
            filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
        });
        if (canceled || !filePath) return null;
        return dataset.exportTo(filePath);
    });
    ipcMain.handle('writing-assistant-dataset-delete', async () => {
        const stats = await dataset.deleteAll();
        broadcast();
        return stats;
    });
    ipcMain.handle('writing-assistant-add-word', (_event, word) => service.addToDictionary(word));
    ipcMain.handle('writing-assistant-check-selection', () => selectionPopup.open());
    ipcMain.handle('writing-assistant-install-languagetool', () => {
        installer.install();
        return snapshot();
    });
    ipcMain.handle('writing-assistant-cancel-languagetool-install', () => {
        installer.cancel();
        return snapshot();
    });
    ipcMain.handle('writing-assistant-install-gnome-shortcut', async () => {
        const settings = store.get();
        if (!settings.enabled) return { binding: null, error: 'Turn the Writing Assistant on first' };
        writeSelectionScript(settings);
        const result = await shortcuts.sync(settings, { wasEnabled: true });
        broadcast();
        return { binding: result.binding || null, error: result.error };
    });

    return {
        start: () => {
            void dataset.stats().then(broadcast, () => {});
            return apply(store.get(), null);
        },
        attachWindow(window) {
            if (attachedWindows.has(window)) return;
            attachedWindows.add(window);
            window.webContents.on('did-finish-load', () => syncZoraiWindow(window.webContents));
        },
        keepsAppAlive: () => store.get().enabled,
        stop() {
            installer.cancel();
            server.stop();
            languageTool.stop();
            tray.destroy();
            if (reachabilityTimer) clearInterval(reachabilityTimer);
            if (datasetBroadcastTimer) clearTimeout(datasetBroadcastTimer);
            shortcuts.stop();
        },
    };
}

module.exports = { createWritingAssistant, rewriteQuery };
