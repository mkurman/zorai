const { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, globalShortcut, ipcMain, nativeImage, net: electronNet, protocol, screen, shell, session, utilityProcess } = require('electron');
const { registerMediaProtocol, registerMediaSchemePrivileges } = require('./main/media-protocol.cjs');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const net = require('net');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const {
    createOpenAICodexAuthHandlers,
    pendingHandlerMatchesResponseType,
    resolvePendingAgentQueryEvent,
} = require('./agent-query-runtime.cjs');
const {
    configureChromiumRuntimePaths,
    deleteDataPath,
    ensureZoraiDataDir,
    installBundledGuidelines,
    getZoraiDataDir,
    logToFile,
    openDataPath,
    readJsonFile,
    readTextFile,
    revealDataPath,
    saveTempAudioCapture,
    saveVisionScreenshot,
    writeJsonFile,
    writeTextFile,
    listDataDir,
} = require('./main/app-data.cjs');
const {
    discoverAITraining,
    discoverCodingAgents,
    resolveExecutablePath,
} = require('./main/agent-runtime-discovery.cjs');
const { registerAgentIpcHandlers } = require('./main/agent-ipc-handlers.cjs');
const { createAgentDbBridgeRuntime } = require('./main/agent-db-bridge-runtime.cjs');
const { createComputerControlOverlay } = require('./main/computer-control-overlay.cjs');
const { registerCoreIpcHandlers } = require('./main/core-ipc-handlers.cjs');
const { registerDbIpcHandlers } = require('./main/db-ipc-handlers.cjs');
const { cleanupDiscordClient, sendDiscordMessage } = require('./main/discord.cjs');
const {
    copyFsPath,
    createFsDirectory,
    deleteFsPath,
    getFsPathInfo,
    gitDiff,
    gitStatus,
    listFsDir,
    moveFsPath,
    readFsText,
    resolveFsPath,
    writeFsText,
} = require('./main/fs-git.cjs');
const { getPluginsRootDir, listInstalledPlugins, loadInstalledPluginScripts } = require('./main/plugins.cjs');
const { getAvailableShells, getSystemFonts, getSystemMonitorSnapshot } = require('./main/system-runtime.cjs');
const { createTerminalBridgeRuntime } = require('./main/terminal-bridge-runtime.cjs');
const { createWhatsAppRuntime } = require('./main/whatsapp-runtime.cjs');
const { createWindowRuntime } = require('./main/window-runtime.cjs');
const { createChildLogEnv } = require('./main/log-env.cjs');
const workspaceService = require('./main/workspace-service.cjs');
const { startGitAskpass } = require('./main/git-askpass.cjs');
const crypto = require('crypto');
const { createWorkspaceWorkerClient, workspaceServiceProxy } = require('./main/workspace-worker-client.cjs');
const { createLspRuntime } = require('./main/lsp-runtime.cjs');
const { createLocalHistory } = require('./main/local-history.cjs');
const { createDapRuntime } = require('./main/dap-runtime.cjs');
const { createTaskRuntime } = require('./main/task-runtime.cjs');
const { createNotebookKernels } = require('./main/notebook-kernel.cjs');
const { createTestRuntime } = require('./main/test-runtime.cjs');
const { createUpdateRuntime } = require('./main/update-runtime.cjs');
const { createThemeStore, registerThemeIpcHandlers, seeThroughWindowOptions } = require('./main/themes.cjs');
const { approveLocalRun, localEndpointTimeoutSecs, localRunStatus, pluginSchemePrivileges, readPluginManifestByName, readPluginUiManifests, registerPluginProtocol, revokeLocalRun } = require('./main/plugin-ui.cjs');
const { registerPluginCliIpcHandlers } = require('./main/plugin-cli.cjs');
const { createWritingAssistant } = require('./main/writing-assistant/index.cjs');

