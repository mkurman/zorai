const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createWritingAssistantStore, isOriginAllowed, normalizeSettings } = require("./main/writing-assistant/settings.cjs");
const { checkWithLanguageTool, localPort, normalizeMatches } = require("./main/writing-assistant/languagetool.cjs");
const { createRequestHandler } = require("./main/writing-assistant/server.cjs");

const TOKEN = "a".repeat(64);
const EXTENSION = `chrome-extension://${"b".repeat(32)}`;

function call(handler, { method = "GET", url = "/v1/status", headers = {}, body } = {}) {
    const request = new EventEmitter();
    request.method = method;
    request.url = url;
    request.headers = { host: "127.0.0.1:39217", authorization: `Bearer ${TOKEN}`, ...headers };
    request.destroy = () => {};
    return new Promise((resolve) => {
        const response = {
            writeHead(status, responseHeaders) { this.status = status; this.headers = responseHeaders; },
            end(payload) { resolve({ status: this.status, headers: this.headers, body: payload ? JSON.parse(payload) : null }); },
        };
        void handler(request, response);
        process.nextTick(() => {
            if (body !== undefined) request.emit("data", Buffer.from(JSON.stringify(body)));
            request.emit("end");
        });
    });
}

function handler(routes = {}) {
    return createRequestHandler({ port: 39217, getToken: () => TOKEN, routes: { "GET /v1/status": () => ({ ok: true }), ...routes } });
}

test("the local API refuses requests without the pairing token, so other local programs cannot read what you type", async () => {
    assert.equal((await call(handler(), { headers: { authorization: "" } })).status, 401);
    assert.equal((await call(handler(), { headers: { authorization: `Bearer ${"c".repeat(64)}` } })).status, 401);
    assert.equal((await call(handler())).status, 200);
});

test("web pages cannot reach the local API even with a guessed token: only extension origins and the loopback host pass", async () => {
    assert.equal((await call(handler(), { headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await call(handler(), { headers: { host: "attacker.example:39217" } })).status, 403);
    const fromExtension = await call(handler(), { headers: { origin: EXTENSION } });
    assert.equal(fromExtension.status, 200);
    assert.equal(fromExtension.headers["access-control-allow-origin"], EXTENSION);
});

test("POST routes receive the parsed JSON body and their result is returned", async () => {
    const result = await call(handler({ "POST /v1/check": (body) => ({ echoed: body.text }) }), { method: "POST", url: "/v1/check", body: { text: "helo" } });
    assert.deepEqual(result, { status: 200, headers: result.headers, body: { echoed: "helo" } });
});

test("settings survive bad input: unknown site modes fall back to blocklist and sites are reduced to host names", () => {
    const settings = normalizeSettings({ siteMode: "weird", sites: ["https://Mail.Google.com/u/0", "github.com", "", "github.com"], port: 80 });
    assert.equal(settings.siteMode, "blocklist");
    assert.deepEqual(settings.sites, ["mail.google.com", "github.com"]);
    assert.equal(settings.port, 39217);
});

test("a blocked site also blocks its subdomains, and an allowlist only lets listed sites through", () => {
    const blocklist = normalizeSettings({ sites: ["bank.example"] });
    assert.equal(isOriginAllowed(blocklist, "https://login.bank.example"), false);
    assert.equal(isOriginAllowed(blocklist, "https://github.com"), true);
    const allowlist = normalizeSettings({ siteMode: "allowlist", sites: ["github.com"] });
    assert.equal(isOriginAllowed(allowlist, "https://github.com"), true);
    assert.equal(isOriginAllowed(allowlist, "https://news.example"), false);
});

test("the pairing token is created once, kept private on disk, and reused", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zorai-wa-"));
    const store = createWritingAssistantStore(directory);
    const token = store.token();
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal(store.token(), token);
    assert.equal(fs.statSync(store.tokenFile).mode & 0o077, 0);
    assert.notEqual(store.regenerateToken(), token);
    fs.rmSync(directory, { recursive: true, force: true });
});

test("settings changes are saved and announced so the tray and settings page stay in sync", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zorai-wa-"));
    const store = createWritingAssistantStore(directory);
    const seen = [];
    store.onChange((next) => seen.push(next.paused));
    store.update({ paused: true });
    assert.deepEqual(seen, [true]);
    assert.equal(createWritingAssistantStore(directory).get().paused, true);
    fs.rmSync(directory, { recursive: true, force: true });
});

test("words in the personal dictionary are never flagged, whatever their case", () => {
    const text = "Zorai is grate";
    const raw = [
        { offset: 0, length: 5, message: "Possible typo", replacements: [{ value: "Zora" }], rule: { id: "MORFOLOGIK", category: { id: "TYPOS" }, issueType: "misspelling" } },
        { offset: 9, length: 5, message: "Did you mean great?", replacements: [{ value: "great" }], rule: { id: "CONFUSION", category: { id: "GRAMMAR" } } },
    ];
    const matches = normalizeMatches(text, raw, ["zorai"]);
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0], { offset: 9, length: 5, message: "Did you mean great?", shortMessage: "", replacements: ["great"], ruleId: "CONFUSION", category: "GRAMMAR", issueType: "" });
});

test("matches pointing outside the checked text are dropped instead of corrupting the field when applied", () => {
    assert.deepEqual(normalizeMatches("short", [{ offset: 3, length: 10, rule: {} }]), []);
});

test("LanguageTool is asked to auto-detect the language of the text", async () => {
    let sent = null;
    const fetchImpl = async (url, init) => {
        sent = { url, body: new URLSearchParams(init.body) };
        return { ok: true, json: async () => ({ matches: [] }) };
    };
    await checkWithLanguageTool({ url: "http://127.0.0.1:8081", text: "Cześć", fetchImpl });
    assert.equal(sent.url, "http://127.0.0.1:8081/v2/check");
    assert.equal(sent.body.get("language"), "auto");
    assert.equal(sent.body.get("text"), "Cześć");
});

test("Zorai only starts its own LanguageTool server for a local address, never for a remote one", () => {
    assert.equal(localPort("http://127.0.0.1:8081"), 8081);
    assert.equal(localPort("http://localhost:9000"), 9000);
    assert.equal(localPort("https://api.languagetool.org"), null);
});

require("node:vm").runInThisContext(fs.readFileSync(path.join(__dirname, "..", "browser-extension", "panel", "selection-model.js"), "utf8"));
const { applyReplacement, checkBanner, matchAt, normalizeAppearance, pushHistory, segments, shiftMatches } = globalThis.ZoraiSelectionModel;

