const path = require('path');
const { nativeTheme } = require('electron');

const { execFile } = require('child_process');

const SETTLE_MS = 400;
const PASTE_DELAY_MS = 250;
const PASTE_TIMEOUT_MS = 100000;
const PASTE_HELPER = path.join(__dirname, 'paste-helper.py').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

function pasteIntoFocusedApp({ tokenFile, shift = false, execFileImpl = execFile }) {
    return new Promise((resolve) => {
        execFileImpl('python3', ['-I', PASTE_HELPER, tokenFile, ...(shift ? ['shift'] : [])], { timeout: PASTE_TIMEOUT_MS }, (error, stdout) => {
            const line = String(stdout ?? '').trim().split('\n').pop();
            try {
                const parsed = JSON.parse(line);
                if (parsed && typeof parsed.ok === 'boolean') return resolve({ ok: parsed.ok, error: parsed.ok ? null : String(parsed.error || 'Could not paste') });
            } catch (_) {}
            resolve({ ok: false, error: error?.code === 'ENOENT' ? 'python3 is not installed' : (error?.message || 'Could not paste') });
        });
    });
}
const BLUR_GRACE_MS = 200;

function readSelectedText(clipboard) {
    const selection = clipboard.readText('selection');
    if (selection && selection.trim()) return selection;
    return clipboard.readText() || '';
}

const REWRITES = [['fix', 'Fix Grammar and Spelling'], ['improve', 'Improve Wording'], ['shorten', 'Make It Shorter'], ['formal', 'Make It More Formal'], ['friendly', 'Make It Friendlier']];

function themeColor(value) {
    const color = String(value ?? '').trim();
    if (/^#[0-9a-f]{3,8}$/i.test(color)) return color;
    if (/^rgba?\(\s*[\d.\s,%/]+\)$/i.test(color)) return color;
    return null;
}

function popupContextMenuTemplate({ aiRewrites, editFlags = {} }, send) {
    return [
        { role: 'undo', enabled: editFlags.canUndo !== false },
        { role: 'redo', enabled: editFlags.canRedo !== false },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut !== false },
        { role: 'copy', enabled: editFlags.canCopy !== false },
        { role: 'paste', enabled: editFlags.canPaste !== false },
        { role: 'selectAll' },
        ...(aiRewrites ? [{ type: 'separator' }, { label: 'Rewrite', submenu: REWRITES.map(([id, label]) => ({ label, click: () => send(`rewrite:${id}`) })) }] : []),
        { type: 'separator' },
        { label: 'Undo Last Rewrite or Fix', click: () => send('undo-change') },
        { label: 'Show Original / Edited', click: () => send('toggle-original') },
        { label: 'Check Again', click: () => send('recheck') },
        { type: 'separator' },
        { label: 'Copy Text', click: () => send('copy') },
        { label: 'Replace in App', click: () => send('replace') },
    ];
}