const DAEMON_NAME = 'zorai-daemon';
const CLI_NAME = 'zorai';
const DAEMON_TCP_HOST = '127.0.0.1';
const DAEMON_TCP_PORT = 17563;
const CLONE_SESSION_PREFIX = 'clone:';
const MAX_TERMINAL_HISTORY_BYTES = 1024 * 1024;
const MAX_REATTACH_HISTORY_BYTES = 64 * 1024;
const VISION_SCREENSHOT_TTL_MS = 10 * 60 * 1000;
let mainWindow = null;
let writingAssistant = null;
const workspaceWatchSubscribers = new Map();
const workspaceSearchStreams = new Map();
const workspaceWorker = createWorkspaceWorkerClient({
    fork: (entryPath, args, options) => utilityProcess.fork(entryPath, args, options),
    askpassEnv: () => gitAskpass?.env ?? null,
    onWatchBatch: (batch) => {
        const webContents = workspaceWatchSubscribers.get(batch?.subscriptionId);
        if (webContents && !webContents.isDestroyed()) webContents.send('workspace-files-changed', batch);
        if (batch?.root && Array.isArray(batch.changes)) {
            lspRuntime.filesChanged(batch.root, batch.changes.map((change) => {
                const absolutePath = path.join(batch.root, change.path);
                const exists = fs.existsSync(absolutePath);
                return { uri: pathToFileURL(absolutePath).href, type: !exists ? 3 : change.eventType === 'rename' ? 1 : 2 };
            }));
        }
    },
    onSearchBatch: (message) => {
        const webContents = workspaceSearchStreams.get(message?.streamId);
        if (webContents && !webContents.isDestroyed()) webContents.send('workspace-search-batch', { streamId: message.streamId, hits: message.hits });
    },
    log: (message, details) => logToFile('warn', message, details),
});
const workspaceServiceInWorker = workspaceServiceProxy(workspaceWorker, [...Object.keys(workspaceService).filter((name) => typeof workspaceService[name] === 'function'), 'searchWorkspaceFileNames', 'listWorkspaceFiles']);
const lspRuntime = createLspRuntime();
const dapRuntime = createDapRuntime();
const taskRuntime = createTaskRuntime();
const notebookKernels = createNotebookKernels();
const testRuntime = createTestRuntime((webContents, event) => webContents.send('workspace-test-event', event));
const updateRuntime = createUpdateRuntime({ app, getCliPath, logToFile });
// Module-level reference to sendAgentCommand (set during registerIpcHandlers)
let sendAgentCommandFn = null;

function getChildProcessEnv() {
    return createChildLogEnv(process.env, { isPackaged: app.isPackaged });
}

const terminalBridgeRuntime = createTerminalBridgeRuntime({
    cloneSessionPrefix: CLONE_SESSION_PREFIX,
    fs,
    getCliPath,
    getChildProcessEnv,
    getMainWindow: () => mainWindow,
    logToFile,
    maxReattachHistoryBytes: MAX_REATTACH_HISTORY_BYTES,
    maxTerminalHistoryBytes: MAX_TERMINAL_HISTORY_BYTES,
    path,
    spawn,
    spawnDaemon,
});
const themeStore = createThemeStore({ rootDir: ensureZoraiDataDir });
const seeThroughAtLaunch = themeStore.readWindowAppearance().seeThrough;

const windowRuntime = createWindowRuntime({
    app,
    BrowserWindow,
    clipboard,
    Menu,
    nativeImage,
    Notification,
    electronDir: __dirname,
    getDataDir: getZoraiDataDir,
    getMainWindow: () => mainWindow,
    logToFile,
    path,
    screen,
    setMainWindow: (nextWindow) => {
        mainWindow = nextWindow;
        if (nextWindow) writingAssistant?.attachWindow(nextWindow);
    },
    shell,
    stopAllTerminalBridges: terminalBridgeRuntime.stopAllTerminalBridges,
    windowAppearanceOptions: seeThroughAtLaunch ? seeThroughWindowOptions(process.platform) : {},
});

async function convertWhatsAppQrToDataUrl(qrPayload) {
    if (typeof qrPayload !== 'string' || !qrPayload.trim()) {
        throw new Error('WhatsApp QR payload is empty');
    }
    if (qrPayload.startsWith('data:image/')) {
        return qrPayload;
    }
    const qrcode = require('qrcode');
    return await qrcode.toDataURL(qrPayload, { margin: 1, scale: 6 });
}

const whatsAppRuntime = createWhatsAppRuntime({
    electronDir: __dirname,
    fs,
    getChildProcessEnv,
    getMainWindow: () => mainWindow,
    logToFile,
    path,
    pathToFileURL,
    processRef: process,
    spawn,
});

const computerControlOverlay = createComputerControlOverlay({
    BrowserWindow,
    screen,
    getMainWindow: () => mainWindow,
    logToFile,
    onStop: () => sendAgentCommandFn?.({ type: 'stop-computer-control' }),
});