test("fixing one issue in the selection popup keeps the later issues pointing at the right words", () => {
    const text = "I has a speling eror";
    const matches = [
        { offset: 2, length: 3, replacements: ["have"] },
        { offset: 8, length: 7, replacements: ["spelling"] },
        { offset: 16, length: 4, replacements: ["error"] },
    ];
    const first = applyReplacement(text, matches, 0, "have");
    assert.equal(first.text, "I have a speling eror");
    assert.deepEqual(first.matches.map((match) => first.text.slice(match.offset, match.offset + match.length)), ["speling", "eror"]);
    const second = applyReplacement(first.text, first.matches, 0, "spelling");
    assert.equal(second.text, "I have a spelling eror");
    assert.equal(second.text.slice(second.matches[0].offset, second.matches[0].offset + second.matches[0].length), "eror");
});

test("issues overlapping a fixed range are dropped rather than applied to the wrong text", () => {
    const result = applyReplacement("abcdef", [{ offset: 1, length: 3 }, { offset: 2, length: 3 }], 0, "X");
    assert.deepEqual(result, { text: "aXef", matches: [] });
});

test("the popup renders every character exactly once, even when issues overlap", () => {
    const parts = segments("hello world", [{ offset: 6, length: 5 }, { offset: 0, length: 5 }, { offset: 3, length: 4 }]);
    assert.equal(parts.map((part) => part.text).join(""), "hello world");
    assert.deepEqual(parts.map((part) => part.index), [1, -1, 0]);
});

test("typing in the popup keeps untouched issues underlined on the right words and drops the one being edited", () => {
    const before = "I has a speling eror";
    const matches = [{ offset: 2, length: 3 }, { offset: 8, length: 7 }, { offset: 16, length: 4 }];
    const after = "Hello, I has a spelling eror";
    const prefixed = shiftMatches(before, "Hello, " + before, matches);
    assert.deepEqual(prefixed.map((match) => ("Hello, " + before).slice(match.offset, match.offset + match.length)), ["has", "speling", "eror"]);
    const edited = shiftMatches("Hello, " + before, after, prefixed);
    assert.deepEqual(edited.map((match) => after.slice(match.offset, match.offset + match.length)), ["has", "eror"]);
});

test("placing the caret inside or at the edge of an underlined word opens that issue, elsewhere nothing", () => {
    const matches = [{ offset: 2, length: 3 }, { offset: 8, length: 7 }];
    assert.equal(matchAt(matches, 3), 0);
    assert.equal(matchAt(matches, 15), 1);
    assert.equal(matchAt(matches, 6), -1);
});

test("an unavailable spelling engine is a neutral notice, never an error, so rewrites still look usable", () => {
    assert.deepEqual(checkBanner({ paused: false, allowed: true, matches: [], notice: "LanguageTool is not running" }), { kind: "notice", message: "LanguageTool is not running" });
    assert.equal(checkBanner({ matches: [], notice: "x" }).kind, "notice");
    assert.equal(checkBanner({ paused: true, allowed: true, matches: [] }).kind, "notice");
    assert.equal(checkBanner({ paused: false, allowed: true, matches: [] }), null);
    assert.equal(checkBanner({ matches: [], error: "Request failed" }).kind, "error");
});

test("underline appearance only accepts hex colours and known styles, so settings cannot inject CSS into the popup", () => {
    assert.deepEqual(normalizeAppearance({ spellingColor: "#0f0", grammarColor: "#AABBCC", underline: "dotted", thickness: 3 }), { spellingColor: "#0f0", grammarColor: "#AABBCC", underline: "dotted", thickness: 3 });
    assert.deepEqual(normalizeAppearance({ spellingColor: "red; background: url(x)", grammarColor: "#12345", underline: "double", thickness: 9 }), { spellingColor: "#e5484d", grammarColor: "#f5a524", underline: "wavy", thickness: 2 });
    assert.deepEqual(normalizeAppearance(undefined), { spellingColor: "#e5484d", grammarColor: "#f5a524", underline: "wavy", thickness: 2 });
});

const { createSelectionPopup } = require("./main/writing-assistant/selection.cjs");

function fakePopupEnvironment(service) {
    const handlers = {};
    const windows = [];
    class FakeWindow extends EventEmitter {
        constructor(options) {
            super();
            this.options = options;
            this.destroyed = false;
            this.focused = false;
            this.webContents = { setWindowOpenHandler() {}, on() {}, reload() {}, isDevToolsOpened: () => false };
            windows.push(this);
        }
        isDestroyed() { return this.destroyed; }
        isFocused() { return this.focused; }
        async loadFile() {}
        show() {}
        focus() { this.focused = true; }
        close() { this.destroyed = true; this.emit("closed"); }
    }
    const clipboard = { readText: () => "I has a speling eror", writeText() {} };
    let settingsOpened = 0;
    const popup = createSelectionPopup({
        BrowserWindow: FakeWindow,
        ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } },
        clipboard,
        electronDir: "/app/electron",
        service: { aiRewrites: () => true, rewrite: async () => ({}), addToDictionary: () => ({}), ...service },
        openSettings: () => { settingsOpened += 1; },
    });
    return { popup, handlers, windows, opened: () => settingsOpened };
}

test("when LanguageTool is unreachable the popup payload carries a notice and no error", async () => {
    const env = fakePopupEnvironment({ check: async () => ({ paused: false, allowed: true, matches: [], notice: "LanguageTool is not reachable" }), appearance: () => ({ underline: "solid" }) });
    await env.popup.open();
    const sender = env.windows[0].webContents;
    const payload = await env.handlers["wa-popup-init"]({ sender });
    assert.equal(payload.error, null);
    assert.equal(payload.notice, "LanguageTool is not reachable");
    assert.equal(payload.aiRewrites, true);
    assert.deepEqual(payload.appearance, { underline: "solid" });
});

