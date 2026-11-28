const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (ch) => (cb) => { const f = (_e, d) => cb(d); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };

contextBridge.exposeInMainWorld('msync', {
  state: () => ipcRenderer.invoke('state'),
  info: () => ipcRenderer.invoke('info'),
  onState: on('state'),
  onToast: on('toast'),
  onPaired: on('paired'),
  onUpdate: on('update'),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  addPaths: (p) => ipcRenderer.invoke('add-paths', p),
  pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  addText: (t) => ipcRenderer.invoke('add-text', t),
  paste: () => ipcRenderer.invoke('paste'),
  remove: (id) => ipcRenderer.invoke('remove', id),
  clear: (dir) => ipcRenderer.invoke('clear', dir),
  take: (id) => ipcRenderer.invoke('take', id),
  takeAll: () => ipcRenderer.invoke('take-all'),
  openSaveDir: () => ipcRenderer.invoke('open-save-dir'),
  showFile: (p) => ipcRenderer.invoke('show-file', p),
  pickSaveDir: () => ipcRenderer.invoke('pick-save-dir'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSetting: (k, v) => ipcRenderer.invoke('set-setting', k, v),
  pairStart: () => ipcRenderer.invoke('pair-start'),
  pairStop: () => ipcRenderer.invoke('pair-stop'),
  unpair: (id) => ipcRenderer.invoke('unpair', id),
  whatsnew: () => ipcRenderer.invoke('whatsnew'),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  updateState: () => ipcRenderer.invoke('update-state')
});

window.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('electron'));