const agentDbBridgeRuntime = createAgentDbBridgeRuntime({
    fs,
    getDaemonPath,
    getChildProcessEnv,
    getMainWindow: () => mainWindow,
    logToFile,
    onComputerControl: (event) => computerControlOverlay.apply(event),
    pendingHandlerMatchesResponseType,
    resolvePendingAgentQueryEvent,
    sendRenderedWhatsAppQr: async (asciiQr) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        try {
            const dataUrl = await convertWhatsAppQrToDataUrl(asciiQr);
            mainWindow.webContents.send('whatsapp-qr', dataUrl);
        } catch (error) {
            mainWindow.webContents.send('whatsapp-error', `Failed to render WhatsApp QR: ${error.message || String(error)}`);
        }
    },
    setWhatsAppSubscribed: whatsAppRuntime.setDaemonSubscribed,
    shouldRestoreWhatsAppSubscription: whatsAppRuntime.isSubscriptionRestoreNeeded,
    spawn,
});

function getDaemonPath() {
    const resolved = getCompanionBinaryPath(DAEMON_NAME);
    logToFile('info', 'resolved daemon path', { resolved });
    return resolved;
}

function getCliPath() {
    const resolved = getCompanionBinaryPath(CLI_NAME);
    logToFile('info', 'resolved cli path', { resolved });
    return resolved;
}

function getCompanionBinaryPath(binaryName) {
    const isDev = !app.isPackaged;
    const exeName = binaryName + (process.platform === 'win32' ? '.exe' : '');

    if (isDev) {
        const repoRoot = path.join(__dirname, '..', '..');
        const candidates = [
            path.join(repoRoot, 'target', 'debug', exeName),
            path.join(repoRoot, 'target', 'release', exeName),
            path.join(repoRoot, 'dist', exeName),
            path.join(repoRoot, 'target', 'x86_64-pc-windows-gnu', 'release', exeName),
        ];

        const existing = candidates.find((candidate) => fs.existsSync(candidate));
        return existing || candidates[0];
    }

    const exeDir = path.dirname(app.getPath('exe'));
    const resourceDir = process.resourcesPath;
    const packagedCandidates = [
        path.join(resourceDir, 'bin', exeName),
        path.join(resourceDir, exeName),
        path.join(resourceDir, 'dist', exeName),
        path.join(resourceDir, 'app.asar.unpacked', 'dist', exeName),
        path.join(exeDir, exeName),
    ];
    const existing = packagedCandidates.find((candidate) => fs.existsSync(candidate));
    return existing || packagedCandidates[0];
}

function commandExists(binary) {
    if (typeof binary !== 'string' || !binary.trim()) return false;
    try {
        const checker = process.platform === 'win32' ? 'where' : 'which';
        const result = spawnSync(checker, [binary], { stdio: 'ignore' });
        return result.status === 0;
    } catch {
        return false;
    }
}

const SETUP_DEPENDENCY_DEFS = {
    cargo: { name: 'cargo', label: 'Rust cargo', command: 'cargo' },
    node: { name: 'node', label: 'Node.js', command: 'node' },
    npm: { name: 'npm', label: 'npm', command: 'npm' },
    git: { name: 'git', label: 'git', command: 'git' },
    uv: { name: 'uv', label: 'uv', command: 'uv' },
    aline: { name: 'aline', label: 'Aline CLI', command: 'aline' },
    'zorai-mcp': { name: 'zorai-mcp', label: 'zorai-mcp', command: 'zorai-mcp' },
};

const SETUP_REQUIRED_BY_PROFILE = {
    source: ['cargo', 'node', 'npm', 'git', 'uv'],
    desktop: [],
};

const SETUP_OPTIONAL = ['aline', 'zorai-mcp'];

function setupInstallHint(depName) {
    const platform = process.platform;
    switch (depName) {
        case 'cargo':
            return platform === 'win32'
                ? ['winget install Rustlang.Rustup']
                : ['curl https://sh.rustup.rs -sSf | sh'];
        case 'node':
        case 'npm':
            if (platform === 'darwin') return ['brew install node'];
            if (platform === 'win32') return ['winget install OpenJS.NodeJS.LTS'];
            return ['sudo apt update && sudo apt install -y nodejs npm'];
        case 'git':
            if (platform === 'darwin') return ['brew install git'];
            if (platform === 'win32') return ['winget install Git.Git'];
            return ['sudo apt update && sudo apt install -y git'];
        case 'uv':
            if (platform === 'win32') {
                return ['powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'];
            }
            return ['curl -LsSf https://astral.sh/uv/install.sh | sh'];
        case 'aline':
            return ['uv tool install aline-ai'];
        case 'zorai-mcp':
            return ['cargo build --release -p zorai-mcp'];
        default:
            return [];
    }
}