test("the popup paints an opaque background so maximizing never shows black unpainted areas", async () => {
    const env = fakePopupEnvironment({ check: async () => ({ matches: [] }) });
    await env.popup.open();
    const options = env.windows[0].options;
    assert.match(options.backgroundColor, /^#[0-9a-f]{6}$/i);
    assert.notEqual(options.transparent, true);
    assert.equal(options.webPreferences.sandbox, true);
    assert.equal(options.webPreferences.contextIsolation, true);
});

test("Open Settings only works from the popup itself and closes it", async () => {
    const env = fakePopupEnvironment({ check: async () => ({ matches: [] }) });
    await env.popup.open();
    const window = env.windows[0];
    assert.equal(await env.handlers["wa-popup-open-settings"]({ sender: {} }), null);
    assert.equal(env.opened(), 0);
    assert.equal(await env.handlers["wa-popup-open-settings"]({ sender: window.webContents }), true);
    assert.equal(env.opened(), 1);
    assert.equal(window.isDestroyed(), true);
});

test("the popup still closes when focus moves away, but not when the blur comes from resizing it", async () => {
    const env = fakePopupEnvironment({ check: async () => ({ matches: [] }) });
    await env.popup.open();
    const window = env.windows[0];
    window.emit("maximize");
    window.focused = false;
    window.emit("blur");
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(window.isDestroyed(), false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    window.emit("blur");
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(window.isDestroyed(), true);
});

const { acceleratorToGnome, checkSelectionScript, formatGVariantPaths, installGnomeShortcut, parseGVariantPaths, BINDING_PATH } = require("./main/writing-assistant/gnome-shortcut.cjs");
const { trayMenuTemplate } = require("./main/writing-assistant/tray.cjs");

test("the Electron shortcut is translated to GNOME's notation so both mean the same keys", () => {
    assert.equal(acceleratorToGnome("CommandOrControl+Alt+G"), "<Control><Alt>g");
    assert.equal(acceleratorToGnome("Super+Shift+F8"), "<Super><Shift>F8");
    assert.equal(acceleratorToGnome("G"), null);
    assert.equal(acceleratorToGnome("Hyper+G"), null);
});

test("adding the GNOME shortcut keeps the user's existing custom shortcuts", async () => {
    const calls = [];
    const execFileImpl = (_command, args, _options, callback) => {
        calls.push(args);
        callback(null, args[0] === "get" ? "['/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/']\n" : "");
    };
    const binding = await installGnomeShortcut({ accelerator: "CommandOrControl+Alt+G", scriptPath: "/home/u/.zorai/writing-assistant/check-selection.sh", execFileImpl });
    assert.equal(binding, "<Control><Alt>g");
    const listWrite = calls.find((args) => args[0] === "set" && args[2] === "custom-keybindings");
    assert.deepEqual(parseGVariantPaths(listWrite[3]), ["/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/", BINDING_PATH]);
    assert.ok(calls.some((args) => args[2] === "command" && args[3] === "/home/u/.zorai/writing-assistant/check-selection.sh"));
});

test("an empty GNOME shortcut list is read correctly", () => {
    assert.deepEqual(parseGVariantPaths("@as []"), []);
    assert.equal(formatGVariantPaths(["/a/", "/b/"]), "['/a/', '/b/']");
});

test("the shortcut script reads the token from its private file instead of embedding it", () => {
    const script = checkSelectionScript({ port: 39217, tokenFile: "/home/u/.zorai/writing-assistant/token" });
    assert.match(script, /cat '\/home\/u\/\.zorai\/writing-assistant\/token'/);
    assert.match(script, /http:\/\/127\.0\.0\.1:39217\/v1\/check-selection/);
    assert.doesNotMatch(script, /[0-9a-f]{64}/);
});

test("the tray offers Resume while paused and Pause while checking", () => {
    const actions = {};
    const labels = (state) => trayMenuTemplate(state, actions).map((item) => item.label).filter(Boolean);
    assert.ok(labels({ enabled: true, paused: true, languageToolReachable: true }).includes("Resume Checking"));
    assert.ok(labels({ enabled: true, paused: false, languageToolReachable: true }).includes("Pause Checking"));
    assert.ok(labels({ enabled: true, paused: false, languageToolReachable: false }).includes("Writing Assistant: LanguageTool not reachable"));
});

const { createShortcutManager, acceleratorProblem, isGnomeDesktop, removeGnomeShortcut } = require("./main/writing-assistant/gnome-shortcut.cjs");
const { checkTextResult, LANGUAGETOOL_MISSING_NOTICE } = require("./main/writing-assistant/languagetool.cjs");
const { deferredTurnOff, normalizeAppearance: normalizeStoredAppearance, normalizeRewrite } = require("./main/writing-assistant/settings.cjs");
const { inZoraiAttachScript, inZoraiAppearanceScript } = require("./main/writing-assistant/overlay-injection.cjs");
const { rewriteQuery } = require("./main/writing-assistant/index.cjs");

const OTHER_BINDING = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/";

function fakeGsettings(initial) {
    let list = [...initial];
    const calls = [];
    const execFileImpl = (_command, args, _options, callback) => {
        calls.push(args);
        if (args[0] === "get") return callback(null, list.length ? `${formatGVariantPaths(list)}\n` : "@as []\n");
        if (args[0] === "set" && args[2] === "custom-keybindings") list = parseGVariantPaths(args[3]);
        callback(null, "");
    };
    return { calls, execFileImpl, list: () => list };
}

function fakeGlobalShortcut(accept = true) {
    const registered = new Set();
    return { registered, register: (accelerator) => (accept ? (registered.add(accelerator), true) : false), unregister: (accelerator) => registered.delete(accelerator) };
}

test("turning the assistant on adds our GNOME shortcut, changing it rebinds, turning off removes only ours", async () => {
    const gsettingsFake = fakeGsettings([OTHER_BINDING]);
    const manager = createShortcutManager({ globalShortcut: fakeGlobalShortcut(), onTrigger() {}, scriptPath: "/s.sh", gnome: true, execFileImpl: gsettingsFake.execFileImpl });
    const on = await manager.sync({ enabled: true, shortcut: "CommandOrControl+Alt+G" });
    assert.deepEqual(on, { mode: "gnome", binding: "<Control><Alt>g", error: null });
    assert.deepEqual(gsettingsFake.list(), [OTHER_BINDING, BINDING_PATH]);
    const changed = await manager.sync({ enabled: true, shortcut: "Super+Shift+K" }, { wasEnabled: true });
    assert.equal(changed.binding, "<Super><Shift>k");
    assert.deepEqual(gsettingsFake.list(), [OTHER_BINDING, BINDING_PATH]);
    assert.ok(gsettingsFake.calls.some((args) => args[2] === "binding" && args[3] === "<Super><Shift>k"));
    const off = await manager.sync({ enabled: false, shortcut: "Super+Shift+K" }, { wasEnabled: true });
    assert.equal(off.mode, "none");
    assert.deepEqual(gsettingsFake.list(), [OTHER_BINDING]);
    assert.ok(gsettingsFake.calls.some((args) => args[0] === "reset-recursively" && args[1].endsWith(BINDING_PATH)));
});

test("removing our GNOME shortcut leaves the list untouched when ours is not there", async () => {
    const gsettingsFake = fakeGsettings([OTHER_BINDING]);
    assert.equal(await removeGnomeShortcut({ execFileImpl: gsettingsFake.execFileImpl }), false);
    assert.equal(gsettingsFake.calls.filter((args) => args[0] !== "get").length, 0);
});

test("outside GNOME the system keyboard settings are never touched; the in-app shortcut is used", async () => {
    const gsettingsFake = fakeGsettings([]);
    const globalShortcut = fakeGlobalShortcut();
    const manager = createShortcutManager({ globalShortcut, onTrigger() {}, scriptPath: "/s.sh", gnome: false, execFileImpl: gsettingsFake.execFileImpl });
    assert.deepEqual(await manager.sync({ enabled: true, shortcut: "Ctrl+Alt+G" }), { mode: "electron", binding: "Ctrl+Alt+G", error: null });
    await manager.sync({ enabled: false, shortcut: "Ctrl+Alt+G" }, { wasEnabled: true });
    assert.equal(gsettingsFake.calls.length, 0);
    assert.equal(globalShortcut.registered.size, 0);
    assert.equal(isGnomeDesktop({ platform: "linux", env: { XDG_CURRENT_DESKTOP: "ubuntu:GNOME" } }), true);
    assert.equal(isGnomeDesktop({ platform: "linux", env: { XDG_CURRENT_DESKTOP: "KDE" } }), false);
    assert.equal(isGnomeDesktop({ platform: "darwin", env: { XDG_CURRENT_DESKTOP: "GNOME" } }), false);
});

test("when GNOME refuses the shortcut the user is told it only works while Zorai is focused", async () => {
    const execFileImpl = (_command, _args, _options, callback) => callback(Object.assign(new Error("denied"), { code: 1 }));
    const manager = createShortcutManager({ globalShortcut: fakeGlobalShortcut(), onTrigger() {}, scriptPath: "/s.sh", gnome: true, execFileImpl });
    const state = await manager.sync({ enabled: true, shortcut: "Ctrl+Alt+G" });
    assert.equal(state.mode, "electron");
    assert.match(state.error, /only works while Zorai is focused/);
});

test("unusable shortcuts are explained instead of silently not working", () => {
    assert.equal(acceleratorProblem("CommandOrControl+Alt+G"), null);
    assert.match(acceleratorProblem("Shift+A"), /Ctrl, Alt or Super/);
    assert.match(acceleratorProblem("Hyper+G"), /not a modifier/);
    assert.match(acceleratorProblem("Ctrl+Alt+Foo"), /not a key/);
    assert.equal(acceleratorToGnome("Ctrl+Alt+Space"), "<Control><Alt>space");
    assert.equal(acceleratorToGnome("Ctrl+PageUp"), "<Control>Page_Up");
});

test("an unusable shortcut removes our stale GNOME binding and reports why", async () => {
    const gsettingsFake = fakeGsettings([OTHER_BINDING, BINDING_PATH]);
    const manager = createShortcutManager({ globalShortcut: fakeGlobalShortcut(), onTrigger() {}, scriptPath: "/s.sh", gnome: true, execFileImpl: gsettingsFake.execFileImpl });
    const state = await manager.sync({ enabled: true, shortcut: "Shift+A" });
    assert.equal(state.mode, "none");
    assert.match(state.error, /Ctrl, Alt or Super/);
    assert.deepEqual(gsettingsFake.list(), [OTHER_BINDING]);
});

test("a LanguageTool that is not running gives a calm setup notice, not an error, so rewrites still look healthy", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const missing = await checkTextResult({ url: "http://127.0.0.1:8081", text: "hi", checkImpl: async () => { throw refused; } });
    assert.deepEqual(missing, { reachable: false, matches: [], notice: LANGUAGETOOL_MISSING_NOTICE });
    const timeout = await checkTextResult({ url: "u", text: "hi", checkImpl: async () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); } });
    assert.equal(timeout.notice, LANGUAGETOOL_MISSING_NOTICE);
    assert.equal(timeout.error, undefined);
    const broken = await checkTextResult({ url: "u", text: "hi", checkImpl: async () => { throw new Error("LanguageTool answered 500"); } });
    assert.equal(broken.error, "LanguageTool: LanguageTool answered 500");
    assert.equal(broken.notice, undefined);
});