function createSelectionPopup({ BrowserWindow, Menu, ipcMain, clipboard, electronDir, service, log = () => {}, openSettings = () => {}, themeAccent = async () => null, pasteTokenFile = null, paste = pasteIntoFocusedApp }) {
    let popup = null;
    let replacing = false;
    let payload = { text: '', matches: [], aiRewrites: false, error: null, notice: null, appearance: null, accent: null };

    const fromPopup = (event) => Boolean(popup && !popup.isDestroyed() && event.sender === popup.webContents);
    const guarded = (handler) => (event, ...args) => (fromPopup(event) ? handler(...args) : null);

    ipcMain.handle('wa-popup-init', guarded(() => payload));
    ipcMain.handle('wa-popup-check', guarded((text) => service.check(String(text ?? ''), null)));
    ipcMain.handle('wa-popup-rewrite', guarded((text, instruction) => service.rewrite(String(text ?? ''), String(instruction ?? 'improve'), 'popup')));
    ipcMain.handle('wa-popup-record', guarded((event) => service.record(event, 'popup')));
    ipcMain.handle('wa-popup-dictionary', guarded((word) => service.addToDictionary(String(word ?? ''))));
    ipcMain.handle('wa-popup-copy', guarded((text) => {
        const value = String(text ?? '');
        clipboard.writeText(value);
        clipboard.writeText(value, 'selection');
        return true;
    }));
    ipcMain.handle('wa-popup-replace', guarded(async (text, closeAfter) => {
        const value = String(text ?? '');
        const window = popup;
        if (!window || !pasteTokenFile) return { ok: false, error: 'Replacing is not available' };
        clipboard.writeText(value);
        clipboard.writeText(value, 'selection');
        replacing = true;
        try {
            window.hide();
            await new Promise((resolve) => setTimeout(resolve, PASTE_DELAY_MS));
            const result = await paste({ tokenFile: pasteTokenFile });
            log(result.ok ? 'info' : 'warn', 'writing-assistant: replace in other app', { ok: result.ok, error: result.error, chars: value.length });
            if (window.isDestroyed()) return result;
            if (result.ok && closeAfter) {
                window.close();
            } else {
                window.show();
                window.focus();
            }
            return result;
        } finally {
            replacing = false;
        }
    }));
    ipcMain.handle('wa-popup-close', guarded(() => {
        popup?.close();
        return true;
    }));
    ipcMain.handle('wa-popup-open-settings', guarded(() => {
        openSettings();
        popup?.close();
        return true;
    }));

    function createWindow() {
        const dark = nativeTheme ? nativeTheme.shouldUseDarkColors : true;
        const window = new BrowserWindow({
            width: 560,
            height: 460,
            minWidth: 420,
            minHeight: 320,
            show: false,
            frame: false,
            transparent: false,
            backgroundColor: dark ? '#161616' : '#f7f7f8',
            resizable: true,
            maximizable: true,
            fullscreenable: false,
            alwaysOnTop: true,
            skipTaskbar: true,
            title: 'Check Selected Text',
            webPreferences: {
                preload: path.join(electronDir, 'writing-assistant', 'selection-preload.cjs'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });
        window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        window.webContents.on('context-menu', (_event, params) => {
            if (!Menu || window.isDestroyed()) return;
            const send = (command) => {
                if (!window.isDestroyed()) window.webContents.send('wa-popup-command', command);
            };
            menuOpen = true;
            Menu.buildFromTemplate(popupContextMenuTemplate({ aiRewrites: payload.aiRewrites, editFlags: params?.editFlags }, send)).popup({
                window,
                callback: () => {
                    menuOpen = false;
                    settle();
                },
            });
        });
        window.webContents.on('will-navigate', (event) => event.preventDefault());
        let settleUntil = 0;
        let menuOpen = false;
        const settle = () => { settleUntil = Date.now() + SETTLE_MS; };
        for (const name of ['resize', 'move', 'maximize', 'unmaximize']) window.on(name, settle);
        window.on('blur', () => {
            setTimeout(() => {
                if (window.isDestroyed() || window.isFocused() || window.webContents.isDevToolsOpened()) return;
                if (replacing || menuOpen || Date.now() < settleUntil) return;
                window.close();
            }, BLUR_GRACE_MS);
        });
        window.on('closed', () => {
            if (popup === window) popup = null;
        });
        return window;
    }

    async function open() {
        const text = readSelectedText(clipboard).slice(0, 20000);
        const appearance = typeof service.appearance === 'function' ? service.appearance() : null;
        const accent = themeColor(await Promise.resolve().then(themeAccent).catch(() => null));
        payload = { text, matches: [], aiRewrites: service.aiRewrites(), error: null, notice: null, appearance: appearance ?? null, accent };
        if (text.trim()) {
            const result = await service.check(text, null).catch((error) => ({ matches: [], error: error.message }));
            payload.matches = result.matches ?? [];
            payload.error = result.error ?? null;
            payload.notice = result.notice ?? (result.paused ? 'Writing Assistant is paused' : null);
        }
        if (popup && !popup.isDestroyed()) {
            popup.webContents.reload();
        } else {
            popup = createWindow();
            await popup.loadFile(path.join(electronDir, '..', 'browser-extension', 'panel', 'selection.html'));
        }
        popup.show();
        popup.focus();
        log('info', 'writing-assistant: opened selection check', { chars: text.length, issues: payload.matches.length });
        return true;
    }

    return { open, close: () => popup?.close() };
}

module.exports = { createSelectionPopup, pasteIntoFocusedApp, popupContextMenuTemplate, readSelectedText, themeColor };
