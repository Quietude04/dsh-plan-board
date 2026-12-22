const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('planBoard', {
  readPlan: () => ipcRenderer.invoke('plan:read'),
  action: (action, args) => ipcRenderer.invoke('plan:action', action, args),
  undo: () => ipcRenderer.invoke('plan:undo'),
  onPlan: callback => subscribe('plan:update', callback),
  timer: {
    get: () => ipcRenderer.invoke('timer:get'),
    start: options => ipcRenderer.invoke('timer:start', options),
    pause: () => ipcRenderer.invoke('timer:pause'),
    resume: () => ipcRenderer.invoke('timer:resume'),
    finish: () => ipcRenderer.invoke('timer:finish'),
    cancel: () => ipcRenderer.invoke('timer:cancel'),
    historyDelete: id => ipcRenderer.invoke('timer:history-delete', id),
    historyClear: () => ipcRenderer.invoke('timer:history-clear'),
    onChanged: callback => subscribe('timer:changed', callback),
    onCompleted: callback => subscribe('timer:completed', callback),
  },
  cache: {
    clear: options => ipcRenderer.invoke('cache:clear', options),
  },
  quotes: {
    get: () => ipcRenderer.invoke('quotes:get'),
    next: reason => ipcRenderer.invoke('quotes:next', reason),
    pick: id => ipcRenderer.invoke('quotes:pick', id),
    favorite: id => ipcRenderer.invoke('quotes:favorite', id),
    setAutoUpdate: enabled => ipcRenderer.invoke('quotes:auto-update', enabled),
    refresh: () => ipcRenderer.invoke('quotes:refresh'),
    addCustom: text => ipcRenderer.invoke('quotes:custom-add', text),
    removeCustom: id => ipcRenderer.invoke('quotes:custom-remove', id),
    onChanged: callback => subscribe('quotes:changed', callback),
  },
  window: {
    state: () => ipcRenderer.invoke('window:state'),
    pin: () => ipcRenderer.invoke('window:pin'),
    cycleTheme: () => ipcRenderer.invoke('window:cycle-theme'),
    appearance: patch => ipcRenderer.invoke('window:appearance', patch),
    preferences: patch => ipcRenderer.invoke('window:preferences', patch),
    setBall: enabled => ipcRenderer.invoke('window:set-ball', { enabled: Boolean(enabled) }),
    ballToggle: () => ipcRenderer.invoke('window:ball-toggle'),
    ballDrag: phase => ipcRenderer.invoke('window:ball-drag', phase),
    openDataFolder: () => ipcRenderer.invoke('window:open-data-folder'),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    close: () => ipcRenderer.invoke('window:close'),
    onChanged: callback => subscribe('window:changed', callback),
  },
});