test("rewrites use the chosen provider, model and effort only when set, otherwise the main Zorai model", () => {
    assert.deepEqual(rewriteQuery({ requestId: "r", text: "t", instruction: "improve", rewrite: normalizeRewrite({}) }), { type: "rewrite-text", request_id: "r", text: "t", instruction: "improve" });
    assert.deepEqual(
        rewriteQuery({ requestId: "r", text: "t", instruction: "improve", rewrite: normalizeRewrite({ provider: "openai", model: "gpt-x", effort: "low" }) }),
        { type: "rewrite-text", request_id: "r", text: "t", instruction: "improve", provider: "openai", model: "gpt-x", reasoning_effort: "low" },
    );
    assert.deepEqual(normalizeRewrite({ model: "orphan", effort: "turbo" }), { provider: "", model: "", effort: "" });
});

test("underline appearance only accepts plain hex colours, so settings cannot inject CSS into pages", () => {
    const appearance = normalizeStoredAppearance({ spellingColor: "red;background:url(x)", grammarColor: "#ABC", underline: "wavy;color:red", thickness: 9 });
    assert.deepEqual(appearance, { spellingColor: "#e5484d", grammarColor: "#abc", underline: "wavy", thickness: 2 });
    assert.deepEqual(normalizeStoredAppearance({ spellingColor: "#112233", underline: "dashed", thickness: "3" }), { spellingColor: "#112233", grammarColor: "#f5a524", underline: "dashed", thickness: 3 });
    assert.deepEqual(normalizeSettings({}).appearance, normalizeStoredAppearance({}));
});

