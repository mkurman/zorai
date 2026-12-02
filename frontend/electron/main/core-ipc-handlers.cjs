const { execFile } = require('child_process');
const { listSkillDocuments } = require('./skill-documents.cjs');
const { listCommandDocuments } = require('./command-documents.cjs');
const { loadSnippets } = require('./snippet-loader.cjs');
const { getZoraiDataDir } = require('./app-data.cjs');
const path = require('path');

function registerCoreIpcHandlers(ipcMain, options) {
    const {
        app,
        BrowserWindow,
        Menu,
        checkDaemonRunning,
        checkMcpHealth,
        checkSetupPrereqs,
        codingAgentsDiscover,
        copyFsPath,
        createFsDirectory,
        deleteDataPath,
        deleteFsPath,
        dialog,
        discordSendMessage,
        ensureZoraiDataDir,
        getAvailableShells,
        getCliPath,
        getDaemonPath,
        getFsPathInfo,
        getPlatform,
        getSocketPath,
        getSystemFonts,
        getSystemMonitorSnapshot,
        gitDiff,
        gitStatus,
        listDataDir,
        listFsDir,
        loadInstalledPlugins,
        moveFsPath,
        openDataPath,
        openExternalPath,
        openExternalRelativePath,
        pluginHandlers,
        readFsText,
        readJsonFile,
        readTextFile,
        revealDataPath,
        revealFsPath,
        saveVisionScreenshot,
        setWindowOpacity,
        defaultScreenshotDirectory,
        runContextMenuAction,
        spawnDaemon,
        terminalBridgeRuntime,
        writeFsText,
        writeJsonFile,
        writeTextFile,
        windowState,
        workspaceService,
        startWorkspaceWatch,
        stopWorkspaceWatch,
        lspRuntime,
        testRuntime,
        localHistory,
        workspaceSearchStreams,
        dapRuntime,
        taskRuntime,
        notebookKernels,
    } = options;

    ipcMain.handle('getSocketPath', getSocketPath);
    ipcMain.handle('checkDaemon', () => checkDaemonRunning());
    ipcMain.handle('spawnDaemon', () => spawnDaemon());
    ipcMain.handle('getSystemFonts', () => getSystemFonts());
    ipcMain.handle('getAvailableShells', () => getAvailableShells());
    ipcMain.handle('system-monitor-snapshot', (_event, runtimeOptions) => getSystemMonitorSnapshot(runtimeOptions));
    ipcMain.handle('getDaemonPath', () => getDaemonPath());
    ipcMain.handle('getPlatform', () => getPlatform());
    ipcMain.handle('setup-check-prereqs', (event, profile) => checkSetupPrereqs(event, profile));
    ipcMain.handle('coding-agents-discover', codingAgentsDiscover);
    ipcMain.handle('ai-training-discover', (_event, workspacePath) => options.aiTrainingDiscover(workspacePath));
    ipcMain.handle('plugin-list-installed', () => pluginHandlers.listInstalled());
    ipcMain.handle('plugin-load-installed', () => loadInstalledPlugins());
    ipcMain.handle('plugin-daemon-list', pluginHandlers.listDaemon);
    ipcMain.handle('plugin-list-commands', pluginHandlers.listCommands);
    ipcMain.handle('plugin-daemon-get', pluginHandlers.getDaemon);
    ipcMain.handle('plugin-daemon-enable', pluginHandlers.enableDaemon);
    ipcMain.handle('plugin-daemon-disable', pluginHandlers.disableDaemon);
    ipcMain.handle('plugin-daemon-install', pluginHandlers.installDaemon);
    ipcMain.handle('plugin-daemon-uninstall', pluginHandlers.uninstallDaemon);
    ipcMain.handle('plugin-get-settings', pluginHandlers.getSettings);
    ipcMain.handle('plugin-update-settings', pluginHandlers.updateSettings);
    ipcMain.handle('plugin-test-connection', pluginHandlers.testConnection);
    ipcMain.handle('plugin-oauth-start', pluginHandlers.startOAuth);
    ipcMain.handle('diagnostics-check-lsp', options.checkLspHealth);
    ipcMain.handle('diagnostics-check-mcp', checkMcpHealth);
    ipcMain.handle('persistence-get-data-dir', () => ensureZoraiDataDir());
    ipcMain.handle('persistence-read-json', (_event, relativePath) => readJsonFile(relativePath));
    ipcMain.handle('persistence-write-json', (_event, relativePath, data) => writeJsonFile(relativePath, data));
    ipcMain.handle('persistence-read-text', (_event, relativePath) => readTextFile(relativePath));
    ipcMain.handle('persistence-write-text', (_event, relativePath, content) => writeTextFile(relativePath, content));
    ipcMain.handle('persistence-delete-path', (_event, relativePath) => deleteDataPath(relativePath));
    ipcMain.handle('persistence-list-dir', (_event, relativeDir) => listDataDir(relativeDir));
    ipcMain.handle('persistence-open-path', (_event, relativePath) => openExternalRelativePath(relativePath));
    ipcMain.handle('persistence-reveal-path', (_event, relativePath) => revealDataPath(relativePath));
    ipcMain.handle('fs-list-dir', (_event, targetDir) => listFsDir(targetDir));
    ipcMain.handle('fs-copy-path', (_event, sourcePath, destinationPath) => copyFsPath(sourcePath, destinationPath));
    ipcMain.handle('fs-move-path', (_event, sourcePath, destinationPath) => moveFsPath(sourcePath, destinationPath));
    ipcMain.handle('fs-delete-path', (_event, targetPath) => deleteFsPath(targetPath));
    ipcMain.handle('fs-mkdir', (_event, targetDirPath) => createFsDirectory(targetDirPath));
    ipcMain.handle('fs-open-path', (_event, targetPath) => openExternalPath(targetPath));
    ipcMain.handle('fs-reveal-path', (_event, targetPath) => revealFsPath(targetPath));
    ipcMain.handle('fs-read-text', (_event, targetPath) => readFsText(targetPath));
    ipcMain.handle('fs-write-text', (_event, targetPath, content) => writeFsText(targetPath, content));
    ipcMain.handle('fs-path-info', (_event, targetPath) => getFsPathInfo(targetPath));
    ipcMain.handle('git-status', (_event, targetPath) => gitStatus(targetPath));
    ipcMain.handle('git-diff', (_event, targetPath, filePath) => gitDiff(targetPath, filePath));
    ipcMain.handle('workspace-open', (_event, rootPath) => workspaceService.openWorkspace(rootPath));
    ipcMain.handle('workspace-select-folder', async () => {
        const selection = await dialog.showOpenDialog({
            title: 'Open Folder',
            properties: ['openDirectory'],
        });
        if (!selection || selection.canceled !== false || !Array.isArray(selection.filePaths) || selection.filePaths.length === 0) {
            return { canceled: true, root: null };
        }
        const validated = await workspaceService.openWorkspace(selection.filePaths[0]);
        return { canceled: false, root: validated };
    });
    ipcMain.handle('workspace-select-file', async () => {
        const selection = await dialog.showOpenDialog({
            title: 'Open File',
            properties: ['openFile'],
        });
        if (!selection || selection.canceled !== false || !Array.isArray(selection.filePaths) || selection.filePaths.length === 0) {
            return { canceled: true, path: null };
        }
        return { canceled: false, path: selection.filePaths[0] };
    });
    ipcMain.handle('workspace-list-directory', (_event, rootPath, relativePath, runtimeOptions) => workspaceService.listWorkspaceDirectory(rootPath, relativePath, runtimeOptions));
    ipcMain.handle('workspace-stat-file', (_event, rootPath, relativePath) => workspaceService.statWorkspaceFile(rootPath, relativePath));
    ipcMain.handle('workspace-read-file', (_event, rootPath, relativePath, runtimeOptions) => workspaceService.readWorkspaceFile(rootPath, relativePath, runtimeOptions));
    ipcMain.handle('workspace-read-optional-file', async (_event, rootPath, relativePath, runtimeOptions) => {
        try {
            return await workspaceService.readWorkspaceFile(rootPath, relativePath, runtimeOptions);
        } catch (error) {
            if (error?.code === 'WORKSPACE_PATH_NOT_FOUND') return null;
            throw error;
        }
    });
    ipcMain.handle('workspace-write-file', async (_event, rootPath, relativePath, content, expectedHash) => {
        const saved = await workspaceService.writeWorkspaceFile(rootPath, relativePath, content, expectedHash);
        void localHistory?.record(saved?.root ?? rootPath, saved?.path ?? relativePath, saved?.content ?? content).catch(() => null);
        return saved;
    });
    ipcMain.handle('workspace-local-history-list', (_event, rootPath, relativePath) => localHistory?.list(rootPath, relativePath) ?? []);
    ipcMain.handle('workspace-local-history-read', (_event, rootPath, relativePath, id) => localHistory?.read(rootPath, relativePath, id) ?? '');
    ipcMain.handle('workspace-create-directory', (_event, rootPath, relativePath) => workspaceService.createWorkspaceDirectory(rootPath, relativePath));
    ipcMain.handle('workspace-rename-path', (_event, rootPath, fromPath, toPath) => workspaceService.renameWorkspacePath(rootPath, fromPath, toPath));
    ipcMain.handle('workspace-delete-path', (_event, rootPath, relativePath, runtimeOptions) => workspaceService.deleteWorkspacePath(rootPath, relativePath, runtimeOptions));
    ipcMain.handle('workspace-git-status', (_event, rootPath) => workspaceService.workspaceGitStatus(rootPath));
    ipcMain.handle('workspace-git-overview', (_event, rootPath) => workspaceService.workspaceGitOverview(rootPath));
    ipcMain.handle('workspace-git-commit', (_event, rootPath, message) => workspaceService.workspaceGitCommit(rootPath, message));
    ipcMain.handle('workspace-git-history', (_event, rootPath, runtimeOptions) => workspaceService.workspaceGitHistory(rootPath, runtimeOptions));
    ipcMain.handle('workspace-git-commit-detail', (_event, rootPath, commitHash) => workspaceService.workspaceGitCommitDetail(rootPath, commitHash));
    ipcMain.handle('workspace-git-conflicts', (_event, rootPath) => workspaceService.workspaceGitConflicts(rootPath));
    ipcMain.handle('workspace-git-list-worktrees', (_event, rootPath) => workspaceService.workspaceGitListWorktrees(rootPath));
    ipcMain.handle('workspace-git-create-worktree', (_event, rootPath, runtimeOptions) => workspaceService.workspaceGitCreateWorktree(rootPath, runtimeOptions));
    ipcMain.handle('workspace-git-remove-worktree', (_event, rootPath, worktreePath) => workspaceService.workspaceGitRemoveWorktree(rootPath, worktreePath));
    ipcMain.handle('workspace-git-review-worktree', (_event, rootPath, worktreePath) => workspaceService.workspaceGitReviewWorktree(rootPath, worktreePath));
    ipcMain.handle('workspace-git-integrate-worktree', (_event, rootPath, worktreePath, commitHashes) => workspaceService.workspaceGitIntegrateWorktree(rootPath, worktreePath, commitHashes));
    ipcMain.handle('workspace-git-stage', (_event, rootPath, relativePath) => workspaceService.workspaceGitStage(rootPath, relativePath));
    ipcMain.handle('workspace-git-stage-many', (_event, rootPath, relativePaths) => workspaceService.workspaceGitStageMany(rootPath, relativePaths));
    ipcMain.handle('workspace-git-unstage', (_event, rootPath, relativePath) => workspaceService.workspaceGitUnstage(rootPath, relativePath));
    ipcMain.handle('workspace-git-unstage-many', (_event, rootPath, relativePaths) => workspaceService.workspaceGitUnstageMany(rootPath, relativePaths));
    ipcMain.handle('workspace-git-branches', (_event, rootPath) => workspaceService.workspaceGitBranches(rootPath));
    ipcMain.handle('workspace-git-checkout', (_event, rootPath, branch) => workspaceService.workspaceGitCheckout(rootPath, branch));
    ipcMain.handle('workspace-git-remote', (_event, rootPath, action) => workspaceService.workspaceGitRemote(rootPath, action));
    ipcMain.handle('workspace-git-action', (_event, rootPath, action, params) => workspaceService.workspaceGitAction(rootPath, action, params));
    ipcMain.handle('workspace-git-list', (_event, rootPath, kind) => workspaceService.workspaceGitList(rootPath, kind));
    ipcMain.handle('workspace-git-clone', (_event, url, parentDir, folderName) => workspaceService.workspaceGitClone(url, parentDir, folderName));
    ipcMain.handle('workspace-git-output', () => workspaceService.workspaceGitOutput());
    ipcMain.handle('workspace-git-discard', (_event, rootPath, relativePath) => workspaceService.workspaceGitDiscard(rootPath, relativePath));
    ipcMain.handle('workspace-git-hunks', (_event, rootPath, relativePath, runtimeOptions) => workspaceService.workspaceGitHunks(rootPath, relativePath, runtimeOptions));
    ipcMain.handle('workspace-git-apply-hunk', (_event, rootPath, relativePath, hunkId, action) => workspaceService.workspaceGitApplyHunk(rootPath, relativePath, hunkId, action));
    ipcMain.handle('workspace-search', async (event, rootPath, query, runtimeOptions) => {
        const streamId = typeof runtimeOptions?.streamId === 'string' ? runtimeOptions.streamId : null;
        if (streamId) workspaceSearchStreams?.set(streamId, event.sender);
        try {
            return await workspaceService.searchWorkspace(rootPath, query, runtimeOptions);
        } finally {
            if (streamId) workspaceSearchStreams?.delete(streamId);
        }
    });
    ipcMain.handle('workspace-replace', (_event, rootPath, query, replacement, runtimeOptions, targets) => workspaceService.replaceInWorkspace(rootPath, query, replacement, runtimeOptions, targets));
    ipcMain.handle('workspace-list-files', (_event, rootPath) => workspaceService.listWorkspaceFiles(rootPath));
    ipcMain.handle('workspace-search-file-names', (_event, rootPath, query, runtimeOptions) => workspaceService.searchWorkspaceFileNames(rootPath, query, runtimeOptions));
    ipcMain.handle('workspace-git-diff', (_event, rootPath, relativePath, runtimeOptions) => workspaceService.workspaceGitDiff(rootPath, relativePath, runtimeOptions));
    ipcMain.handle('workspace-git-changed-ranges', (_event, rootPath, baseRef) => workspaceService.workspaceGitChangedRanges(rootPath, baseRef));
    ipcMain.handle('workspace-read-bytes', (_event, rootPath, relativePath, offset, length) => workspaceService.readWorkspaceBytes(rootPath, relativePath, offset, length));
    ipcMain.handle('workspace-git-stage-content', (_event, rootPath, relativePath, content) => workspaceService.workspaceGitStageContent(rootPath, relativePath, content));
    ipcMain.handle('workspace-git-blame', (_event, rootPath, relativePath) => workspaceService.workspaceGitBlame(rootPath, relativePath));
    ipcMain.handle('workspace-git-show', (_event, rootPath, relativePath, revision) => workspaceService.workspaceGitShow(rootPath, relativePath, revision));
    ipcMain.handle('workspace-watch-start', (event, rootPath, runtimeOptions) => startWorkspaceWatch(event.sender, rootPath, runtimeOptions));
    ipcMain.handle('workspace-watch-stop', (_event, subscriptionId) => stopWorkspaceWatch(subscriptionId));
    ipcMain.handle('snippets-load', (_event, rootPath) => loadSnippets(rootPath || null, path.join(getZoraiDataDir(), 'snippets')));
    ipcMain.handle('notebook-execute', (event, rootPath, notebookPath, code, python, runId) => notebookKernels.execute(rootPath, notebookPath, code, {
        python,
        onOutput: (output) => { if (!event.sender.isDestroyed()) event.sender.send('notebook-output', { runId, output }); },
    }));
    ipcMain.handle('notebook-complete', (_event, rootPath, notebookPath, code, cursor, python) => notebookKernels.complete(rootPath, notebookPath, code, cursor, python));
    ipcMain.handle('notebook-interrupt', (_event, rootPath, notebookPath) => notebookKernels.interrupt(rootPath, notebookPath));
    ipcMain.handle('notebook-interpreters', (_event, rootPath) => notebookKernels.interpreters(rootPath));
    ipcMain.handle('notebook-restart', (_event, rootPath, notebookPath) => notebookKernels.restart(rootPath, notebookPath));
    ipcMain.handle('tasks-discover', (_event, rootPath) => taskRuntime.discover(rootPath));
    ipcMain.handle('tasks-run', (event, rootPath, task) => taskRuntime.run(event.sender, rootPath, task));
    ipcMain.handle('tasks-stop', (_event, runId) => taskRuntime.stop(runId));
    ipcMain.handle('debug-configurations', (_event, rootPath, file) => dapRuntime.configurations(rootPath, file));
    ipcMain.handle('debug-start', (event, rootPath, file, config, breakpoints, exceptionFilters) => dapRuntime.start(event.sender, rootPath, file, config, breakpoints, exceptionFilters));
    ipcMain.handle('debug-request', (_event, sessionId, command, args) => dapRuntime.request(sessionId, command, args));
    ipcMain.handle('debug-set-breakpoints', (_event, sessionId, absolutePath, breakpoints) => dapRuntime.setBreakpoints(sessionId, absolutePath, breakpoints));
    ipcMain.handle('debug-stop', (_event, sessionId) => dapRuntime.stop(sessionId));
    ipcMain.handle('workspace-lsp-status', (_event, rootPath, language) => lspRuntime.status(rootPath, language));
    ipcMain.handle('workspace-lsp-open', (event, rootPath, relativePath, language, content, version) => lspRuntime.open(event.sender, rootPath, relativePath, language, content, version));
    ipcMain.handle('workspace-lsp-change', (event, rootPath, relativePath, language, content, version) => lspRuntime.change(event.sender, rootPath, relativePath, language, content, version));
    ipcMain.handle('workspace-lsp-request', (event, rootPath, relativePath, language, method, position, extra) => lspRuntime.request(event.sender, rootPath, relativePath, language, method, position, extra));
    ipcMain.handle('workspace-lsp-save', (_event, rootPath, relativePath, language) => lspRuntime.save(rootPath, relativePath, language));
    ipcMain.handle('workspace-lsp-close', (_event, rootPath, relativePath, language) => lspRuntime.close(rootPath, relativePath, language));
    ipcMain.handle('workspace-lsp-servers', () => lspRuntime.servers());
    ipcMain.handle('workspace-lsp-log', () => lspRuntime.logs());
    ipcMain.handle('workspace-lsp-install', (_event, id) => lspRuntime.install(id));
    ipcMain.handle('workspace-lsp-unsubscribe', (event, rootPath, language) => lspRuntime.unsubscribe(event.sender, rootPath, language));
    ipcMain.handle('workspace-tests-discover', (_event, rootPath, runtimeOptions) => testRuntime.discover(rootPath, runtimeOptions));
    ipcMain.handle('workspace-tests-run', (event, rootPath, request) => testRuntime.run(event.sender, rootPath, request));
    ipcMain.handle('workspace-tests-cancel', (_event, runId) => testRuntime.cancel(runId));
    ipcMain.handle('clipboard-read-text', () => options.clipboard.readText());
    ipcMain.handle('clipboard-write-text', (_event, text) => { options.clipboard.writeText(typeof text === 'string' ? text : ''); return true; });
    ipcMain.handle('terminal-start', terminalBridgeRuntime.startTerminalBridge);
    ipcMain.handle('terminal-input', terminalBridgeRuntime.sendTerminalInput);
    ipcMain.handle('terminal-execute-managed', terminalBridgeRuntime.executeManagedCommand);
    ipcMain.handle('terminal-approval-decision', terminalBridgeRuntime.resolveManagedApproval);
    ipcMain.handle('terminal-search-history', terminalBridgeRuntime.searchManagedHistory);
    ipcMain.handle('terminal-generate-skill', terminalBridgeRuntime.generateManagedSkill);
    ipcMain.handle('terminal-find-symbol', terminalBridgeRuntime.findManagedSymbol);
    ipcMain.handle('terminal-list-snapshots', terminalBridgeRuntime.listSnapshots);
    ipcMain.handle('terminal-restore-snapshot', terminalBridgeRuntime.restoreSnapshot);
    ipcMain.handle('terminal-clone-session', terminalBridgeRuntime.cloneTerminalSession);
    ipcMain.handle('terminal-resize', terminalBridgeRuntime.resizeTerminalSession);
    ipcMain.handle('terminal-stop', (_event, paneId, killSession) => terminalBridgeRuntime.stopTerminalBridge(paneId, Boolean(killSession)));
    ipcMain.handle('terminal-busy-panes', () => terminalBridgeRuntime.busyTerminalPaneIds());
    ipcMain.handle('window-minimize', () => windowState()?.minimize());
    ipcMain.handle('window-maximize', () => {
        if (windowState()?.isMaximized()) windowState().unmaximize();
        else windowState()?.maximize();
    });
    ipcMain.handle('window-close', (event) => { BrowserWindow.fromWebContents(event.sender)?.close(); return true; });
    ipcMain.handle('window-menu-labels', () => (Menu.getApplicationMenu()?.items ?? []).filter((item) => item.submenu && item.visible !== false).map((item) => item.label));
    const appSubmenu = (label) => Menu.getApplicationMenu()?.items.find((entry) => entry.label === label && entry.submenu)?.submenu ?? null;
    const serializeMenuItems = (items) => items
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.visible !== false)
        .map(({ item, index }) => ({
            index,
            type: item.type === 'separator' ? 'separator' : 'normal',
            label: item.label,
            accelerator: String(item.accelerator ?? item.getDefaultRoleAccelerator?.() ?? ''),
            enabled: item.enabled !== false,
            checked: item.type === 'checkbox' || item.type === 'radio' ? item.checked === true : undefined,
            children: item.submenu ? serializeMenuItems(item.submenu.items) : undefined,
        }));
    ipcMain.handle('window-menu-items', (_event, label) => serializeMenuItems(appSubmenu(label)?.items ?? []));
    ipcMain.handle('window-menu-invoke', (event, label, indexPath) => {
        const path = Array.isArray(indexPath) ? indexPath : [indexPath];
        let item = null;
        let menu = appSubmenu(label);
        for (const index of path) {
            item = menu?.items[index] ?? null;
            menu = item?.submenu ?? null;
        }
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!item || item.submenu || !window || item.enabled === false) return false;
        item.click(undefined, window, window.webContents);
        return true;
    });
    ipcMain.handle('skills-sync', (_event, force) => new Promise((resolve) => {
        const args = ['skill', 'sync', ...(force === true ? ['--force'] : [])];
        execFile(getCliPath(), args, { timeout: 900000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
            const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
            resolve({ ok: !error, output: output || (error ? String(error.message ?? error) : '') });
        });
    }));
    ipcMain.handle('skills-list-documents', (_event, skillsRoot) => listSkillDocuments(skillsRoot));
    ipcMain.handle('commands-list-documents', (_event, commandsRoot) => listCommandDocuments(commandsRoot));
    ipcMain.handle('window-isMaximized', () => windowState()?.isMaximized() ?? false);
    ipcMain.handle('context-menu-action', (event, action, payload) => runContextMenuAction(event.sender, action, payload));
    ipcMain.handle('screenshots-default-directory', () => defaultScreenshotDirectory());
    ipcMain.handle('screenshots-select-directory', async (_event, current) => {
        const selection = await dialog.showOpenDialog({
            title: 'Screenshot Folder',
            defaultPath: typeof current === 'string' && current.trim() ? current : defaultScreenshotDirectory(),
            properties: ['openDirectory', 'createDirectory'],
        });
        return selection.canceled || !selection.filePaths?.[0] ? null : selection.filePaths[0];
    });
    ipcMain.handle('window-set-opacity', (_event, opacity) => setWindowOpacity(opacity));
    ipcMain.handle('vision-save-screenshot', (_event, payload) => saveVisionScreenshot(payload));
    ipcMain.handle('discord-send-message', (_event, payload) => discordSendMessage(payload));
}

module.exports = { registerCoreIpcHandlers };
