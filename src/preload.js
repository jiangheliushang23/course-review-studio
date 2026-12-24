const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('courseReview', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  saveProfile: (input) => ipcRenderer.invoke('profiles:save', input),
  deleteProfile: (id) => ipcRenderer.invoke('profiles:delete', id),
  listModels: (input) => ipcRenderer.invoke('models:list', input),
  pickSources: () => ipcRenderer.invoke('dialog:pickSources'),
  pickFolder: (title) => ipcRenderer.invoke('dialog:pickFolder', title),
  loadState: (outputDir) => ipcRenderer.invoke('project:loadState', outputDir),
  defaults: (source) => ipcRenderer.invoke('project:defaults', source),
  stop: () => ipcRenderer.invoke('pipeline:stop'),
  runAll: (input) => ipcRenderer.invoke('pipeline:runAll', input),
  runStage: (input) => ipcRenderer.invoke('pipeline:runStage', input),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  exportTablet: (sourcePath) => ipcRenderer.invoke('html:exportTablet', sourcePath),
  getDroppedPaths: (files) => [...files].map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  onProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('pipeline:progress', listener);
    return () => ipcRenderer.removeListener('pipeline:progress', listener);
  },
});