test("appearance is embedded into in-app scripts as inert JSON", () => {
    const hostile = { spellingColor: "</script><script>alert(1)</script>\u2028" };
    for (const script of [inZoraiAttachScript(hostile), inZoraiAppearanceScript(hostile)]) {
        assert.doesNotMatch(script, /<\/script>/);
        assert.doesNotMatch(script, /\u2028/);
    }
    assert.match(inZoraiAttachScript(normalizeStoredAppearance({})), /appearance: \{"spellingColor":"#e5484d"/);
    assert.match(inZoraiAttachScript({}), /turnOff: \(\) => bridge\.writingAssistantUpdate\(\{ enabled: false \}\)/);
});

test("turning off from a browser answers before the local API shuts down, so the extension sees success", async () => {
    const order = [];
    const store = { update: (patch) => order.push(`update:${patch.enabled}`) };
    const result = await call(handler({ "POST /v1/turn-off": () => deferredTurnOff(store) }), { method: "POST", url: "/v1/turn-off" });
    order.push(`responded:${result.body.ok}`);
    assert.deepEqual(order, ["responded:true"]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ["responded:true", "update:false"]);
});

test("undo history keeps each pre-rewrite text once so Undo always steps back to a different version", () => {
    let history = pushHistory([], "orignal txt");
    history = pushHistory(history, "orignal txt");
    history = pushHistory(history, "Original text.");
    assert.deepEqual(history, ["orignal txt", "Original text."]);
    let long = [];
    for (let index = 0; index < 60; index += 1) long = pushHistory(long, `v${index}`, 50);
    assert.equal(long.length, 50);
    assert.equal(long[0], "v10");
    assert.equal(long[49], "v59");
});

test("the tray icon stays when the assistant is off but offers no writing assistant actions", () => {
    const { createWritingAssistantTray } = require("./main/writing-assistant/tray.cjs");
    let menu = null;
    let created = 0;
    let destroyed = 0;
    class Tray { constructor() { created += 1; } setToolTip() {} setContextMenu(value) { menu = value; } destroy() { destroyed += 1; } }
    const Menu = { buildFromTemplate: (template) => template };
    const nativeImage = { createFromPath: () => ({ isEmpty: () => true }) };
    const tray = createWritingAssistantTray({ Tray, Menu, nativeImage, iconPath: "/x.png", actions: {} });
    tray.refresh({ enabled: true, paused: false, languageToolReachable: true });
    tray.refresh({ enabled: false, paused: false, languageToolReachable: false });
    assert.equal(created, 1);
    assert.equal(destroyed, 0);
    assert.deepEqual(menu.map((item) => item.label).filter(Boolean), ["New Thread", "Show Zorai", "Quit Zorai"]);
});

test("the tray lets you start a thread with any agent and open views in your sidebar order", () => {
    const { normalizeTrayMenu } = require("./main/writing-assistant/tray.cjs");
    const started = [];
    const opened = [];
    const menu = normalizeTrayMenu({
        agents: [{ id: "swarog", name: "Svarog" }, { id: "bad id; rm", name: "x" }, { id: "mokosh", name: "  " }],
        views: [{ id: "threads", label: "Threads" }, { id: "code", label: "Code" }, { id: "activity", label: "Inbox" }],
    });
    assert.deepEqual(menu.agents, [{ id: "swarog", label: "Svarog" }]);
    const template = trayMenuTemplate({ enabled: false, menu }, { newThread: (id) => started.push(id), openView: (id) => opened.push(id) });
    const newThread = template.find((item) => item.label === "New Thread");
    newThread.submenu[0].click();
    newThread.submenu.find((item) => item.label === "Svarog").click();
    const open = template.find((item) => item.label === "Open");
    assert.deepEqual(open.submenu.map((item) => item.label), ["Threads", "Code", "Inbox"]);
    open.submenu[2].click();
    assert.deepEqual(started, [null, "swarog"]);
    assert.deepEqual(opened, ["activity"]);
});

const { PassThrough } = require("node:stream");
const { createLanguageToolInstaller, isAllowedDownloadUrl, parseJavaMajor, unsafeZipEntry } = require("./main/writing-assistant/languagetool-install.cjs");
const { LANGUAGETOOL_MISSING_NOTICE: INSTALL_NOTICE } = require("./main/writing-assistant/languagetool.cjs");

const DOWNLOAD = "https://languagetool.org/download/LanguageTool-stable.zip";
const FINISHED = new Set(["idle", "needs-java", "done", "error", "cancelled"]);

function fakeHttps(routes) {
    const requested = [];
    const httpsGet = (url, _options, callback) => {
        requested.push(url);
        const request = new EventEmitter();
        const route = routes[url] ?? { status: 404 };
        process.nextTick(() => {
            const response = route.stream ?? new PassThrough();
            response.statusCode = route.status ?? 200;
            response.headers = route.headers ?? {};
            callback(response);
            if (!route.stream) response.end(route.body ?? Buffer.alloc(0));
        });
        return request;
    };
    return { httpsGet, requested };
}

function fakeExec({ java = 'openjdk version "25" 2025-09-16', entries = ["LanguageTool-6.6/", "LanguageTool-6.6/languagetool-server.jar"], unzipMissing = false } = {}) {
    const calls = [];
    const execFileImpl = (command, args, _options, callback) => {
        calls.push([command, ...args]);
        const missing = Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
        if (command === "java") return java === null ? callback(missing, "", "") : callback(null, "", java);
        if (command === "unzip" && unzipMissing) return callback(missing, "", "");
        const listing = args.includes("-Z1") || args.includes("-c");
        if (listing) return callback(null, `${entries.join("\n")}\n`, "");
        const target = args[args.length - 1];
        for (const entry of entries) {
            const file = path.join(target, entry);
            if (entry.endsWith("/")) fs.mkdirSync(file, { recursive: true });
            else {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, "jar");
            }
        }
        return callback(null, "", "");
    };
    return { execFileImpl, calls };
}

function installerFixture({ routes = { [DOWNLOAD]: { headers: { "content-length": "4" }, body: Buffer.from("zip!") } }, exec = {}, settings = {}, reachable = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zorai-lt-install-"));
    const store = createWritingAssistantStore(dir);
    store.update({ enabled: true, ...settings });
    const https = fakeHttps(routes);
    const execFake = fakeExec(exec);
    const states = [];
    let notify = () => {};
    const installer = createLanguageToolInstaller({
        rootDir: path.join(dir, "languagetool"),
        store,
        httpsGet: https.httpsGet,
        execFileImpl: execFake.execFileImpl,
        isReachable: async () => reachable,
        startTimeoutMs: 50,
        pollMs: 5,
        onState: (state) => {
            states.push(state);
            notify(state);
        },
    });
    const finished = () => new Promise((resolve) => {
        notify = (state) => { if (FINISHED.has(state.phase)) resolve(state); };
    });
    return { dir, store, installer, https, exec: execFake, states, finished, root: path.join(dir, "languagetool") };
}

test("the missing-LanguageTool notice points at the one-click install", () => {
    assert.match(INSTALL_NOTICE, /one click/);
});

test("Java older than 17 or missing stops the install before anything is downloaded, with apt instructions", async () => {
    for (const java of ['java version "1.8.0_292"', 'openjdk version "11.0.2"', null]) {
        const fixture = installerFixture({ exec: { java } });
        const done = fixture.finished();
        fixture.installer.install();
        const state = await done;
        assert.equal(state.phase, "needs-java");
        assert.match(state.message, /openjdk-21-jre-headless/);
        assert.equal(fixture.https.requested.length, 0);
    }
    assert.equal(parseJavaMajor('openjdk version "25" 2025-09-16'), 25);
    assert.equal(parseJavaMajor('java version "1.8.0_292"'), 8);
});

test("the download only follows https redirects within languagetool.org, so a hijacked redirect cannot deliver the jar", async () => {
    assert.equal(isAllowedDownloadUrl("https://languagetool.org/x.zip"), true);
    assert.equal(isAllowedDownloadUrl("https://internal1.languagetool.org/x.zip"), true);
    assert.equal(isAllowedDownloadUrl("http://languagetool.org/x.zip"), false);
    assert.equal(isAllowedDownloadUrl("https://languagetool.org.evil.example/x.zip"), false);
    assert.equal(isAllowedDownloadUrl("https://evillanguagetool.org/x.zip"), false);
    const fixture = installerFixture({ routes: { [DOWNLOAD]: { status: 302, headers: { location: "https://evil.example/LanguageTool.zip" } } } });
    const done = fixture.finished();
    fixture.installer.install();
    const state = await done;
    assert.equal(state.phase, "error");
    assert.match(state.message, /Refusing/);
    assert.deepEqual(fixture.https.requested, [DOWNLOAD]);
    assert.equal(fixture.store.get().serverJar, "");
});

test("zip entries with absolute paths or .. are refused before anything is extracted", async () => {
    assert.equal(unsafeZipEntry(["LanguageTool-6.6/", "LanguageTool-6.6/../../.bashrc"]), "LanguageTool-6.6/../../.bashrc");
    assert.equal(unsafeZipEntry(["/etc/passwd"]), "/etc/passwd");
    assert.equal(unsafeZipEntry(["LanguageTool-6.6/a..b.txt"]), null);
    const fixture = installerFixture({ exec: { entries: ["LanguageTool-6.6/languagetool-server.jar", "../outside.sh"] } });
    const done = fixture.finished();
    fixture.installer.install();
    const state = await done;
    assert.equal(state.phase, "error");
    assert.match(state.message, /unsafe path/);
    assert.ok(!fixture.exec.calls.some((call) => call[0] === "unzip" && call.includes("-d")));
    assert.equal(fs.existsSync(path.join(fixture.root, "download.zip")), false);
});

test("cancelling a download deletes the partial file and reports cancelled", async () => {
    const stream = new PassThrough();
    const fixture = installerFixture({ routes: { [DOWNLOAD]: { stream, headers: { "content-length": "1000" } } } });
    const done = fixture.finished();
    fixture.installer.install();
    await new Promise((resolve) => {
        const timer = setInterval(() => {
            if (fs.existsSync(path.join(fixture.root, "download.zip.part"))) {
                clearInterval(timer);
                resolve();
            }
        }, 2);
    });
    stream.write(Buffer.alloc(100));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fixture.installer.cancel().cancelled, true);
    const state = await done;
    assert.equal(state.phase, "cancelled");
    assert.equal(fs.existsSync(path.join(fixture.root, "download.zip.part")), false);
    assert.equal(fixture.store.get().serverJar, "");
});

