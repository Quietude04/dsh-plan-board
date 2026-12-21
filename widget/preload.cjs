const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('planBoard', {
  readPlan: () => ipcRenderer.invoke('plan:read'),
  action: (action, args) => ipcRenderer.invoke('plan:action', action, args),
  undo: () => ipcRenderer.invoke('plan:undo'),
  onPlan: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('plan:update', listener);
    return () => ipcRenderer.removeListener('plan:update', listener);
  },
  window: {
    state: () => ipcRenderer.invoke('window:state'),
    pin: () => ipcRenderer.invoke('window:pin'),
    cycleTheme: () => ipcRenderer.invoke('window:cycle-theme'),
    appearance: patch => ipcRenderer.invoke('window:appearance', patch),
    preferences: patch => ipcRenderer.invoke('window:preferences', patch),
    openDataFolder: () => ipcRenderer.invoke('window:open-data-folder'),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    close: () => ipcRenderer.invoke('window:close'),
    onChanged: callback => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('window:changed', listener);
      return () => ipcRenderer.removeListener('window:changed', listener);
    },
  },
});