function resolveGettingStartedPath() {
    const devCandidate = path.join(__dirname, '..', '..', 'docs', 'getting-started.md');
    const packagedCandidates = [
        path.join(process.resourcesPath, 'GETTING_STARTED.md'),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'GETTING_STARTED.md'),
    ];
    for (const candidate of [devCandidate, ...packagedCandidates]) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return devCandidate;
}

function collectSetupDependency(name) {
    const def = SETUP_DEPENDENCY_DEFS[name];
    if (!def) return null;
    const commandPath = resolveExecutablePath(def.command);
    return {
        name: def.name,
        label: def.label,
        command: def.command,
        found: Boolean(commandPath),
        path: commandPath,
        installHints: setupInstallHint(def.name),
    };
}

function checkSetupPrereqs(_event, profile = 'desktop') {
    const normalizedProfile = profile === 'source' ? 'source' : 'desktop';
    const requiredNames = SETUP_REQUIRED_BY_PROFILE[normalizedProfile] || SETUP_REQUIRED_BY_PROFILE.desktop;
    const required = requiredNames
        .map((name) => collectSetupDependency(name))
        .filter(Boolean);
    const optional = SETUP_OPTIONAL
        .map((name) => collectSetupDependency(name))
        .filter(Boolean);
    const missingRequired = required.filter((entry) => !entry.found).map((entry) => entry.name);
    const daemonPath = getDaemonPath();

    return {
        profile: normalizedProfile,
        platform: process.platform,
        required,
        optional,
        missingRequired,
        daemonPath,
        cliPath: getCliPath(),
        installRoot: path.dirname(daemonPath),
        dataDir: ensureZoraiDataDir(),
        gettingStartedPath: resolveGettingStartedPath(),
        whatIsZorai: 'Zorai is an agent-first orchestration shell with threads, goals, workspaces, and operator tools backed by the existing daemon runtime.',
    };
}

function checkLspHealth() {
    return {
        rustAnalyzer: commandExists('rust-analyzer'),
        typescriptLanguageServer: commandExists('typescript-language-server'),
        pyrightLangserver: commandExists('pyright-langserver'),
    };
}

function checkMcpHealth(_event, servers = {}) {
    const checks = [];
    const entries = typeof servers === 'object' && servers !== null
        ? Object.entries(servers)
        : [];

    checks.push({
        name: 'zorai',
        command: 'zorai-mcp',
        exists: commandExists('zorai-mcp'),
    });

    for (const [name, value] of entries) {
        const command = typeof value?.command === 'string' ? value.command.trim() : '';
        if (!command) {
            checks.push({ name, command: '', exists: false, error: 'missing command' });
            continue;
        }
        checks.push({
            name,
            command,
            exists: commandExists(command),
        });
    }

    return checks;
}

function shouldInjectRendererCorsHeaders(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url);
}

function getDaemonEndpoint() {
    if (process.platform === 'win32') {
        return { host: DAEMON_TCP_HOST, port: DAEMON_TCP_PORT };
    }
    const runtimeDir = process.env.XDG_RUNTIME_DIR || '/tmp';
    return { path: path.join(runtimeDir, 'zorai-daemon.sock') };
}

async function checkDaemonRunning() {
    const endpoint = getDaemonEndpoint();
    logToFile('info', 'checking daemon endpoint', endpoint);
    return new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(1000);
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('error', () => { socket.destroy(); resolve(false); });
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.connect(endpoint);
    });
}

