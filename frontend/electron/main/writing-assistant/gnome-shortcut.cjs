const { execFile } = require('child_process');

const SCHEMA = 'org.gnome.settings-daemon.plugins.media-keys';
const BINDING_PATH = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/zorai-writing-assistant/';

const MODIFIERS = { commandorcontrol: '<Control>', cmdorctrl: '<Control>', control: '<Control>', ctrl: '<Control>', alt: '<Alt>', option: '<Alt>', shift: '<Shift>', super: '<Super>', meta: '<Super>' };
const NAMED_KEYS = {
    space: 'space', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', insert: 'Insert', return: 'Return', enter: 'Return', escape: 'Escape', esc: 'Escape',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down', printscreen: 'Print',
    plus: 'plus', ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon', "'": 'apostrophe', '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '-': 'minus', '=': 'equal', '`': 'grave',
};

function parseAccelerator(accelerator) {
    const text = String(accelerator ?? '').trim();
    if (!text) return { error: 'No shortcut is set' };
    const parts = text.split('+').map((part) => part.trim());
    if (parts.some((part) => !part)) return { error: `"${text}" has an empty part; write Plus for the + key` };
    const key = parts.pop();
    const unknown = parts.find((part) => !MODIFIERS[part.toLowerCase()]);
    if (unknown) return { error: `"${unknown}" is not a modifier; use Ctrl, Alt, Shift or Super` };
    const modifiers = [...new Set(parts.map((part) => MODIFIERS[part.toLowerCase()]))];
    if (!modifiers.some((modifier) => modifier !== '<Shift>')) return { error: 'Add Ctrl, Alt or Super, otherwise the shortcut would fire while you type' };
    let gnomeKey = null;
    if (/^[a-z0-9]$/i.test(key)) gnomeKey = key.toLowerCase();
    else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(key)) gnomeKey = key.toUpperCase();
    else gnomeKey = NAMED_KEYS[key.toLowerCase()] ?? null;
    if (!gnomeKey) return { error: `"${key}" is not a key Zorai can bind; use a letter, digit, F1–F24 or a key like Space` };
    return { error: null, gnome: `${modifiers.join('')}${gnomeKey}` };
}

function acceleratorProblem(accelerator) {
    return parseAccelerator(accelerator).error;
}

function acceleratorToGnome(accelerator) {
    return parseAccelerator(accelerator).gnome ?? null;
}

