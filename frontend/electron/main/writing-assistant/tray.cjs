function trayStatusLabel(state) {
    if (!state.enabled) return 'Zorai';
    if (state.paused) return 'Writing Assistant: Paused';
    if (!state.languageToolReachable) return 'Writing Assistant: LanguageTool not reachable';
    return 'Writing Assistant: Checking';
}

const TRAY_ID = /^[\w:.-]{1,80}$/;

function normalizeTrayMenu(menu) {
    const list = (value, labelKey) => (Array.isArray(value) ? value : []).flatMap((entry) => {
        const id = typeof entry?.id === 'string' ? entry.id : '';
        const label = typeof entry?.[labelKey] === 'string' ? entry[labelKey].trim().slice(0, 80) : '';
        return TRAY_ID.test(id) && label ? [{ id, label }] : [];
    }).slice(0, 50);
    return { agents: list(menu?.agents, 'name'), views: list(menu?.views, 'label') };
}

function appMenuItems(state, actions) {
    const agents = state.menu?.agents ?? [];
    const views = state.menu?.views ?? [];
    return [
        {
            label: 'New Thread',
            submenu: [
                { label: 'New Thread', click: () => actions.newThread(null) },
                ...(agents.length ? [{ type: 'separator' }] : []),
                ...agents.map((agent) => ({ label: agent.label, click: () => actions.newThread(agent.id) })),
            ],
        },
        ...(views.length ? [{ label: 'Open', submenu: views.map((view) => ({ label: view.label, click: () => actions.openView(view.id) })) }] : []),
        { label: 'Show Zorai', click: actions.showZorai },
    ];
}

function trayMenuTemplate(state, actions) {
    if (!state.enabled) {
        return [
            ...appMenuItems(state, actions),
            { type: 'separator' },
            { label: 'Quit Zorai', click: actions.quit },
        ];
    }
    return [
        ...appMenuItems(state, actions),
        { type: 'separator' },
        { label: trayStatusLabel(state), enabled: false },
        { label: state.paused ? 'Resume Checking' : 'Pause Checking', click: actions.togglePause },
        { label: 'Check Selected Text', accelerator: state.shortcut || undefined, click: actions.checkSelection },
        { label: 'Writing Assistant Settings…', click: actions.openSettings },
        { label: 'Turn Off Writing Assistant', click: actions.turnOff },
        { type: 'separator' },
        { label: 'Quit Zorai', click: actions.quit },
    ];
}

function createWritingAssistantTray({ Tray, Menu, nativeImage, iconPath, actions }) {
    let tray = null;

    function icon() {
        const image = nativeImage.createFromPath(iconPath);
        return image.isEmpty() ? image : image.resize({ width: 22, height: 22 });
    }

    function refresh(state) {
        if (!tray) tray = new Tray(icon());
        tray.setToolTip(trayStatusLabel(state));
        tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(state, actions)));
    }

    function destroy() {
        if (tray) tray.destroy();
        tray = null;
    }

    return { refresh, destroy };
}

module.exports = { createWritingAssistantTray, normalizeTrayMenu, trayMenuTemplate, trayStatusLabel };