async function spawnDaemon() {
    const isRunning = await checkDaemonRunning();
    if (isRunning) { console.log('[zorai] Daemon already running'); return true; }

    const daemonPath = getDaemonPath();
    console.log('[zorai] Spawning daemon:', daemonPath);
    logToFile('info', 'spawning daemon', { daemonPath });

    if (!fs.existsSync(daemonPath)) {
        console.error('[zorai] Daemon binary not found at:', daemonPath);
        logToFile('error', 'daemon binary missing', { daemonPath });
        return false;
    }

    const daemonEnv = getChildProcessEnv();
    if (!daemonEnv.ZORAI_WHATSAPP_NODE_BIN || !String(daemonEnv.ZORAI_WHATSAPP_NODE_BIN).trim()) {
        daemonEnv.ZORAI_WHATSAPP_NODE_BIN = process.execPath;
    }
    if (!daemonEnv.ZORAI_WHATSAPP_BRIDGE_PATH || !String(daemonEnv.ZORAI_WHATSAPP_BRIDGE_PATH).trim()) {
        daemonEnv.ZORAI_WHATSAPP_BRIDGE_PATH = path.join(__dirname, 'whatsapp-bridge.cjs');
    }

    const daemon = spawn(daemonPath, [], {
        detached: true, stdio: 'ignore', windowsHide: true,
        cwd: path.dirname(daemonPath),
        env: daemonEnv,
    });
    daemon.on('error', (err) => {
        console.error('[zorai] Daemon error:', err);
        logToFile('error', 'daemon process error', { message: err.message });
    });
    daemon.unref();

    for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 250));
        if (await checkDaemonRunning()) {
            console.log('[zorai] Daemon ready');
            logToFile('info', 'daemon ready');
            return true;
        }
    }
    console.warn('[zorai] Daemon did not become ready');
    logToFile('error', 'daemon did not become ready');
    return false;
}

const pendingGitAskpass = new Map();
let gitAskpass = null;

function requestGitCredential(prompt, signal) {
    const target = BrowserWindow.getFocusedWindow() || mainWindow;
    if (!target || target.isDestroyed()) return Promise.resolve(null);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
        const done = (value) => {
            if (!pendingGitAskpass.has(id)) return;
            pendingGitAskpass.delete(id);
            resolve(value);
        };
        pendingGitAskpass.set(id, done);
        signal.addEventListener('abort', () => {
            if (!target.isDestroyed()) target.webContents.send('git-askpass-cancel', id);
            done(null);
        }, { once: true });
        target.webContents.send('git-askpass-request', { id, prompt });
    });
}