test("a successful install points the managed server at the new jar and replaces a remote server URL with the local one", async () => {
    const fixture = installerFixture({ settings: { languageToolUrl: "https://api.languagetool.org" } });
    const done = fixture.finished();
    fixture.installer.install();
    const state = await done;
    assert.equal(state.phase, "done");
    const jar = path.join(fixture.root, "current", "languagetool-server.jar");
    assert.equal(fixture.store.get().serverJar, jar);
    assert.equal(fs.existsSync(jar), true);
    assert.equal(fixture.store.get().languageToolUrl, "http://127.0.0.1:8081");
    assert.equal(fs.existsSync(path.join(fixture.root, "download.zip")), false);
    assert.deepEqual(fs.readdirSync(fixture.root), ["current"]);
    assert.deepEqual(fixture.states.map((entry) => entry.phase).filter((phase, index, all) => phase !== all[index - 1]), ["checking-java", "downloading", "extracting", "starting", "done"]);
});

test("a custom local LanguageTool port is kept after installing", async () => {
    const fixture = installerFixture({ settings: { languageToolUrl: "http://127.0.0.1:9090" } });
    const done = fixture.finished();
    fixture.installer.install();
    await done;
    assert.equal(fixture.store.get().languageToolUrl, "http://127.0.0.1:9090");
});

test("without unzip the same validated archive is extracted with python3", async () => {
    const fixture = installerFixture({ exec: { unzipMissing: true } });
    const done = fixture.finished();
    fixture.installer.install();
    assert.equal((await done).phase, "done");
    assert.ok(fixture.exec.calls.some((call) => call[0] === "python3" && call.includes("zipfile") && call.includes("-e")));
});

test("an installed server that never answers is reported as an error rather than done", async () => {
    const fixture = installerFixture({ reachable: false });
    const done = fixture.finished();
    fixture.installer.install();
    const state = await done;
    assert.equal(state.phase, "error");
    assert.match(state.message, /did not answer/);
});

test("only one install runs at a time, so two clicks never download twice", async () => {
    const fixture = installerFixture();
    const done = fixture.finished();
    assert.equal(fixture.installer.install().started, true);
    assert.equal(fixture.installer.install().started, false);
    await done;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.https.requested.length, 1);
    assert.equal(fixture.installer.install().started, true);
});

test("an earlier install is picked up on startup when no jar is configured, but never overrides the user's own jar", () => {
    const fixture = installerFixture();
    const jar = path.join(fixture.root, "current", "languagetool-server.jar");
    fs.mkdirSync(path.dirname(jar), { recursive: true });
    fs.writeFileSync(jar, "jar");
    fixture.store.update({ serverJar: "/opt/lt/languagetool-server.jar" });
    assert.equal(fixture.installer.adoptExisting(), false);
    fixture.store.update({ serverJar: "" });
    assert.equal(fixture.installer.adoptExisting(), true);
    assert.equal(fixture.store.get().serverJar, jar);
});

test("the popup's right-click menu keeps normal editing and adds rewrites and popup actions", () => {
    const { popupContextMenuTemplate } = require("./main/writing-assistant/selection.cjs");
    const sent = [];
    const template = popupContextMenuTemplate({ aiRewrites: true, editFlags: { canCut: false, canPaste: true } }, (command) => sent.push(command));
    assert.deepEqual(template.filter((item) => item.role).map((item) => item.role), ["undo", "redo", "cut", "copy", "paste", "selectAll"]);
    assert.equal(template.find((item) => item.role === "cut").enabled, false);
    const rewrite = template.find((item) => item.label === "Rewrite");
    rewrite.submenu.find((item) => item.label === "Make It Shorter").click();
    template.find((item) => item.label === "Copy Text").click();
    template.find((item) => item.label === "Replace in App").click();
    assert.deepEqual(sent, ["rewrite:shorten", "copy", "replace"]);
    assert.equal(popupContextMenuTemplate({ aiRewrites: false }, () => {}).some((item) => item.label === "Rewrite"), false);
});

test("the popup takes the theme accent only when it is a plain colour, so page CSS cannot be injected", () => {
    const { themeColor } = require("./main/writing-assistant/selection.cjs");
    assert.equal(themeColor(" #e8b04b "), "#e8b04b");
    assert.equal(themeColor("rgb(232, 176, 75)"), "rgb(232, 176, 75)");
    assert.equal(themeColor("red; background: url(x)"), null);
    assert.equal(themeColor(""), null);
});

test("GNOME is still detected inside Electron, which rewrites XDG_CURRENT_DESKTOP to Unity for tray icons", () => {
    const { isGnomeDesktop } = require("./main/writing-assistant/gnome-shortcut.cjs");
    assert.equal(isGnomeDesktop({ platform: "linux", env: { XDG_CURRENT_DESKTOP: "Unity", ORIGINAL_XDG_CURRENT_DESKTOP: "ubuntu:GNOME" } }), true);
    assert.equal(isGnomeDesktop({ platform: "linux", env: { XDG_CURRENT_DESKTOP: "ubuntu:GNOME" } }), true);
    assert.equal(isGnomeDesktop({ platform: "linux", env: { XDG_CURRENT_DESKTOP: "Unity", ORIGINAL_XDG_CURRENT_DESKTOP: "KDE" } }), false);
    assert.equal(isGnomeDesktop({ platform: "darwin", env: { ORIGINAL_XDG_CURRENT_DESKTOP: "GNOME" } }), false);
});