function parseGVariantPaths(raw) {
    return [...String(raw ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

function formatGVariantPaths(paths) {
    return `[${paths.map((entry) => `'${entry}'`).join(', ')}]`;
}

function gsettings(args, execFileImpl = execFile) {
    return new Promise((resolve, reject) => {
        execFileImpl('gsettings', args, { timeout: 5000 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout ?? '').trim())));
    });
}

async function installGnomeShortcut({ accelerator, scriptPath, execFileImpl = execFile }) {
    const { error, gnome: binding } = parseAccelerator(accelerator);
    if (error) throw new Error(error);
    const current = parseGVariantPaths(await gsettings(['get', SCHEMA, 'custom-keybindings'], execFileImpl));
    if (!current.includes(BINDING_PATH)) {
        await gsettings(['set', SCHEMA, 'custom-keybindings', formatGVariantPaths([...current, BINDING_PATH])], execFileImpl);
    }
    const target = `${SCHEMA}.custom-keybinding:${BINDING_PATH}`;
    await gsettings(['set', target, 'name', 'Zorai: Check Selected Text'], execFileImpl);
    await gsettings(['set', target, 'command', scriptPath], execFileImpl);
    await gsettings(['set', target, 'binding', binding], execFileImpl);
    return binding;
}

async function removeGnomeShortcut({ execFileImpl = execFile } = {}) {
    const current = parseGVariantPaths(await gsettings(['get', SCHEMA, 'custom-keybindings'], execFileImpl));
    if (!current.includes(BINDING_PATH)) return false;
    await gsettings(['set', SCHEMA, 'custom-keybindings', formatGVariantPaths(current.filter((entry) => entry !== BINDING_PATH))], execFileImpl);
    await gsettings(['reset-recursively', `${SCHEMA}.custom-keybinding:${BINDING_PATH}`], execFileImpl);
    return true;
}

function isGnomeDesktop({ platform = process.platform, env = process.env } = {}) {
    if (platform !== 'linux') return false;
    const desktops = [env.ORIGINAL_XDG_CURRENT_DESKTOP, env.XDG_CURRENT_DESKTOP].flatMap((value) => String(value ?? '').split(':'));
    return desktops.some((part) => part.trim().toLowerCase() === 'gnome');
}

function createShortcutManager({ globalShortcut, onTrigger, scriptPath, gnome = isGnomeDesktop(), execFileImpl = execFile, log = () => {} }) {
    let gnomeAvailable = gnome;
    let electronShortcut = '';
    let state = { mode: 'none', binding: '', error: null };
    let queue = Promise.resolve();

    function unregisterElectron() {
        if (electronShortcut) globalShortcut.unregister(electronShortcut);
        electronShortcut = '';
    }

    function noGsettings(error) {
        if (error?.code !== 'ENOENT') return false;
        gnomeAvailable = false;
        log('info', 'writing-assistant: gsettings not found, using the in-app shortcut');
        return true;
    }

    async function removeOurs() {
        try {
            if (await removeGnomeShortcut({ execFileImpl })) log('info', 'writing-assistant: removed GNOME shortcut');
        } catch (error) {
            if (!noGsettings(error)) log('warn', 'writing-assistant: GNOME shortcut not removed', { error: error.message });
        }
    }

    function registerElectron(shortcut, gnomeError) {
        try {
            if (globalShortcut.register(shortcut, onTrigger)) {
                electronShortcut = shortcut;
                log('info', 'writing-assistant: using the in-app shortcut', { shortcut });
                return { mode: 'electron', binding: shortcut, error: gnomeError };
            }
        } catch (error) {
            log('warn', 'writing-assistant: shortcut not registered', { shortcut, error: error.message });
            return { mode: 'none', binding: '', error: gnomeError ?? `${shortcut} could not be registered: ${error.message}` };
        }
        log('warn', 'writing-assistant: shortcut already in use', { shortcut });
        return { mode: 'none', binding: '', error: gnomeError ?? `${shortcut} is already used by another app` };
    }

    async function run(settings, wasEnabled) {
        unregisterElectron();
        if (!settings.enabled) {
            if (gnomeAvailable && wasEnabled) await removeOurs();
            return { mode: 'none', binding: '', error: null };
        }
        const problem = acceleratorProblem(settings.shortcut);
        if (problem) {
            if (gnomeAvailable) await removeOurs();
            return { mode: 'none', binding: '', error: settings.shortcut ? problem : null };
        }
        let gnomeError = null;
        if (gnomeAvailable) {
            try {
                const binding = await installGnomeShortcut({ accelerator: settings.shortcut, scriptPath, execFileImpl });
                log('info', 'writing-assistant: GNOME shortcut set', { binding });
                return { mode: 'gnome', binding, error: null };
            } catch (error) {
                if (!noGsettings(error)) {
                    log('warn', 'writing-assistant: GNOME shortcut not added', { error: error.message });
                    gnomeError = `GNOME shortcut not added (${error.message}); the shortcut only works while Zorai is focused`;
                }
            }
        }
        return registerElectron(settings.shortcut, gnomeError);
    }

    function sync(settings, { wasEnabled = false } = {}) {
        queue = queue.then(() => run(settings, wasEnabled)).then((next) => { state = next; }, (error) => {
            log('warn', 'writing-assistant: shortcut sync failed', { error: error?.message });
            state = { mode: 'none', binding: '', error: error?.message || String(error) };
        });
        return queue.then(() => state);
    }

    return { sync, state: () => state, stop: unregisterElectron };
}

function checkSelectionScript({ port, tokenFile }) {
    return [
        '#!/bin/sh',
        `token="$(cat '${tokenFile.replace(/'/g, `'\\''`)}' 2>/dev/null)" || exit 1`,
        `exec curl -fsS -m 30 -X POST -H "Authorization: Bearer $token" http://127.0.0.1:${port}/v1/check-selection >/dev/null`,
        '',
    ].join('\n');
}

module.exports = { BINDING_PATH, acceleratorProblem, acceleratorToGnome, checkSelectionScript, createShortcutManager, formatGVariantPaths, installGnomeShortcut, isGnomeDesktop, parseGVariantPaths, removeGnomeShortcut };