function registerIpcHandlers() {
    const { sendAgentCommand, sendAgentQuery, sendDbAckCommand, sendDbQuery } = agentDbBridgeRuntime;
    const openAICodexAuthHandlers = createOpenAICodexAuthHandlers(sendAgentQuery);

    registerCoreIpcHandlers(ipcMain, {
        aiTrainingDiscover: discoverAITraining,
        app,
        BrowserWindow,
        Menu,
        checkDaemonRunning,
        checkLspHealth,
        checkMcpHealth,
        checkSetupPrereqs,
        clipboard,
        codingAgentsDiscover: discoverCodingAgents,
        copyFsPath,
        createFsDirectory,
        deleteDataPath,
        deleteFsPath,
        dialog,
        discordSendMessage: sendDiscordMessage,
        ensureZoraiDataDir,
        getAvailableShells,
        getCliPath,
        getDaemonPath,
        getFsPathInfo,
        getPlatform: () => process.platform,
        getSocketPath: () => {
            const endpoint = getDaemonEndpoint();
            return endpoint.path ?? `${endpoint.host}:${endpoint.port}`;
        },
        getSystemFonts,
        getSystemMonitorSnapshot,
        gitDiff,
        gitStatus,
        listDataDir,
        listFsDir,
        loadInstalledPlugins: loadInstalledPluginScripts,
        moveFsPath,
        openDataPath,
        openExternalPath: (targetPath) => shell.openPath(resolveFsPath(targetPath)),
        openExternalRelativePath: (relativePath) => openDataPath(relativePath, shell),
        pluginHandlers: {
            disableDaemon: async (_event, name) => {
                try {
                    sendAgentCommand({ type: 'plugin-disable', name });
                    return { ok: true };
                } catch (err) {
                    return { ok: false, error: err.message };
                }
            },
            enableDaemon: async (_event, name) => {
                try {
                    sendAgentCommand({ type: 'plugin-enable', name });
                    return { ok: true };
                } catch (err) {
                    return { ok: false, error: err.message };
                }
            },
            getDaemon: async (_event, name) => {
                try {
                    return await sendAgentQuery({ type: 'plugin-get', name }, 'plugin-get-result');
                } catch {
                    return { plugin: null, settings_schema: null };
                }
            },
            getSettings: async (_event, name) => {
                try {
                    return await sendAgentQuery({ type: 'plugin-get-settings', name }, 'plugin-settings');
                } catch {
                    return { plugin_name: name, settings: [] };
                }
            },
            installDaemon: async (_event, dirName, installSource) => {
                try {
                    const result = await sendAgentQuery({
                        type: 'plugin-install',
                        dir_name: String(dirName || '').trim(),
                        install_source: String(installSource || '').trim(),
                    }, 'plugin-action-result');
                    return { ok: Boolean(result?.success), message: result?.message ?? '' };
                } catch (err) {
                    return { ok: false, error: err.message };
                }
            },
            listDaemon: async () => {
                try {
                    return await sendAgentQuery({ type: 'plugin-list' }, 'plugin-list-result');
                } catch {
                    return { plugins: [] };
                }
            },
            listCommands: async () => {
                try {
                    const result = await sendAgentQuery({ type: 'plugin-list-commands' }, 'plugin-commands-result');
                    return Array.isArray(result?.commands) ? result.commands : [];
                } catch {
                    return [];
                }
            },
            listInstalled: listInstalledPlugins,
            startOAuth: async (_event, name) => {
                try {
                    const result = await sendAgentQuery({ type: 'plugin-oauth-start', name }, 'plugin-oauth-url', 30000);
                    if (result?.url) {
                        shell.openExternal(result.url);
                    }
                    return { name: result?.name ?? name, url: result?.url ?? '' };
                } catch (err) {
                    return { name, url: '', error: err.message || 'Failed to start OAuth flow' };
                }
            },
            testConnection: async (_event, name) => {
                try {
                    return await sendAgentQuery({ type: 'plugin-test-connection', name }, 'plugin-test-connection-result');
                } catch (err) {
                    return { plugin_name: name, success: false, message: err.message || 'Bridge error' };
                }
            },
            updateSettings: async (_event, pluginName, key, value, isSecret) => {
                try {
                    sendAgentCommand({
                        type: 'plugin-update-settings',
                        plugin_name: pluginName,
                        key,
                        value: String(value),
                        is_secret: Boolean(isSecret),
                    });
                    return { ok: true };
                } catch (err) {
                    return { ok: false, error: err.message };
                }
            },
            uninstallDaemon: async (_event, name) => {
                try {
                    const result = await sendAgentQuery({ type: 'plugin-uninstall', name }, 'plugin-action-result');
                    return { ok: Boolean(result?.success), message: result?.message ?? '' };
                } catch (err) {
                    return { ok: false, error: err.message };
                }
            },
        },
        readFsText,
        readJsonFile,
        readTextFile,
        revealDataPath: (relativePath) => revealDataPath(relativePath, shell),
        revealFsPath: (targetPath) => {
            shell.showItemInFolder(resolveFsPath(targetPath));
            return true;
        },
        saveVisionScreenshot: (payload) => saveVisionScreenshot(payload, { ttlMs: VISION_SCREENSHOT_TTL_MS }),
        setWindowOpacity: windowRuntime.setWindowOpacity,
        defaultScreenshotDirectory: windowRuntime.defaultScreenshotDirectory,
        runContextMenuAction: windowRuntime.runContextMenuAction,
        spawnDaemon,
        terminalBridgeRuntime,
        windowState: () => mainWindow,
        workspaceService: workspaceServiceInWorker,
        startWorkspaceWatch: async (webContents, rootPath, runtimeOptions) => {
            const subscription = await workspaceWorker.call('watchStart', rootPath, runtimeOptions);
            workspaceWatchSubscribers.set(subscription.subscriptionId, webContents);
            return subscription;
        },
        stopWorkspaceWatch: async (subscriptionId) => {
            workspaceWatchSubscribers.delete(subscriptionId);
            return workspaceWorker.call('watchStop', subscriptionId);
        },
        lspRuntime,
        workspaceSearchStreams,
        dapRuntime,
        taskRuntime,
        notebookKernels,
        localHistory: createLocalHistory(path.join(app.getPath('userData'), 'local-history')),
        testRuntime: { ...testRuntime, discover: (rootPath, runtimeOptions) => workspaceWorker.call('discoverTests', rootPath, runtimeOptions) },
        writeFsText,
        writeJsonFile,
        writeTextFile,
    });
    registerDbIpcHandlers(ipcMain, {
        sendDbAckCommand,
        sendDbQuery,
        async saveExportedFile(event, exportedPath, suggestedName) {
            const name = `${String(suggestedName || 'thread').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'thread'}.json`;
            const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
                title: 'Export Thread',
                defaultPath: path.join(app.getPath('downloads'), name),
                filters: [{ name: 'JSON', extensions: ['json'] }],
            });
            if (canceled || !filePath) return null;
            await fs.promises.copyFile(exportedPath, filePath);
            return filePath;
        },
    });

    ipcMain.handle('git-askpass-respond', (_event, id, value) => {
        pendingGitAskpass.get(id)?.(typeof value === 'string' ? value : null);
    });
    ipcMain.handle('app-update-check', () => updateRuntime.check());
    ipcMain.handle('app-update-install', () => updateRuntime.install());
    ipcMain.handle('app-update-restart', () => updateRuntime.restart());
    ipcMain.handle('app-restart-daemon', () => updateRuntime.restartDaemon());
    const themePresetDirs = [path.join(__dirname, '..', 'public', 'theme-backgrounds'), path.join(__dirname, '..', 'dist', 'theme-backgrounds')];
    try {
        themeStore.seedBundled(themePresetDirs);
    } catch (error) {
        logToFile('warn', 'bundled theme seeding failed', { error: error?.message ?? String(error) });
    }
    registerThemeIpcHandlers(ipcMain, {
        store: themeStore,
        dialog,
        shell,
        BrowserWindow,
        seeThroughAtLaunch,
        presetDirs: themePresetDirs,
    });
    ipcMain.handle('app-set-menu-accelerators', (_event, overrides) => windowRuntime.setMenuAccelerators(overrides));
    ipcMain.handle('app-set-menu-state', (_event, state) => windowRuntime.setMenuState(state));
    ipcMain.handle('plugin-ui-manifests', () => readPluginUiManifests(getPluginsRootDir()));
    registerPluginCliIpcHandlers(ipcMain, { execFileImpl: require('child_process').execFile, getCliPath, dialog, logToFile });
    ipcMain.handle('plugin-api-call', (_event, pluginName, endpointName, params) => {
        const plugin = String(pluginName ?? '');
        const endpoint = String(endpointName ?? '');
        const localTimeoutSecs = localEndpointTimeoutSecs(readPluginManifestByName(getPluginsRootDir(), plugin), endpoint);
        return sendAgentQuery({
            type: 'plugin-api-call',
            plugin_name: plugin,
            endpoint_name: endpoint,
            params: JSON.stringify(params && typeof params === 'object' ? params : {}),
        }, 'plugin-api-call-result', localTimeoutSecs === null ? 30000 : (localTimeoutSecs + 15) * 1000, {
            concurrencyKey: `plugin-api-call:${plugin}/${endpoint}`,
            matchEvent: (event) => event?.plugin_name === plugin && event?.endpoint_name === endpoint,
        });
    });
    ipcMain.handle('plugin-local-run-status', (_event, pluginName) => localRunStatus(getPluginsRootDir(), String(pluginName ?? '')));
    ipcMain.handle('plugin-local-run-approve', (_event, pluginName) => approveLocalRun(getPluginsRootDir(), String(pluginName ?? '')));
    ipcMain.handle('plugin-local-run-revoke', (_event, pluginName) => revokeLocalRun(getPluginsRootDir(), String(pluginName ?? '')));

    whatsAppRuntime.registerWhatsAppIpcHandlers(ipcMain, { sendAgentCommand, sendAgentQuery }, async (config) => {
        const { assertValidWhatsAppConnectConfig } = await whatsAppRuntime.getDesktopWhatsAppLinkingHelpers();
        assertValidWhatsAppConnectConfig(config);
    });

    registerAgentIpcHandlers(ipcMain, { sendAgentCommand, sendAgentQuery }, {
        logToFile,
        openAICodexAuthHandlers,
        saveTempAudioCapture: (payload) => saveTempAudioCapture(payload, { ttlMs: VISION_SCREENSHOT_TTL_MS }),
        async chooseDataExportPath(event, suggestedName, format) {
            const extension = format === 'xlsx' ? 'xlsx' : 'csv';
            const base = String(suggestedName || 'data').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'data';
            const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
                title: 'Export Data',
                defaultPath: path.join(app.getPath('downloads'), `${base}.${extension}`),
                filters: [extension === 'xlsx' ? { name: 'Excel', extensions: ['xlsx'] } : { name: 'CSV', extensions: ['csv'] }],
            });
            return canceled || !filePath ? null : filePath;
        },
    });
    sendAgentCommandFn = sendAgentCommand;
    writingAssistant = createWritingAssistant({
        app,
        BrowserWindow,
        Tray,
        Menu,
        nativeImage,
        ipcMain,
        clipboard,
        globalShortcut,
        shell,
        dialog,
        electronDir: __dirname,
        dataDir: getZoraiDataDir(),
        sendAgentQuery,
        getMainWindow: () => mainWindow,
        showMainWindow: showOrCreateMainWindow,
        sendAppCommand: sendAppCommandWhenReady,
        log: logToFile,
    });
}