test("replacing in another app reports why it failed instead of losing the text", async () => {
    const { pasteIntoFocusedApp } = require("./main/writing-assistant/selection.cjs");
    const ok = await pasteIntoFocusedApp({ tokenFile: "/t", execFileImpl: (_c, args, _o, cb) => cb(null, '{"ok": true}\n') });
    assert.deepEqual(ok, { ok: true, error: null });
    const denied = await pasteIntoFocusedApp({ tokenFile: "/t", execFileImpl: (_c, _a, _o, cb) => cb(Object.assign(new Error("exit 1"), { code: 1 }), '{"ok": false, "error": "Pasting into other apps was not allowed"}\n') });
    assert.deepEqual(denied, { ok: false, error: "Pasting into other apps was not allowed" });
    const missing = await pasteIntoFocusedApp({ tokenFile: "/t", execFileImpl: (_c, _a, _o, cb) => cb(Object.assign(new Error("spawn python3 ENOENT"), { code: "ENOENT" }), "") });
    assert.deepEqual(missing, { ok: false, error: "python3 is not installed" });
});

const { MAX_FIELD_CHARS, createDataset } = require("./main/writing-assistant/dataset.cjs");

function datasetFixture(settings = {}) {
    const directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wa-dataset-")), "dataset");
    let current = normalizeSettings({ dataset: { enabled: true }, ...settings });
    let clock = new Date("2026-11-15T10:00:00Z");
    const dataset = createDataset({ directory, getSettings: () => current, now: () => clock });
    const lines = () => (fs.existsSync(directory) ? fs.readdirSync(directory).sort() : []).flatMap((name) => fs.readFileSync(path.join(directory, name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    return { directory, dataset, lines, set: (next) => { current = normalizeSettings({ ...current, ...next }); }, setClock: (value) => { clock = new Date(value); } };
}

const accepted = { type: "suggestion_accepted", rule_id: "R", category: "TYPOS", issue_type: "misspelling", message: "Typo", original: "teh", replacement: "the", context_before: "", context_after: " cat" };

test("the dataset is opt-in: nothing touches the disk until the user turns it on", async () => {
    assert.equal(normalizeSettings({}).dataset.enabled, false);
    assert.equal(normalizeSettings({ dataset: { enabled: "yes" } }).dataset.enabled, false);
    const fx = datasetFixture({ dataset: { enabled: false } });
    assert.deepEqual(await fx.dataset.record(accepted, "zorai"), { recorded: false });
    await fx.dataset.flush();
    assert.equal(fs.existsSync(fx.directory), false);
});

test("turning the dataset off stops events already queued but keeps what was saved", async () => {
    const fx = datasetFixture();
    await fx.dataset.record(accepted, "zorai");
    const pending = fx.dataset.record(accepted, "zorai");
    fx.set({ dataset: { enabled: false } });
    assert.equal((await pending).recorded, false);
    assert.equal(fx.lines().length, 1);
});

test("concurrent records never interleave, so every line stays valid JSON for training", async () => {
    const fx = datasetFixture();
    const slowAppend = async (file, data, options) => {
        const half = Math.floor(data.length / 2);
        await fs.promises.appendFile(file, data.slice(0, half), options);
        await new Promise((resolve) => setImmediate(resolve));
        await fs.promises.appendFile(file, data.slice(half), options);
    };
    const chunked = { ...fs, promises: { ...fs.promises, appendFile: slowAppend } };
    const dataset = createDataset({ directory: fx.directory, getSettings: () => normalizeSettings({ dataset: { enabled: true } }), fsModule: chunked, now: () => new Date("2026-11-15T10:00:00Z") });
    const big = "x".repeat(15000);
    await Promise.all(Array.from({ length: 60 }, (_, index) => dataset.record({ ...accepted, message: `${index}${big}` }, "zorai")));
    const events = fx.lines();
    assert.equal(events.length, 60);
    assert.deepEqual(new Set(events.map((event) => event.message.slice(0, 2).replace("x", ""))).size, 60);
    assert.equal((await dataset.stats()).events, 60);
});

test("dataset files are private to the user", async () => {
    const fx = datasetFixture();
    await fx.dataset.record(accepted, "zorai");
    assert.equal(fs.statSync(fx.directory).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(fx.directory, "events-2026-11.jsonl")).mode & 0o777, 0o600);
});

test("every event carries the schema header and only the fields its type allows", async () => {
    const fx = datasetFixture();
    await fx.dataset.record({ ...accepted, password: "hunter2", v: 9 }, "popup", "evil.example");
    const [event] = fx.lines();
    assert.equal(event.v, 1);
    assert.match(event.id, /^[0-9a-f-]{36}$/);
    assert.equal(event.at, "2026-11-15T10:00:00.000Z");
    assert.equal(event.source, "popup");
    assert.equal(event.site, undefined);
    assert.equal(event.password, undefined);
    assert.equal(event.replacement, "the");
});

test("huge text is capped so one paste cannot bloat the dataset, and the cut is flagged", async () => {
    const fx = datasetFixture();
    await fx.dataset.record({ type: "final_text", original: "a".repeat(MAX_FIELD_CHARS + 50), final: "short", action: "copy" }, "popup");
    const [event] = fx.lines();
    assert.equal(event.original.length, MAX_FIELD_CHARS);
    assert.equal(event.final, "short");
    assert.equal(event.truncated, true);
});

test("unknown or malformed events are rejected instead of polluting the dataset", async () => {
    const fx = datasetFixture();
    assert.equal((await fx.dataset.record({ type: "keystrokes", text: "secret" }, "zorai")).recorded, false);
    assert.equal((await fx.dataset.record({ type: "constructor" }, "zorai")).recorded, false);
    assert.equal((await fx.dataset.record({ type: "final_text", final: "x", action: "print" }, "popup")).recorded, false);
    assert.equal((await fx.dataset.record({ type: "rewrite_applied" }, "zorai")).recorded, false);
    assert.equal((await fx.dataset.record(accepted, "somewhere")).recorded, false);
    assert.deepEqual(fx.lines(), []);
});

test("Chrome events keep only the site's host name, never the page path or query", async () => {
    const fx = datasetFixture();
    await fx.dataset.record(accepted, "chrome", "https://Mail.Example.com/u/0/inbox?token=secret#x");
    assert.equal(fx.lines()[0].site, "mail.example.com");
    assert.doesNotMatch(fs.readFileSync(path.join(fx.directory, "events-2026-11.jsonl"), "utf8"), /secret|inbox/);
});

test("sites the user blocked are never recorded, including their subdomains", async () => {
    const fx = datasetFixture({ sites: ["bank.example"] });
    assert.equal((await fx.dataset.record(accepted, "chrome", "login.bank.example")).recorded, false);
    assert.equal((await fx.dataset.record(accepted, "chrome", "")).recorded, false);
    const allowlist = datasetFixture({ siteMode: "allowlist", sites: ["github.com"] });
    assert.equal((await allowlist.dataset.record(accepted, "chrome", "news.example")).recorded, false);
    assert.equal((await allowlist.dataset.record(accepted, "chrome", "github.com")).recorded, true);
    assert.deepEqual(fx.lines(), []);
});

test("Delete All removes every saved event file and resets the counts", async () => {
    const fx = datasetFixture();
    await fx.dataset.record(accepted, "zorai");
    fx.setClock("2026-12-01T00:00:00Z");
    await fx.dataset.record(accepted, "zorai");
    assert.deepEqual(await fx.dataset.deleteAll(), { events: 0, bytes: 0, files: 0, directory: fx.directory });
    assert.deepEqual(fs.readdirSync(fx.directory), []);
});

test("export joins every monthly file oldest first into one JSONL file", async () => {
    const fx = datasetFixture();
    fx.setClock("2026-12-01T00:00:00Z");
    await fx.dataset.record({ ...accepted, message: "december" }, "zorai");
    fx.setClock("2026-11-01T00:00:00Z");
    await fx.dataset.record({ ...accepted, message: "november" }, "zorai");
    const target = path.join(path.dirname(fx.directory), "export.jsonl");
    const result = await fx.dataset.exportTo(target);
    assert.equal(result.files, 2);
    const exported = fs.readFileSync(target, "utf8").trim().split("\n").map((line) => JSON.parse(line).message);
    assert.deepEqual(exported, ["november", "december"]);
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
});

test("dataset stats are counted from disk once and then kept current by each record", async () => {
    const fx = datasetFixture();
    await fx.dataset.record(accepted, "zorai");
    const fresh = createDataset({ directory: fx.directory, getSettings: () => normalizeSettings({ dataset: { enabled: true } }) });
    assert.equal(fresh.peek(), null);
    const first = await fresh.stats();
    assert.equal(first.events, 1);
    await fresh.record(accepted, "zorai");
    const next = fresh.peek();
    assert.equal(next.events, 2);
    assert.equal(next.bytes, fs.readdirSync(fx.directory).reduce((sum, name) => sum + fs.statSync(path.join(fx.directory, name)).size, 0));
    assert.equal(next.files, fs.readdirSync(fx.directory).length);
});

test("the popup describes a suggestion with the flagged span and up to 200 characters around it", () => {
    const { suggestionEvent } = globalThis.ZoraiSelectionModel;
    const text = `${"a".repeat(300)}teh${"b".repeat(300)}`;
    const event = suggestionEvent("suggestion_accepted", text, { offset: 300, length: 3, ruleId: "R", category: "TYPOS", issueType: "misspelling", message: "Typo" }, "the");
    assert.equal(event.original, "teh");
    assert.equal(event.context_before, "a".repeat(200));
    assert.equal(event.context_after, "b".repeat(200));
    assert.equal(event.replacement, "the");
    assert.equal("replacement" in suggestionEvent("suggestion_ignored", text, { offset: 300, length: 3 }), false);
});

test("only the popup itself can add to the dataset, and its events are tagged as popup", async () => {
    const calls = [];
    const env = fakePopupEnvironment({ check: async () => ({ matches: [] }), record: async (event, source) => { calls.push({ event, source }); return { recorded: true }; } });
    await env.popup.open();
    assert.equal(await env.handlers["wa-popup-record"]({ sender: {} }, accepted), null);
    await env.handlers["wa-popup-record"]({ sender: env.windows[0].webContents }, accepted);
    assert.deepEqual(calls, [{ event: accepted, source: "popup" }]);
});

test("Zorai's own writing assistant waits for the boot splash to go so its button never floats over the loading screen", () => {
    const vm = require("node:vm");
    const { inZoraiDetachScript } = require("./main/writing-assistant/overlay-injection.cjs");
    let splash = true;
    const observers = [];
    let attached = 0;
    const window = {
        zorai: { writingAssistantCheck() {} },
        ZoraiWritingCore: { attach: () => { attached += 1; return { detach() {} }; } },
        CustomEvent: class {},
    };
    window.globalThis = window;
    window.window = window;
    window.document = { documentElement: {}, getElementById: (id) => (id === "zorai-boot" && splash ? {} : null) };
    window.MutationObserver = class {
        constructor(fn) { this.fn = fn; this.live = false; observers.push(this); }
        observe() { this.live = true; }
        disconnect() { this.live = false; }
    };
    const mutate = () => observers.filter((o) => o.live).forEach((o) => o.fn());
    const context = vm.createContext(window);

    vm.runInContext(inZoraiAttachScript({}), context);
    vm.runInContext(inZoraiAttachScript({}), context);
    mutate();
    assert.equal(attached, 0);
    splash = false;
    mutate();
    assert.equal(attached, 1);

    splash = true;
    window.__zoraiWritingAssistant = null;
    vm.runInContext(inZoraiAttachScript({}), context);
    vm.runInContext(inZoraiDetachScript(), context);
    splash = false;
    mutate();
    assert.equal(attached, 1);
});

test("Zorai's own writing button opens the same full check panel as the global shortcut, not the small icon menu", () => {
    const vm = require("node:vm");
    const { selectionPanelHtml } = require("./main/writing-assistant/overlay-injection.cjs");
    const html = selectionPanelHtml(__dirname);
    assert.doesNotMatch(html, /<script src=/);
    assert.match(html, /script-src 'unsafe-inline'/);
    assert.match(html, /window\.zoraiSelection = \{/);

    let options = null;
    let opened = null;
    const window = {
        zorai: { writingAssistantCheck() {} },
        ZoraiWritingCore: { attach: (opts) => { options = opts; return { detach() {} }; } },
        ZoraiWritingPanelHost: { createPanelHost: (_win, source) => ({ open: (anchor, routes) => { opened = { source, anchor, routes }; }, close() {} }) },
        CustomEvent: class {},
    };
    window.globalThis = window;
    window.window = window;
    window.document = { documentElement: {}, getElementById: () => null };
    vm.runInContext(inZoraiAttachScript({}, html), vm.createContext(window));

    assert.equal(typeof options.openPanel, "function");
    let replaced = null;
    options.openPanel({ text: "teh", matches: [], anchor: { top: 1, bottom: 2, left: 3, right: 4 }, replace: (text) => { replaced = text; } });
    assert.equal(opened.source.srcdoc, html);
    assert.deepEqual(Object.keys(opened.routes).sort(), ["addToDictionary", "check", "close", "init", "openSettings", "record", "replace", "rewrite"]);
    opened.routes.replace("the", false);
    assert.equal(replaced, "the");
});
