const { contextBridge, ipcRenderer, webUtils } = require('electron');

const loadedExternalPluginEntries = new Set();

async function injectInstalledPluginScript(entry) {
    const normalizedEntryPath = String(entry.sourceUrl || entry.entryPath || '');
    if (!normalizedEntryPath) {
        return {
            packageName: entry.packageName,
            pluginName: entry.pluginName,
            status: 'error',
            error: 'Plugin entry path is missing.',
        };
    }

    if (loadedExternalPluginEntries.has(normalizedEntryPath)) {
        return {
            packageName: entry.packageName,
            pluginName: entry.pluginName,
            status: 'already-loaded',
        };
    }

    if (typeof entry.source !== 'string' || !entry.source.trim()) {
        return {
            packageName: entry.packageName,
            pluginName: entry.pluginName,
            status: 'error',
            error: 'Plugin source payload is missing.',
        };
    }

    const script = document.createElement('script');
    script.type = 'text/javascript';
    script.dataset.zoraiExternalPlugin = entry.packageName;
    script.textContent = `${entry.source}\n//# sourceURL=${normalizedEntryPath.replace(/\\/g, '/')}`;

    try {
        (document.head || document.documentElement).appendChild(script);
        loadedExternalPluginEntries.add(normalizedEntryPath);
        return {
            packageName: entry.packageName,
            pluginName: entry.pluginName,
            status: 'loaded',
        };
    } finally {
        script.remove();
    }
}

async function loadInstalledPlugins() {
    const installed = await ipcRenderer.invoke('plugin-load-installed');
    const results = [];

    for (const entry of installed) {
        try {
            if (entry?.status === 'error') {
                results.push({
                    packageName: entry.packageName,
                    pluginName: entry.pluginName,
                    status: 'error',
                    error: entry.error || 'Plugin load failed in the main process.',
                });
                continue;
            }

            if (entry.format !== 'script') {
                results.push({
                    packageName: entry.packageName,
                    pluginName: entry.pluginName,
                    status: 'skipped',
                    error: `Unsupported plugin format '${entry.format}'`,
                });
                continue;
            }

            if (!entry.source) {
                results.push({
                    packageName: entry.packageName,
                    pluginName: entry.pluginName,
                    status: 'error',
                    error: 'Plugin source payload is missing.',
                });
                continue;
            }

            results.push(await injectInstalledPluginScript(entry));
        } catch (error) {
            results.push({
                packageName: entry.packageName,
                pluginName: entry.pluginName,
                status: 'error',
                error: error?.message || String(error),
            });
        }
    }

    return results;
}