function showOrCreateMainWindow() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        return mainWindow;
    }
    windowRuntime.createWindow();
    return mainWindow;
}

function sendAppCommandWhenReady(command) {
    const target = mainWindow;
    if (!target || target.isDestroyed()) return;
    if (target.webContents.isLoading()) target.webContents.once('did-finish-load', () => target.webContents.send('app-command', command));
    else target.webContents.send('app-command', command);
}

configureChromiumRuntimePaths({ app, logToFile });
registerMediaSchemePrivileges(protocol, [pluginSchemePrivileges()]);

app.whenReady().then(async () => {
    logToFile('info', 'electron app ready');
    registerMediaProtocol(protocol, electronNet);
    registerPluginProtocol(protocol, electronNet, getPluginsRootDir);
    const bundledGuidelines = installBundledGuidelines({
        sourceCandidates: [
            path.join(process.resourcesPath, 'guidelines'),
            path.join(process.resourcesPath, 'app.asar.unpacked', 'guidelines'),
            path.join(__dirname, '..', '..', 'guidelines'),
        ],
    });
    logToFile('info', 'bundled guidelines checked', bundledGuidelines);

    // Allow cross-origin API calls from the renderer (LLM providers, etc.)
    // Desktop apps don't need browser CORS restrictions.
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        if (!shouldInjectRendererCorsHeaders(details.url)) {
            callback({ responseHeaders: details.responseHeaders });
            return;
        }
        callback({
            responseHeaders: {
                ...details.responseHeaders,
                'access-control-allow-origin': ['*'],
                'access-control-allow-headers': ['*'],
                'access-control-allow-methods': ['*'],
            },
        });
    });

    registerIpcHandlers();
    try {
        gitAskpass = startGitAskpass({ requestPrompt: requestGitCredential });
    } catch (error) {
        logToFile('error', 'git askpass unavailable', { message: error?.message || String(error) });
    }
    await spawnDaemon();
    windowRuntime.createWindow();
    void writingAssistant?.start();

    app.on('activate', async () => {
        await spawnDaemon();
        if (BrowserWindow.getAllWindows().length === 0) windowRuntime.createWindow();
    });
});

