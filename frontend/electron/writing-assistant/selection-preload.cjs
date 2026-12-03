const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zoraiSelection', {
    init: () => ipcRenderer.invoke('wa-popup-init'),
    check: (text) => ipcRenderer.invoke('wa-popup-check', text),
    rewrite: (text, instruction) => ipcRenderer.invoke('wa-popup-rewrite', text, instruction),
    addToDictionary: (word) => ipcRenderer.invoke('wa-popup-dictionary', word),
    record: (event) => ipcRenderer.invoke('wa-popup-record', event),
    copy: (text) => ipcRenderer.invoke('wa-popup-copy', text),
    replace: (text, closeAfter) => ipcRenderer.invoke('wa-popup-replace', text, closeAfter),
    close: () => ipcRenderer.invoke('wa-popup-close'),
    openSettings: () => ipcRenderer.invoke('wa-popup-open-settings'),
    onCommand: (callback) => {
        const listener = (_event, command) => callback(String(command));
        ipcRenderer.on('wa-popup-command', listener);
        return () => ipcRenderer.removeListener('wa-popup-command', listener);
    },
});