const bridgeApi = {
    getSocketPath: () => ipcRenderer.invoke('getSocketPath'),
    checkDaemon: () => ipcRenderer.invoke('checkDaemon'),
    spawnDaemon: () => ipcRenderer.invoke('spawnDaemon'),
    getSystemFonts: () => ipcRenderer.invoke('getSystemFonts'),
    getAvailableShells: () => ipcRenderer.invoke('getAvailableShells'),
    getSystemMonitorSnapshot: (options) => ipcRenderer.invoke('system-monitor-snapshot', options),
    getDaemonPath: () => ipcRenderer.invoke('getDaemonPath'),
    getPlatform: () => ipcRenderer.invoke('getPlatform'),
    checkSetupPrereqs: (profile) => ipcRenderer.invoke('setup-check-prereqs', profile),
    discoverCodingAgents: () => ipcRenderer.invoke('coding-agents-discover'),
    discoverAITraining: (workspacePath) => ipcRenderer.invoke('ai-training-discover', workspacePath),
    listInstalledPlugins: () => ipcRenderer.invoke('plugin-list-installed'),
    loadInstalledPlugins: () => loadInstalledPlugins(),
    pluginDaemonList: () => ipcRenderer.invoke('plugin-daemon-list'),
    pluginListCommands: () => ipcRenderer.invoke('plugin-list-commands'),
    pluginDaemonGet: (name) => ipcRenderer.invoke('plugin-daemon-get', name),
    pluginDaemonEnable: (name) => ipcRenderer.invoke('plugin-daemon-enable', name),
    pluginDaemonDisable: (name) => ipcRenderer.invoke('plugin-daemon-disable', name),
    pluginDaemonInstall: (dirName, installSource) => ipcRenderer.invoke('plugin-daemon-install', dirName, installSource),
    pluginDaemonUninstall: (name) => ipcRenderer.invoke('plugin-daemon-uninstall', name),
    pluginGetSettings: (name) => ipcRenderer.invoke('plugin-get-settings', name),
    pluginUpdateSettings: (pluginName, key, value, isSecret) => ipcRenderer.invoke('plugin-update-settings', pluginName, key, value, isSecret),
    pluginTestConnection: (name) => ipcRenderer.invoke('plugin-test-connection', name),
    pluginOAuthStart: (name) => ipcRenderer.invoke('plugin-oauth-start', name),
    pluginUiManifests: () => ipcRenderer.invoke('plugin-ui-manifests'),
    pluginCliInstall: (spec) => ipcRenderer.invoke('plugin-cli-install', spec),
    pluginCliUpdate: (installSource) => ipcRenderer.invoke('plugin-cli-update', installSource),
    pluginCliRemove: (name) => ipcRenderer.invoke('plugin-cli-remove', name),
    pluginUpdateSource: (installSource) => ipcRenderer.invoke('plugin-update-source', installSource),
    pluginPickFolder: (title) => ipcRenderer.invoke('plugin-pick-folder', title),
    pluginApiCall: (pluginName, endpointName, params) => ipcRenderer.invoke('plugin-api-call', pluginName, endpointName, params),
    pluginLocalRunStatus: (pluginName) => ipcRenderer.invoke('plugin-local-run-status', pluginName),
    pluginLocalRunApprove: (pluginName) => ipcRenderer.invoke('plugin-local-run-approve', pluginName),
    pluginLocalRunRevoke: (pluginName) => ipcRenderer.invoke('plugin-local-run-revoke', pluginName),
    onPluginOAuthComplete: (callback) => {
        const handler = (_event, data) => callback(data);
        ipcRenderer.on('plugin-oauth-complete', handler);
        return () => ipcRenderer.removeListener('plugin-oauth-complete', handler);
    },
    checkLspHealth: () => ipcRenderer.invoke('diagnostics-check-lsp'),
    checkMcpHealth: (servers) => ipcRenderer.invoke('diagnostics-check-mcp', servers),
    getDataDir: () => ipcRenderer.invoke('persistence-get-data-dir'),
    readJsonFile: (relativePath) => ipcRenderer.invoke('persistence-read-json', relativePath),
    writeJsonFile: (relativePath, data) => ipcRenderer.invoke('persistence-write-json', relativePath, data),
    readTextFile: (relativePath) => ipcRenderer.invoke('persistence-read-text', relativePath),
    writeTextFile: (relativePath, content) => ipcRenderer.invoke('persistence-write-text', relativePath, content),
    deleteDataPath: (relativePath) => ipcRenderer.invoke('persistence-delete-path', relativePath),
    listDataDir: (relativeDir) => ipcRenderer.invoke('persistence-list-dir', relativeDir),
    openDataPath: (relativePath) => ipcRenderer.invoke('persistence-open-path', relativePath),
    revealDataPath: (relativePath) => ipcRenderer.invoke('persistence-reveal-path', relativePath),
    listFsDir: (targetDir) => ipcRenderer.invoke('fs-list-dir', targetDir),
    copyFsPath: (sourcePath, destinationPath) => ipcRenderer.invoke('fs-copy-path', sourcePath, destinationPath),
    moveFsPath: (sourcePath, destinationPath) => ipcRenderer.invoke('fs-move-path', sourcePath, destinationPath),
    deleteFsPath: (targetPath) => ipcRenderer.invoke('fs-delete-path', targetPath),
    createFsDirectory: (targetDirPath) => ipcRenderer.invoke('fs-mkdir', targetDirPath),
    openFsPath: (targetPath) => ipcRenderer.invoke('fs-open-path', targetPath),
    revealFsPath: (targetPath) => ipcRenderer.invoke('fs-reveal-path', targetPath),
    readFsText: (targetPath) => ipcRenderer.invoke('fs-read-text', targetPath),
    writeFsText: (targetPath, content) => ipcRenderer.invoke('fs-write-text', targetPath, content),
    getFsPathInfo: (targetPath) => ipcRenderer.invoke('fs-path-info', targetPath),
    gitStatus: (targetPath) => ipcRenderer.invoke('git-status', targetPath),
    gitDiff: (targetPath, filePath) => ipcRenderer.invoke('git-diff', targetPath, filePath),
    workspaceOpen: (rootPath) => ipcRenderer.invoke('workspace-open', rootPath),
    workspaceSelectFolder: () => ipcRenderer.invoke('workspace-select-folder'),
    workspaceSelectFile: () => ipcRenderer.invoke('workspace-select-file'),
    workspaceListDirectory: (rootPath, relativePath, options) => ipcRenderer.invoke('workspace-list-directory', rootPath, relativePath, options),
    workspaceStatFile: (rootPath, relativePath) => ipcRenderer.invoke('workspace-stat-file', rootPath, relativePath),
    workspaceReadFile: (rootPath, relativePath, options) => ipcRenderer.invoke('workspace-read-file', rootPath, relativePath, options),
    workspaceReadOptionalFile: (rootPath, relativePath, options) => ipcRenderer.invoke('workspace-read-optional-file', rootPath, relativePath, options),
    workspaceWriteFile: (rootPath, relativePath, content, expectedHash) => ipcRenderer.invoke('workspace-write-file', rootPath, relativePath, content, expectedHash),
    workspaceCreateDirectory: (rootPath, relativePath) => ipcRenderer.invoke('workspace-create-directory', rootPath, relativePath),
    workspaceRenamePath: (rootPath, fromPath, toPath) => ipcRenderer.invoke('workspace-rename-path', rootPath, fromPath, toPath),
    workspaceDeletePath: (rootPath, relativePath, options) => ipcRenderer.invoke('workspace-delete-path', rootPath, relativePath, options),
    workspaceGitStatus: (rootPath) => ipcRenderer.invoke('workspace-git-status', rootPath),
    workspaceGitOverview: (rootPath) => ipcRenderer.invoke('workspace-git-overview', rootPath),
    workspaceGitCommit: (rootPath, message) => ipcRenderer.invoke('workspace-git-commit', rootPath, message),
    workspaceGitHistory: (rootPath, options) => ipcRenderer.invoke('workspace-git-history', rootPath, options),
    workspaceGitCommitDetail: (rootPath, commitHash) => ipcRenderer.invoke('workspace-git-commit-detail', rootPath, commitHash),
    workspaceGitConflicts: (rootPath) => ipcRenderer.invoke('workspace-git-conflicts', rootPath),
    workspaceGitListWorktrees: (rootPath) => ipcRenderer.invoke('workspace-git-list-worktrees', rootPath),
    workspaceGitCreateWorktree: (rootPath, options) => ipcRenderer.invoke('workspace-git-create-worktree', rootPath, options),
    workspaceGitRemoveWorktree: (rootPath, worktreePath) => ipcRenderer.invoke('workspace-git-remove-worktree', rootPath, worktreePath),
    workspaceGitReviewWorktree: (rootPath, worktreePath) => ipcRenderer.invoke('workspace-git-review-worktree', rootPath, worktreePath),
    workspaceGitIntegrateWorktree: (rootPath, worktreePath, commitHashes) => ipcRenderer.invoke('workspace-git-integrate-worktree', rootPath, worktreePath, commitHashes),
    workspaceGitStage: (rootPath, relativePath) => ipcRenderer.invoke('workspace-git-stage', rootPath, relativePath),
    workspaceGitStageMany: (rootPath, relativePaths) => ipcRenderer.invoke('workspace-git-stage-many', rootPath, relativePaths),
    workspaceGitUnstage: (rootPath, relativePath) => ipcRenderer.invoke('workspace-git-unstage', rootPath, relativePath),
    workspaceGitUnstageMany: (rootPath, relativePaths) => ipcRenderer.invoke('workspace-git-unstage-many', rootPath, relativePaths),
    workspaceGitBranches: (rootPath) => ipcRenderer.invoke('workspace-git-branches', rootPath),
    workspaceGitCheckout: (rootPath, branch) => ipcRenderer.invoke('workspace-git-checkout', rootPath, branch),
    workspaceGitRemote: (rootPath, action) => ipcRenderer.invoke('workspace-git-remote', rootPath, action),
    workspaceGitAction: (rootPath, action, params) => ipcRenderer.invoke('workspace-git-action', rootPath, action, params),
    workspaceGitList: (rootPath, kind) => ipcRenderer.invoke('workspace-git-list', rootPath, kind),
    workspaceGitClone: (url, parentDir, folderName) => ipcRenderer.invoke('workspace-git-clone', url, parentDir, folderName),
    workspaceGitOutput: () => ipcRenderer.invoke('workspace-git-output'),
    workspaceGitDiscard: (rootPath, relativePath) => ipcRenderer.invoke('workspace-git-discard', rootPath, relativePath),
    workspaceGitHunks: (rootPath, relativePath, options) => ipcRenderer.invoke('workspace-git-hunks', rootPath, relativePath, options),
    workspaceGitApplyHunk: (rootPath, relativePath, hunkId, action) => ipcRenderer.invoke('workspace-git-apply-hunk', rootPath, relativePath, hunkId, action),
    workspaceSearch: (rootPath, query, options) => ipcRenderer.invoke('workspace-search', rootPath, query, options),
    workspaceReplace: (rootPath, query, replacement, options, targets) => ipcRenderer.invoke('workspace-replace', rootPath, query, replacement, options, targets),
    workspaceSearchFileNames: (rootPath, query, options) => ipcRenderer.invoke('workspace-search-file-names', rootPath, query, options),
    workspaceListFiles: (rootPath) => ipcRenderer.invoke('workspace-list-files', rootPath),
    workspaceGitDiff: (rootPath, relativePath, options) => ipcRenderer.invoke('workspace-git-diff', rootPath, relativePath, options),
    workspaceLocalHistoryList: (rootPath, relativePath) => ipcRenderer.invoke('workspace-local-history-list', rootPath, relativePath),
    workspaceLocalHistoryRead: (rootPath, relativePath, id) => ipcRenderer.invoke('workspace-local-history-read', rootPath, relativePath, id),
    workspaceGitChangedRanges: (rootPath, baseRef) => ipcRenderer.invoke('workspace-git-changed-ranges', rootPath, baseRef),
    workspaceReadBytes: (rootPath, relativePath, offset, length) => ipcRenderer.invoke('workspace-read-bytes', rootPath, relativePath, offset, length),
    workspaceGitStageContent: (rootPath, relativePath, content) => ipcRenderer.invoke('workspace-git-stage-content', rootPath, relativePath, content),
    workspaceGitBlame: (rootPath, relativePath) => ipcRenderer.invoke('workspace-git-blame', rootPath, relativePath),
    workspaceGitShow: (rootPath, relativePath, revision) => ipcRenderer.invoke('workspace-git-show', rootPath, relativePath, revision),
    workspaceWatchStart: (rootPath, options) => ipcRenderer.invoke('workspace-watch-start', rootPath, options),
    workspaceWatchStop: (subscriptionId) => ipcRenderer.invoke('workspace-watch-stop', subscriptionId),
    onWorkspaceFilesChanged: (cb) => {
        const listener = (_event, batch) => cb(batch);
        ipcRenderer.on('workspace-files-changed', listener);
        return () => ipcRenderer.removeListener('workspace-files-changed', listener);
    },
    workspaceLspStatus: (rootPath, language) => ipcRenderer.invoke('workspace-lsp-status', rootPath, language),
    workspaceLspOpen: (rootPath, relativePath, language, content, version) => ipcRenderer.invoke('workspace-lsp-open', rootPath, relativePath, language, content, version),
    workspaceLspChange: (rootPath, relativePath, language, content, version) => ipcRenderer.invoke('workspace-lsp-change', rootPath, relativePath, language, content, version),
    workspaceLspRequest: (rootPath, relativePath, language, method, position, extra) => ipcRenderer.invoke('workspace-lsp-request', rootPath, relativePath, language, method, position, extra),
    workspaceLspSave: (rootPath, relativePath, language) => ipcRenderer.invoke('workspace-lsp-save', rootPath, relativePath, language),
    workspaceLspClose: (rootPath, relativePath, language) => ipcRenderer.invoke('workspace-lsp-close', rootPath, relativePath, language),
    workspaceLspServers: () => ipcRenderer.invoke('workspace-lsp-servers'),
    workspaceLspLog: () => ipcRenderer.invoke('workspace-lsp-log'),
    workspaceLspInstall: (id) => ipcRenderer.invoke('workspace-lsp-install', id),
    workspaceLspUnsubscribe: (rootPath, language) => ipcRenderer.invoke('workspace-lsp-unsubscribe', rootPath, language),
    onGitAskpassRequest: (cb) => {
        const listener = (_event, request) => cb(request);
        ipcRenderer.on('git-askpass-request', listener);
        return () => ipcRenderer.removeListener('git-askpass-request', listener);
    },
    onGitAskpassCancel: (cb) => {
        const listener = (_event, id) => cb(id);
        ipcRenderer.on('git-askpass-cancel', listener);
        return () => ipcRenderer.removeListener('git-askpass-cancel', listener);
    },
    gitAskpassRespond: (id, value) => ipcRenderer.invoke('git-askpass-respond', id, value),
    snippetsLoad: (rootPath) => ipcRenderer.invoke('snippets-load', rootPath),
    notebookExecute: (rootPath, notebookPath, code, python, runId) => ipcRenderer.invoke('notebook-execute', rootPath, notebookPath, code, python, runId),
    notebookComplete: (rootPath, notebookPath, code, cursor, python) => ipcRenderer.invoke('notebook-complete', rootPath, notebookPath, code, cursor, python),
    notebookInterrupt: (rootPath, notebookPath) => ipcRenderer.invoke('notebook-interrupt', rootPath, notebookPath),
    notebookInterpreters: (rootPath) => ipcRenderer.invoke('notebook-interpreters', rootPath),
    onNotebookOutput: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on('notebook-output', listener);
        return () => ipcRenderer.removeListener('notebook-output', listener);
    },
    notebookRestart: (rootPath, notebookPath) => ipcRenderer.invoke('notebook-restart', rootPath, notebookPath),
    tasksDiscover: (rootPath) => ipcRenderer.invoke('tasks-discover', rootPath),
    tasksRun: (rootPath, task) => ipcRenderer.invoke('tasks-run', rootPath, task),
    tasksStop: (runId) => ipcRenderer.invoke('tasks-stop', runId),
    onTaskEvent: (cb) => {
        const listener = (_event, payload) => cb(payload);
        ipcRenderer.on('task-event', listener);
        return () => ipcRenderer.removeListener('task-event', listener);
    },
    debugConfigurations: (rootPath, file) => ipcRenderer.invoke('debug-configurations', rootPath, file),
    debugStart: (rootPath, file, config, breakpoints, exceptionFilters) => ipcRenderer.invoke('debug-start', rootPath, file, config, breakpoints, exceptionFilters),
    debugRequest: (sessionId, command, args) => ipcRenderer.invoke('debug-request', sessionId, command, args),
    debugSetBreakpoints: (sessionId, absolutePath, breakpoints) => ipcRenderer.invoke('debug-set-breakpoints', sessionId, absolutePath, breakpoints),
    debugStop: (sessionId) => ipcRenderer.invoke('debug-stop', sessionId),
    onDebugEvent: (cb) => {
        const listener = (_event, payload) => cb(payload);
        ipcRenderer.on('debug-event', listener);
        return () => ipcRenderer.removeListener('debug-event', listener);
    },
    onWorkspaceSearchBatch: (cb) => {
        const listener = (_event, payload) => cb(payload);
        ipcRenderer.on('workspace-search-batch', listener);
        return () => ipcRenderer.removeListener('workspace-search-batch', listener);
    },
    onWorkspaceLspDiagnostics: (cb) => {
        const listener = (_event, payload) => cb(payload);
        ipcRenderer.on('workspace-lsp-diagnostics', listener);
        return () => ipcRenderer.removeListener('workspace-lsp-diagnostics', listener);
    },
    workspaceTestsDiscover: (rootPath, options) => ipcRenderer.invoke('workspace-tests-discover', rootPath, options),
    workspaceTestsRun: (rootPath, request) => ipcRenderer.invoke('workspace-tests-run', rootPath, request),
    workspaceTestsCancel: (runId) => ipcRenderer.invoke('workspace-tests-cancel', runId),
    onWorkspaceTestEvent: (cb) => {
        const listener = (_event, payload) => cb(payload);
        ipcRenderer.on('workspace-test-event', listener);
        return () => ipcRenderer.removeListener('workspace-test-event', listener);
    },
    readClipboardText: () => ipcRenderer.invoke('clipboard-read-text'),
    getPathForFile: (file) => webUtils.getPathForFile(file),
    writeClipboardText: (text) => ipcRenderer.invoke('clipboard-write-text', text),
    startTerminalSession: (options) => ipcRenderer.invoke('terminal-start', options),
    sendTerminalInput: (paneId, data) => ipcRenderer.invoke('terminal-input', paneId, data),
    executeManagedCommand: (paneId, payload) => ipcRenderer.invoke('terminal-execute-managed', paneId, payload),
    resolveManagedApproval: (paneId, approvalId, decision) => ipcRenderer.invoke('terminal-approval-decision', paneId, approvalId, decision),
    searchManagedHistory: (paneId, query, limit) => ipcRenderer.invoke('terminal-search-history', paneId, query, limit),
    generateManagedSkill: (paneId, query, title) => ipcRenderer.invoke('terminal-generate-skill', paneId, query, title),
    findManagedSymbol: (paneId, workspaceRoot, symbol, limit) => ipcRenderer.invoke('terminal-find-symbol', paneId, workspaceRoot, symbol, limit),
    listSnapshots: (paneId, workspaceId) => ipcRenderer.invoke('terminal-list-snapshots', paneId, workspaceId),
    restoreSnapshot: (paneId, snapshotId) => ipcRenderer.invoke('terminal-restore-snapshot', paneId, snapshotId),
    cloneTerminalSession: (payload) => ipcRenderer.invoke('terminal-clone-session', payload),
    resizeTerminalSession: (paneId, cols, rows) => ipcRenderer.invoke('terminal-resize', paneId, cols, rows),
    stopTerminalSession: (paneId, killSession) => ipcRenderer.invoke('terminal-stop', paneId, killSession),
    listBusyTerminalPanes: () => ipcRenderer.invoke('terminal-busy-panes'),
    dbAppendCommandLog: (entry) => ipcRenderer.invoke('db-append-command-log', entry),
    dbCompleteCommandLog: (id, exitCode, durationMs) => ipcRenderer.invoke('db-complete-command-log', id, exitCode, durationMs),
    dbQueryCommandLog: (opts) => ipcRenderer.invoke('db-query-command-log', opts),
    dbClearCommandLog: () => ipcRenderer.invoke('db-clear-command-log'),
    dbCreateThread: (thread) => ipcRenderer.invoke('db-create-thread', thread),
    dbDeleteThread: (id) => ipcRenderer.invoke('db-delete-thread', id),
    dbListThreads: () => ipcRenderer.invoke('db-list-threads'),
    dbGetThread: (id) => ipcRenderer.invoke('db-get-thread', id),
    dbAddMessage: (message) => ipcRenderer.invoke('db-add-message', message),
    dbExportThread: (threadId, messageId, suggestedName) => ipcRenderer.invoke('db-export-thread', threadId, messageId, suggestedName),
    dbForkThread: (threadId, messageId) => ipcRenderer.invoke('db-fork-thread', threadId, messageId),
    dbDeleteMessage: (threadId, messageId) => ipcRenderer.invoke('db-delete-message', threadId, messageId),
    dbRewindMessages: (threadId, messageIds) => ipcRenderer.invoke('db-rewind-messages', threadId, messageIds),
    dbRestoreMessages: (threadId, messageIds) => ipcRenderer.invoke('db-restore-messages', threadId, messageIds),
    dbListMessages: (threadId, limit) => ipcRenderer.invoke('db-list-messages', threadId, limit),
    dbUpsertTranscriptIndex: (entry) => ipcRenderer.invoke('db-upsert-transcript-index', entry),
    dbListTranscriptIndex: (workspaceId) => ipcRenderer.invoke('db-list-transcript-index', workspaceId),
    dbUpsertSnapshotIndex: (entry) => ipcRenderer.invoke('db-upsert-snapshot-index', entry),
    dbListSnapshotIndex: (workspaceId) => ipcRenderer.invoke('db-list-snapshot-index', workspaceId),
    dbUpsertAgentEvent: (eventRow) => ipcRenderer.invoke('db-upsert-agent-event', eventRow),
    dbListAgentEvents: (opts) => ipcRenderer.invoke('db-list-agent-events', opts),
    dbListDatabaseTables: () => ipcRenderer.invoke('db-list-database-tables'),
    dbQueryDatabaseRows: (opts) => ipcRenderer.invoke('db-query-database-rows', opts),
    dbUpdateDatabaseRows: (tableName, updates) => ipcRenderer.invoke('db-update-database-rows', tableName, updates),
    dbExecuteDatabaseSql: (sql) => ipcRenderer.invoke('db-execute-database-sql', sql),
    dbGetBackend: () => ipcRenderer.invoke('db-get-backend'),
    dbSyncNow: () => ipcRenderer.invoke('db-sync-now'),
    dbQueueSemanticBackfill: (limit) => ipcRenderer.invoke('db-queue-semantic-backfill', limit),
    dbGetSemanticIndexStatus: (opts) => ipcRenderer.invoke('db-get-semantic-index-status', opts),
    onTerminalEvent: (cb) => {
        const listener = (_event, payload) => cb(payload);
        ipcRenderer.on('terminal-event', listener);
        return () => ipcRenderer.removeListener('terminal-event', listener);
    },
    onAppCommand: (cb) => {
        const listener = (_event, command) => cb(command);
        ipcRenderer.on('app-command', listener);
        return () => ipcRenderer.removeListener('app-command', listener);
    },
    setTrayMenu: (menu) => ipcRenderer.send('tray-menu', menu),
    windowMinimize: () => ipcRenderer.invoke('window-minimize'),
    windowMaximize: () => ipcRenderer.invoke('window-maximize'),
    windowClose: () => ipcRenderer.invoke('window-close'),
    windowIsMaximized: () => ipcRenderer.invoke('window-isMaximized'),
    windowMenuLabels: () => ipcRenderer.invoke('window-menu-labels'),
    skillsListDocuments: (skillsRoot) => ipcRenderer.invoke('skills-list-documents', skillsRoot),
    commandsListDocuments: (commandsRoot) => ipcRenderer.invoke('commands-list-documents', commandsRoot),
    skillsSync: (force) => ipcRenderer.invoke('skills-sync', force),
    appUpdateCheck: () => ipcRenderer.invoke('app-update-check'),
    appUpdateInstall: () => ipcRenderer.invoke('app-update-install'),
    appUpdateRestart: () => ipcRenderer.invoke('app-update-restart'),
    appRestartDaemon: () => ipcRenderer.invoke('app-restart-daemon'),
    appSetMenuAccelerators: (overrides) => ipcRenderer.invoke('app-set-menu-accelerators', overrides),
    appSetMenuState: (state) => ipcRenderer.invoke('app-set-menu-state', state),
    themesList: () => ipcRenderer.invoke('themes-list'),
    themesSave: (payload) => ipcRenderer.invoke('themes-save', payload),
    themesDelete: (id) => ipcRenderer.invoke('themes-delete', id),
    themesImport: () => ipcRenderer.invoke('themes-import'),
    themesExport: (id) => ipcRenderer.invoke('themes-export', id),
    themesOpenFolder: () => ipcRenderer.invoke('themes-open-folder'),
    themesOpenCustomCss: () => ipcRenderer.invoke('themes-open-custom-css'),
    themesFetchUrl: (url) => ipcRenderer.invoke('themes-fetch-url', url),
    themesInstallStaged: (token) => ipcRenderer.invoke('themes-install-staged', token),
    themesDiscardStaged: (token) => ipcRenderer.invoke('themes-discard-staged', token),
    themesFetchGallery: (url) => ipcRenderer.invoke('themes-fetch-gallery', url),
    themesRevealCustomCss: () => ipcRenderer.invoke('themes-reveal-custom-css'),
    themesPickBackground: () => ipcRenderer.invoke('themes-pick-background'),
    themesPresetBackgrounds: () => ipcRenderer.invoke('themes-preset-backgrounds'),
    themesWindowAppearance: () => ipcRenderer.invoke('themes-window-appearance'),
    themesSetSeeThrough: (seeThrough) => ipcRenderer.invoke('themes-set-see-through', seeThrough),
    onThemesChanged: (cb) => {
        const listener = () => cb();
        ipcRenderer.on('themes-changed', listener);
        return () => ipcRenderer.removeListener('themes-changed', listener);
    },
    windowMenuItems: (label) => ipcRenderer.invoke('window-menu-items', label),
    windowMenuInvoke: (label, indexPath) => ipcRenderer.invoke('window-menu-invoke', label, indexPath),
    setWindowOpacity: (opacity) => ipcRenderer.invoke('window-set-opacity', opacity),
    screenshotsDefaultDirectory: () => ipcRenderer.invoke('screenshots-default-directory'),
    screenshotsSelectDirectory: (current) => ipcRenderer.invoke('screenshots-select-directory', current),
    saveVisionScreenshot: (payload) => ipcRenderer.invoke('vision-save-screenshot', payload),
    contextMenuAction: (action, payload) => ipcRenderer.invoke('context-menu-action', action, payload),
    writingAssistantGet: () => ipcRenderer.invoke('writing-assistant-get'),
    writingAssistantUpdate: (patch) => ipcRenderer.invoke('writing-assistant-update', patch),
    writingAssistantRegenerateToken: () => ipcRenderer.invoke('writing-assistant-regenerate-token'),
    writingAssistantCheck: (text) => ipcRenderer.invoke('writing-assistant-check', text),
    writingAssistantRewrite: (text, instruction) => ipcRenderer.invoke('writing-assistant-rewrite', text, instruction),
    writingAssistantAddWord: (word) => ipcRenderer.invoke('writing-assistant-add-word', word),
    writingAssistantRecord: (event) => ipcRenderer.invoke('writing-assistant-record', event),
    writingAssistantDatasetStats: () => ipcRenderer.invoke('writing-assistant-dataset-stats'),
    writingAssistantDatasetOpen: () => ipcRenderer.invoke('writing-assistant-dataset-open'),
    writingAssistantDatasetExport: () => ipcRenderer.invoke('writing-assistant-dataset-export'),
    writingAssistantDatasetDelete: () => ipcRenderer.invoke('writing-assistant-dataset-delete'),
    writingAssistantCheckSelection: () => ipcRenderer.invoke('writing-assistant-check-selection'),
    writingAssistantInstallGnomeShortcut: () => ipcRenderer.invoke('writing-assistant-install-gnome-shortcut'),
    writingAssistantInstallLanguageTool: () => ipcRenderer.invoke('writing-assistant-install-languagetool'),
    writingAssistantCancelLanguageToolInstall: () => ipcRenderer.invoke('writing-assistant-cancel-languagetool-install'),
    onWritingAssistantChanged: (cb) => {
        const listener = (_e, snapshot) => cb(snapshot);
        ipcRenderer.on('writing-assistant-changed', listener);
        return () => ipcRenderer.removeListener('writing-assistant-changed', listener);
    },
    yieldZoomKeys: (value) => ipcRenderer.send('zoom-keys-yield', Boolean(value)),
    onContextMenuRequest: (cb) => {
        const listener = (_e, request) => cb(request);
        ipcRenderer.on('context-menu-request', listener);
        return () => ipcRenderer.removeListener('context-menu-request', listener);
    },
    onWindowState: (cb) => {
        ipcRenderer.on('window-state', (_e, state) => cb(state));
        return () => ipcRenderer.removeAllListeners('window-state');
    },
    sendDiscordMessage: (payload) => ipcRenderer.invoke('discord-send-message', payload),

    // WhatsApp link bridge (daemon protocol by default, Electron sidecar via fallback flag)
    whatsappConnect: () => ipcRenderer.invoke('whatsapp-connect'),
    whatsappDisconnect: () => ipcRenderer.invoke('whatsapp-disconnect'),
    whatsappStatus: () => ipcRenderer.invoke('whatsapp-status'),
    whatsappSend: (jid, text) => ipcRenderer.invoke('whatsapp-send', jid, text),
    onWhatsAppQR: (cb) => {
        const listener = (_event, dataUrl) => cb(dataUrl);
        ipcRenderer.on('whatsapp-qr', listener);
        return () => ipcRenderer.removeListener('whatsapp-qr', listener);
    },
    onWhatsAppConnected: (cb) => {
        const listener = (_event, info) => cb(info);
        ipcRenderer.on('whatsapp-connected', listener);
        return () => ipcRenderer.removeListener('whatsapp-connected', listener);
    },
    onWhatsAppDisconnected: (cb) => {
        const listener = (_event, info) => cb(info);
        ipcRenderer.on('whatsapp-disconnected', listener);
        return () => ipcRenderer.removeListener('whatsapp-disconnected', listener);
    },
    onWhatsAppError: (cb) => {
        const listener = (_event, msg) => cb(msg);
        ipcRenderer.on('whatsapp-error', listener);
        return () => ipcRenderer.removeListener('whatsapp-error', listener);
    },
    onWhatsAppMessage: (cb) => {
        const listener = (_event, msg) => cb(msg);
        ipcRenderer.on('whatsapp-message', listener);
        return () => ipcRenderer.removeListener('whatsapp-message', listener);
    },

    // Agent engine (daemon-side)
    agentSendMessage: (threadId, content, sessionId, contextMessages, contentBlocksJson, targetAgentId, workspaceContext) => ipcRenderer.invoke('agent-send-message', threadId, content, sessionId, contextMessages, contentBlocksJson, targetAgentId, workspaceContext),
    agentEnqueuePrompt: (payload) => ipcRenderer.invoke('agent-enqueue-prompt', payload),
    agentListPromptQueue: (threadId) => ipcRenderer.invoke('agent-list-prompt-queue', threadId),
    agentUpdateQueuedPrompt: (payload) => ipcRenderer.invoke('agent-update-queued-prompt', payload),
    agentCancelQueuedPrompt: (payload) => ipcRenderer.invoke('agent-cancel-queued-prompt', payload),
    agentSendQueuedPromptNow: (payload) => ipcRenderer.invoke('agent-send-queued-prompt-now', payload),
    agentSetPromptQueueHold: (payload) => ipcRenderer.invoke('agent-set-prompt-queue-hold', payload),
    agentInternalDelegate: (threadId, targetAgentId, content, sessionId) => ipcRenderer.invoke('agent-internal-delegate', threadId, targetAgentId, content, sessionId),
    agentThreadParticipantCommand: (payload) => ipcRenderer.invoke('agent-thread-participant-command', payload),
    agentHandoffThread: (payload) => ipcRenderer.invoke('agent-handoff-thread', payload),
    agentGetOperationStatus: (id) => ipcRenderer.invoke('agent-get-operation-status', id),
    agentListThreadOperations: (threadId) => ipcRenderer.invoke('agent-list-thread-operations', threadId),
    agentListUiColors: () => ipcRenderer.invoke('agent-list-ui-colors'),
    agentSetUiColor: (kind, key, color) => ipcRenderer.invoke('agent-set-ui-color', kind, key, color),
    agentListUserPinnedThreads: () => ipcRenderer.invoke('agent-list-user-pinned-threads'),
    agentSetThreadUserPinned: (threadId, pinned) => ipcRenderer.invoke('agent-set-thread-user-pinned', threadId, pinned),
    agentGetMemoryFiles: (agentId) => ipcRenderer.invoke('agent-get-memory-files', agentId),
    agentSaveMemoryFile: (agentId, target, content) => ipcRenderer.invoke('agent-save-memory-file', agentId, target, content),
    agentGenerateCommitMessage: (diff, recentSubjects) => ipcRenderer.invoke('agent-generate-commit-message', diff, recentSubjects),
    agentGenerateCodeFix: (request) => ipcRenderer.invoke('agent-generate-code-fix', request),
    agentCodeComplete: (request) => ipcRenderer.invoke('agent-code-complete', request),
    agentListProjectRules: (root, targets) => ipcRenderer.invoke('agent-list-project-rules', root, targets),
    agentCodeIndex: (action, root, query, limit, options) => ipcRenderer.invoke('agent-code-index', action, root, query, limit, options),
    agentCodeSymbols: (root, path, content) => ipcRenderer.invoke('agent-code-symbols', root, path, content),
    agentCancelOperation: (id) => ipcRenderer.invoke('agent-cancel-operation', id),
    agentSendParticipantSuggestion: (payload) => ipcRenderer.invoke('agent-send-participant-suggestion', payload),
    agentDismissParticipantSuggestion: (payload) => ipcRenderer.invoke('agent-dismiss-participant-suggestion', payload),
    agentStopStream: (threadId) => ipcRenderer.invoke('agent-stop-stream', threadId),
    agentRetryStreamNow: (threadId) => ipcRenderer.invoke('agent-retry-stream-now', threadId),
    agentListThreads: (options) => ipcRenderer.invoke('agent-list-threads', options),
    agentGetThread: (threadId, options) => ipcRenderer.invoke('agent-get-thread', threadId, options),
    agentPinThreadMessageForCompaction: (threadId, messageId) => ipcRenderer.invoke('agent-pin-thread-message-for-compaction', threadId, messageId),
    agentUnpinThreadMessageForCompaction: (threadId, messageId) => ipcRenderer.invoke('agent-unpin-thread-message-for-compaction', threadId, messageId),
    agentMessageFeedback: (threadId, messageId, reaction, absoluteMessageIndex) => ipcRenderer.invoke('agent-message-feedback', threadId, messageId, reaction, absoluteMessageIndex),
    agentGetThreadExecutionProfile: (threadId) => ipcRenderer.invoke('agent-get-thread-execution-profile', threadId),
    agentSetThreadExecutionProfile: (threadId, profile) => ipcRenderer.invoke('agent-set-thread-execution-profile', threadId, profile),
    agentForceCompact: (threadId) => ipcRenderer.invoke('agent-force-compact', threadId),
    agentDeleteThread: (threadId) => ipcRenderer.invoke('agent-delete-thread', threadId),
    agentRenameThread: (threadId, title) => ipcRenderer.invoke('agent-rename-thread', threadId, title),
    agentReadImageFile: (filePath) => ipcRenderer.invoke('agent-read-image-file', filePath),
    agentReadAudioFile: (filePath) => ipcRenderer.invoke('agent-read-audio-file', filePath),
    agentAddTask: (payload) => ipcRenderer.invoke('agent-add-task', payload),
    agentCancelTask: (taskId) => ipcRenderer.invoke('agent-cancel-task', taskId),
    agentListTasks: () => ipcRenderer.invoke('agent-list-tasks'),
    agentListTasksFiltered: (filter) => ipcRenderer.invoke('agent-list-tasks-filtered', filter),
    agentListRuns: (parentThreadId) => ipcRenderer.invoke('agent-list-runs', parentThreadId),
    agentGetRun: (runId) => ipcRenderer.invoke('agent-get-run', runId),
    agentListTodos: () => ipcRenderer.invoke('agent-list-todos'),
    agentGetTodos: (threadId) => ipcRenderer.invoke('agent-get-todos', threadId),
    agentGetWorkContext: (threadId) => ipcRenderer.invoke('agent-get-work-context', threadId),
    agentGetFileOperationSnapshot: (operationId) => ipcRenderer.invoke('agent-get-file-operation-snapshot', operationId),
    agentGetFileOperationBefore: (operationId, filePath) => ipcRenderer.invoke('agent-get-file-operation-before', operationId, filePath),
    agentRevertFileOperation: (operationId) => ipcRenderer.invoke('agent-revert-file-operation', operationId),
    agentGetThreadWorkspaceContext: (threadId) => ipcRenderer.invoke('agent-get-thread-workspace-context', threadId),
    agentSetThreadWorkspaceContext: (threadId, context) => ipcRenderer.invoke('agent-set-thread-workspace-context', threadId, context),
    agentSpawnSubagent: (threadId, request) => ipcRenderer.invoke('agent-spawn-subagent', threadId, request),
    agentGetGitDiff: (repoPath, filePath) => ipcRenderer.invoke('agent-get-git-diff', repoPath, filePath),
    agentGetFilePreview: (filePath, maxBytes) => ipcRenderer.invoke('agent-get-file-preview', filePath, maxBytes),
    agentDataQuery: (request) => ipcRenderer.invoke('agent-data-query', request),
    agentDataExport: (request, suggestedName) => ipcRenderer.invoke('agent-data-export', request, suggestedName),
    agentStartGoalRun: (payload) => ipcRenderer.invoke('agent-start-goal-run', payload),
    agentListGoalRuns: () => ipcRenderer.invoke('agent-list-goal-runs'),
    agentGetGoalRun: (goalRunId) => ipcRenderer.invoke('agent-get-goal-run', goalRunId),
    agentControlGoalRun: (goalRunId, action, stepIndex, payloadJson) => ipcRenderer.invoke('agent-control-goal-run', goalRunId, action, stepIndex, payloadJson),
    agentListWorkspaceSettings: () => ipcRenderer.invoke('agent-list-workspace-settings'),
    agentGetWorkspaceSettings: (workspaceId) => ipcRenderer.invoke('agent-get-workspace-settings', workspaceId),
    agentSetWorkspaceOperator: (workspaceId, operator) => ipcRenderer.invoke('agent-set-workspace-operator', workspaceId, operator),
    agentSetWorkspaceRepoMonitor: (workspaceId, payload) => ipcRenderer.invoke('agent-set-workspace-repo-monitor', workspaceId, payload),
    agentListWorkspaceTasks: (workspaceId, includeDeleted) => ipcRenderer.invoke('agent-list-workspace-tasks', workspaceId, includeDeleted),
    agentCreateWorkspaceTask: (request) => ipcRenderer.invoke('agent-create-workspace-task', request),
    agentUpdateWorkspaceTask: (taskId, update) => ipcRenderer.invoke('agent-update-workspace-task', taskId, update),
    agentMoveWorkspaceTask: (request) => ipcRenderer.invoke('agent-move-workspace-task', request),
    agentRunWorkspaceTask: (taskId) => ipcRenderer.invoke('agent-run-workspace-task', taskId),
    agentPauseWorkspaceTask: (taskId) => ipcRenderer.invoke('agent-pause-workspace-task', taskId),
    agentStopWorkspaceTask: (taskId) => ipcRenderer.invoke('agent-stop-workspace-task', taskId),
    agentDeleteWorkspaceTask: (taskId) => ipcRenderer.invoke('agent-delete-workspace-task', taskId),
    agentListWorkspaceNotices: (workspaceId, taskId) => ipcRenderer.invoke('agent-list-workspace-notices', workspaceId, taskId),
    agentExplainAction: (actionId, stepIndex) => ipcRenderer.invoke('agent-explain-action', actionId, stepIndex),
    agentStartDivergentSession: (payload) => ipcRenderer.invoke('agent-start-divergent-session', payload),
    agentGetDivergentSession: (sessionId) => ipcRenderer.invoke('agent-get-divergent-session', sessionId),
    agentGetConfig: () => ipcRenderer.invoke('agent-get-config'),
    agentGetMlflowTracingStatus: () => ipcRenderer.invoke('agent-get-mlflow-tracing-status'),
    agentTestMlflowTracingConnection: () => ipcRenderer.invoke('agent-test-mlflow-tracing-connection'),
    agentSendMlflowTracingTestTrace: () => ipcRenderer.invoke('agent-send-mlflow-tracing-test-trace'),
    agentListMlflowTracingHeaders: () => ipcRenderer.invoke('agent-list-mlflow-tracing-headers'),
    agentSetMlflowTracingHeader: (name, value) => ipcRenderer.invoke('agent-set-mlflow-tracing-header', name, value),
    agentDeleteMlflowTracingHeader: (name) => ipcRenderer.invoke('agent-delete-mlflow-tracing-header', name),
    agentExternalRuntimeMigrationStatus: () => ipcRenderer.invoke('agent-external-runtime-migration-status'),
    agentExternalRuntimeMigrationPreview: (runtime, configPath) => ipcRenderer.invoke('agent-external-runtime-migration-preview', runtime, configPath),
    agentExternalRuntimeMigrationApply: (runtime, configPath, conflictPolicy) => ipcRenderer.invoke('agent-external-runtime-migration-apply', runtime, configPath, conflictPolicy),
    agentExternalRuntimeMigrationReport: (runtime, limit) => ipcRenderer.invoke('agent-external-runtime-migration-report', runtime, limit),
    agentExternalRuntimeMigrationShadowRun: (runtime) => ipcRenderer.invoke('agent-external-runtime-migration-shadow-run', runtime),
    agentGetStatus: () => ipcRenderer.invoke('agent-get-status'),
    agentGetStatistics: (window, sessionLimit, sessionOffset, sessionsOnly) => ipcRenderer.invoke('agent-get-statistics', window, sessionLimit, sessionOffset, sessionsOnly),
    agentInspectPrompt: (agentId) => ipcRenderer.invoke('agent-inspect-prompt', agentId),
    agentQueryAudits: (actionTypes, since, limit) => ipcRenderer.invoke('agent-query-audits', actionTypes, since, limit),
    agentGetProvenanceReport: (limit) => ipcRenderer.invoke('agent-get-provenance-report', limit),
    agentGetMemoryProvenanceReport: (target, limit) => ipcRenderer.invoke('agent-get-memory-provenance-report', target, limit),
    agentConfirmMemoryProvenanceEntry: (entryId) => ipcRenderer.invoke('agent-confirm-memory-provenance-entry', entryId),
    agentRetractMemoryProvenanceEntry: (entryId) => ipcRenderer.invoke('agent-retract-memory-provenance-entry', entryId),
    agentGetCollaborationSessions: (parentTaskId) => ipcRenderer.invoke('agent-get-collaboration-sessions', parentTaskId),
    agentVoteOnCollaborationDisagreement: (parentTaskId, disagreementId, taskId, position, confidence) => ipcRenderer.invoke('agent-vote-on-collaboration-disagreement', parentTaskId, disagreementId, taskId, position, confidence),
    agentListGeneratedTools: () => ipcRenderer.invoke('agent-list-generated-tools'),
    agentRunGeneratedTool: (toolName, argsJson) => ipcRenderer.invoke('agent-run-generated-tool', toolName, argsJson),
    agentSpeechToText: (base64Audio, mimeType, options) => ipcRenderer.invoke('agent-speech-to-text', base64Audio, mimeType, options),
    agentTextToSpeech: (text, voice, options) => ipcRenderer.invoke('agent-text-to-speech', text, voice, options),
    agentRealtimeClientSecret: (options) => ipcRenderer.invoke('agent-realtime-client-secret', options),
    agentListExternalSessions: (source) => ipcRenderer.invoke('agent-list-external-sessions', source),
    agentImportExternalSessions: (source, agentId, sessionIds) => ipcRenderer.invoke('agent-import-external-sessions', source, agentId, sessionIds),
    agentRefreshAntigravityThread: (threadId, mode) => ipcRenderer.invoke('agent-refresh-antigravity-thread', threadId, mode),
    agentGenerateImage: (prompt, options) => ipcRenderer.invoke('agent-generate-image', prompt, options),
    agentGenerateVideo: (prompt, options) => ipcRenderer.invoke('agent-generate-video', prompt, options),
    agentGenerateMusic: (prompt, options) => ipcRenderer.invoke('agent-generate-music', prompt, options),
    agentActivateGeneratedTool: (toolName) => ipcRenderer.invoke('agent-activate-generated-tool', toolName),
    agentPromoteGeneratedTool: (toolName) => ipcRenderer.invoke('agent-promote-generated-tool', toolName),
    agentRetireGeneratedTool: (toolName) => ipcRenderer.invoke('agent-retire-generated-tool', toolName),
    agentGetOperatorModel: () => ipcRenderer.invoke('agent-get-operator-model'),
    agentResetOperatorModel: () => ipcRenderer.invoke('agent-reset-operator-model'),
    agentSetConfigItem: (keyPath, value) => ipcRenderer.invoke('agent-set-config-item', keyPath, value),
    agentSetProviderModel: (providerId, model) => ipcRenderer.invoke('agent-set-provider-model', providerId, model),
    agentSetTargetAgentProviderModel: (targetAgentId, providerId, model) => ipcRenderer.invoke('agent-set-target-agent-provider-model', targetAgentId, providerId, model),
    agentSetTargetAgentReasoningEffort: (targetAgentId, reasoningEffort) => ipcRenderer.invoke('agent-set-target-agent-reasoning-effort', targetAgentId, reasoningEffort),
    agentSetTargetAgentContextWindow: (targetAgentId, contextWindowTokens) => ipcRenderer.invoke('agent-set-target-agent-context-window', targetAgentId, contextWindowTokens),
    agentSetTierOverride: (tier) => ipcRenderer.invoke('agent-set-tier-override', tier),
    gatewayGetConfig: () => ipcRenderer.invoke('gateway:get-config'),
    gatewaySetConfig: (patch) => ipcRenderer.invoke('gateway:set-config', patch),
    openAICodexAuthStatus: (options) => ipcRenderer.invoke('openai-codex-auth-status', options),
    openAICodexAuthLogin: () => ipcRenderer.invoke('openai-codex-auth-login'),
    openAICodexAuthLogout: () => ipcRenderer.invoke('openai-codex-auth-logout'),
    agentHeartbeatGetItems: () => ipcRenderer.invoke('agent-heartbeat-get-items'),
    agentHeartbeatSetItems: (items) => ipcRenderer.invoke('agent-heartbeat-set-items', items),
    agentResolveTaskApproval: (approvalId, decision) => ipcRenderer.invoke('agent-resolve-task-approval', approvalId, decision),
    agentFetchModels: (providerId, baseUrl, apiKey, outputModalities) => ipcRenderer.invoke('agent-fetch-models', providerId, baseUrl, apiKey, outputModalities),
    agentGetProviderAuthStates: () => ipcRenderer.invoke('agent-get-provider-auth-states'),
    agentGetProviderCatalog: () => ipcRenderer.invoke('agent-get-provider-catalog'),
    agentLoginProvider: (providerId, apiKey, baseUrl) => ipcRenderer.invoke('agent-login-provider', providerId, apiKey, baseUrl),
    agentLogoutProvider: (providerId) => ipcRenderer.invoke('agent-logout-provider', providerId),
    agentValidateProvider: (providerId, baseUrl, apiKey, authSource) => ipcRenderer.invoke('agent-validate-provider', providerId, baseUrl, apiKey, authSource),
    agentSetSubAgent: (subAgentJson) => ipcRenderer.invoke('agent-set-sub-agent', subAgentJson),
    agentRemoveSubAgent: (subAgentId) => ipcRenderer.invoke('agent-remove-sub-agent', subAgentId),
    agentListSubAgents: () => ipcRenderer.invoke('agent-list-sub-agents'),
    agentListGatewayChats: () => ipcRenderer.invoke('agent-list-gateway-chats'),
    agentSearchThreads: (query, limit) => ipcRenderer.invoke('agent-search-threads', query, limit),
    agentLinkThreadToGatewayChat: (threadId, channelKey) => ipcRenderer.invoke('agent-link-thread-to-gateway-chat', threadId, channelKey),
    agentGetConciergeConfig: () => ipcRenderer.invoke('agent-get-concierge-config'),
    agentSetConciergeConfig: (config) => ipcRenderer.invoke('agent-set-concierge-config', config),
    agentDismissConciergeWelcome: () => ipcRenderer.invoke('agent-dismiss-concierge-welcome'),
    agentStopComputerControl: () => ipcRenderer.invoke('agent-stop-computer-control'),
    agentRequestConciergeWelcome: () => ipcRenderer.invoke('agent-request-concierge-welcome'),
    dismissAuditEntry: (entryId) => ipcRenderer.invoke('dismiss-audit-entry', entryId),
    agentStartOperatorProfileSession: (kind) => ipcRenderer.invoke('agent-start-operator-profile-session', kind),
    agentNextOperatorProfileQuestion: (sessionId) => ipcRenderer.invoke('agent-next-operator-profile-question', sessionId),
    agentSubmitOperatorProfileAnswer: (sessionId, questionId, answerJson) => ipcRenderer.invoke('agent-submit-operator-profile-answer', sessionId, questionId, answerJson),
    agentSkipOperatorProfileQuestion: (sessionId, questionId, reason) => ipcRenderer.invoke('agent-skip-operator-profile-question', sessionId, questionId, reason),
    agentDeferOperatorProfileQuestion: (sessionId, questionId, deferUntilUnixMs) => ipcRenderer.invoke('agent-defer-operator-profile-question', sessionId, questionId, deferUntilUnixMs),
    agentGetOperatorProfileSummary: () => ipcRenderer.invoke('agent-get-operator-profile-summary'),
    agentSetOperatorProfileConsent: (consentKey, granted) => ipcRenderer.invoke('agent-set-operator-profile-consent', consentKey, granted),
    agentAnswerQuestion: (questionId, answer) => ipcRenderer.invoke('agent-answer-question', questionId, answer),
    agentBrowserResult: (requestId, ok, resultJson) => ipcRenderer.invoke('agent-browser-result', requestId, ok, resultJson),
    onAgentEvent: (cb) => {
        const listener = (_event, data) => cb(data);
        ipcRenderer.on('agent-event', listener);
        return () => ipcRenderer.removeListener('agent-event', listener);
    },
};

contextBridge.exposeInMainWorld('zorai', bridgeApi);