app.on('before-quit', () => {
    logToFile('info', 'electron before-quit');
    writingAssistant?.stop();
    computerControlOverlay.hide();
    terminalBridgeRuntime.stopAllTerminalBridges(true, true);
    workspaceWatchSubscribers.clear();
    workspaceWorker.stop();
    void lspRuntime.stopAll();
    void dapRuntime.stopAll();
    taskRuntime.stopAll();
    notebookKernels.stopAll();
    testRuntime.stopAll();
    gitAskpass?.stop();
    if (whatsAppRuntime.isDaemonSubscribed() && sendAgentCommandFn) {
        try {
            sendAgentCommandFn({ type: 'whats-app-link-unsubscribe' });
        } catch {
            // Best effort during shutdown.
        }
    }
    whatsAppRuntime.stopWhatsAppRuntime();
    cleanupDiscordClient();
    updateRuntime.stopDaemonIfUpdated();
});

app.on('will-quit', () => {
    logToFile('info', 'electron will-quit');
    terminalBridgeRuntime.stopAllTerminalBridges(true, true);
    cleanupDiscordClient();
});

app.on('window-all-closed', () => {
    if (writingAssistant?.keepsAppAlive()) return;
    if (process.platform !== 'darwin') {
        terminalBridgeRuntime.stopAllTerminalBridges(true, true);
        app.quit();
        app.exit(0);
    }
});

process.on('exit', () => terminalBridgeRuntime.stopAllTerminalBridges(true, true));
