// The only bridge between the screens and the main process.
// Each function maps to one narrowly scoped request; no Node APIs are exposed.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  desktop: true,
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  setPat: (pat) => ipcRenderer.invoke('settings:setPat', pat),
  checkAzCli: () => ipcRenderer.invoke('auth:checkAzCli'),
  adoRequest: (req) => ipcRenderer.invoke('ado:request', req),
  notify: (note) => ipcRenderer.invoke('app:notify', note),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  saveFile: (opts) => ipcRenderer.invoke('app:saveFile', opts),
  appInfo: () => ipcRenderer.invoke('app:info'),
  cacheGet: (key) => ipcRenderer.invoke('cache:get', key),
  cacheSet: (key, value) => ipcRenderer.invoke('cache:set', key, value),
  onRefresh: (fn) => ipcRenderer.on('app:refresh', () => fn()),
  onShowAlerts: (fn) => ipcRenderer.on('app:show-alerts', () => fn()),
});
