const fs = require('fs');
const path = require('path');

const CHROME_ONLY_SCRIPTS = new Set(['content.js']);

function overlayScriptFiles(electronDir, fsModule = fs) {
    const extensionDir = path.join(electronDir, '..', 'browser-extension');
    const manifest = JSON.parse(fsModule.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
    const scripts = manifest?.content_scripts?.[0]?.js ?? [];
    return scripts.filter((file) => !CHROME_ONLY_SCRIPTS.has(path.basename(file))).map((file) => path.join(extensionDir, file));
}

function scriptJson(value) {
    return JSON.stringify(value ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function inZoraiAttachScript(appearance) {
    return `(() => {
    const bridge = window.zorai;
    if (window.__zoraiWritingAssistant || window.__zoraiWritingAssistantWait || !bridge?.writingAssistantCheck || !globalThis.ZoraiWritingCore) return;
    if (document.getElementById('zorai-boot')) {
        const wait = new MutationObserver(() => {
            if (document.getElementById('zorai-boot')) return;
            wait.disconnect();
            window.__zoraiWritingAssistantWait = null;
            attach();
        });
        wait.observe(document.documentElement, { childList: true, subtree: true });
        window.__zoraiWritingAssistantWait = wait;
        return;
    }
    attach();
    function attach() {
    if (window.__zoraiWritingAssistant) return;
    window.__zoraiWritingAssistant = globalThis.ZoraiWritingCore.attach({
        check: (text) => bridge.writingAssistantCheck(text),
        rewrite: (text, instruction) => bridge.writingAssistantRewrite(text, instruction),
        addToDictionary: (word) => bridge.writingAssistantAddWord(word),
        record: (event) => bridge.writingAssistantRecord?.(event),
        isActive: () => true,
        shouldSkip: (element) => Boolean(element.closest('.monaco-editor, .xterm, [data-writing-assistant="off"]')),
        appearance: ${scriptJson(appearance)},
        turnOff: () => bridge.writingAssistantUpdate({ enabled: false }),
        openSettings: () => window.dispatchEvent(new CustomEvent('zorai-navigate', { detail: { view: 'settings', settingsTab: 'writing' } })),
    });
    }
})();`;
}

function inZoraiDetachScript() {
    return `(() => {
    window.__zoraiWritingAssistantWait?.disconnect?.();
    window.__zoraiWritingAssistantWait = null;
    window.__zoraiWritingAssistant?.detach?.();
    window.__zoraiWritingAssistant = null;
})();`;
}

function inZoraiAppearanceScript(appearance) {
    return `window.__zoraiWritingAssistant?.setAppearance?.(${scriptJson(appearance)});`;
}

module.exports = { inZoraiAppearanceScript, inZoraiAttachScript, inZoraiDetachScript, overlayScriptFiles, scriptJson };
