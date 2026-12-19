(function () {
    if (window.zoraiSelection) return;
    const pending = new Map();
    const commandListeners = new Set();
    let port = null;
    let seq = 0;
    let resolvePort;
    const ready = new Promise((resolve) => { resolvePort = resolve; });

    window.addEventListener('message', (event) => {
        if (port || event.source !== window.parent || event.data?.type !== 'zorai-panel-port' || !event.ports?.[0]) return;
        port = event.ports[0];
        port.onmessage = ({ data }) => {
            if (!data) return;
            if (data.type === 'command') {
                for (const listener of commandListeners) listener(String(data.command));
                return;
            }
            const entry = pending.get(data.id);
            if (!entry) return;
            pending.delete(data.id);
            if (data.ok) entry.resolve(data.result);
            else entry.reject(new Error(data.error || 'Request failed'));
        };
        resolvePort(port);
    });

    function call(method, ...args) {
        return ready.then((channel) => new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            channel.postMessage({ id, method, args });
        }));
    }

    window.zoraiSelection = {
        init: () => call('init'),
        check: (text) => call('check', text),
        rewrite: (text, instruction) => call('rewrite', text, instruction),
        addToDictionary: (word) => call('addToDictionary', word),
        record: (event) => call('record', event),
        copy: (text) => navigator.clipboard.writeText(String(text ?? '')).then(() => true),
        replace: (text, closeAfter) => call('replace', text, closeAfter),
        close: () => call('close'),
        openSettings: () => call('openSettings'),
        onCommand: (callback) => {
            commandListeners.add(callback);
            return () => commandListeners.delete(callback);
        },
    };
})();
