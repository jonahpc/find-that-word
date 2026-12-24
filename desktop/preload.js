const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ftwSetup', {
  onStatus: (cb) => ipcRenderer.on('setup-status', (_e, data) => cb(data)),
  retry: () => ipcRenderer.invoke('setup-retry'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  copyLogs: () => ipcRenderer.invoke('copy-logs'),
  openLogsFolder: () => ipcRenderer.invoke('open-logs-folder'),
});
