// Bridge between the page and the main process. Only these few functions are exposed.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('trainer', {
  getInit: () => ipcRenderer.invoke('init'),
  fetchBeatmap: () => ipcRenderer.invoke('beatmap'),
  setSettings: (patch) => ipcRenderer.send('settings', patch),
  stats: (obj) => ipcRenderer.send('stats', obj),
  onSettings: (cb) => ipcRenderer.on('settings', (_e, s) => cb(s)),
  onToast: (cb) => ipcRenderer.on('toast', (_e, t) => cb(t)),
  onTosu: (cb) => ipcRenderer.on('tosu', (_e, d) => cb(d)),
  allowLiveView: () => ipcRenderer.invoke('tosu:allow'),
  onPp: (cb) => ipcRenderer.on('pp', (_e, d) => cb(d)),
  // analysis page
  anaInit: () => ipcRenderer.invoke('ana:init'),
  listReplays: () => ipcRenderer.invoke('ana:list'),
  loadReplay: (id) => ipcRenderer.invoke('ana:load', id),
  loadMapByMd5: (md5) => ipcRenderer.invoke('ana:map', md5),
  setAnaSettings: (patch) => ipcRenderer.send('ana:settings', patch),
  anaStats: (obj) => ipcRenderer.send('ana:stats', obj),
  getSummaries: () => ipcRenderer.invoke('ana:summaries'),
  putSummaries: (list) => ipcRenderer.send('ana:summaries:put', list),
  getSetInfo: (setId) => ipcRenderer.invoke('ana:setinfo', setId),
  practiceMaps: (req) => ipcRenderer.invoke('ana:practice', req),
  practiceGet: (setId) => ipcRenderer.invoke('ana:practice:get', setId),
  openUrl: (url) => ipcRenderer.invoke('ana:open-url', url),
  repoInfo: () => ipcRenderer.invoke('ana:repo'),
  setPresence: (p) => ipcRenderer.send('ana:presence', p),
  onAnaOpen: (cb) => ipcRenderer.on('ana:open', (_e, d) => cb(d)),
  onAnaNew: (cb) => ipcRenderer.on('ana:new', (_e, d) => cb(d)),
});
