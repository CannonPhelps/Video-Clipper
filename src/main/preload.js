const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (settings) => ipcRenderer.invoke('settings:set', settings),
  chooseFolder: () => ipcRenderer.invoke('settings:chooseFolder'),

  listClips: () => ipcRenderer.invoke('clips:list'),
  getThumbnail: (videoPath, atTime) => ipcRenderer.invoke('clips:getThumbnail', videoPath, atTime),
  getSegments: (videoPath) => ipcRenderer.invoke('clips:getSegments', videoPath),
  renameSegment: (videoPath, index, label) => ipcRenderer.invoke('clips:renameSegment', { videoPath, index, label }),
  setMenu: (videoPath, action, opts) => ipcRenderer.invoke('clips:setMenu', { videoPath, action, ...opts }),
  analyzeClip: (videoPath) => ipcRenderer.invoke('clips:analyze', videoPath),
  stopAnalysis: (videoPath) => ipcRenderer.invoke('clips:stopAnalysis', videoPath),
  onAnalyzeProgress: (cb) => ipcRenderer.on('analyze:progress', (_evt, data) => cb(data)),

  exportClip: (videoPath, start, end, label) => ipcRenderer.invoke('clips:export', { videoPath, start, end, label }),
  revealExport: (exportPath) => ipcRenderer.invoke('clips:revealExport', exportPath),

  translateExisting: () => ipcRenderer.invoke('clips:translateExisting'),
  onTranslateProgress: (cb) => ipcRenderer.on('translate:progress', (_evt, data) => cb(data)),
});
