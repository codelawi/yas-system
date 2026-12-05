// What the window may ask the launcher (nothing else of Node or Electron reaches it).
const { contextBridge, ipcRenderer } = require('electron')

const on = (channel) => (callback) => {
  const listener = (_e, data) => callback(data)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('launcher', {
  state: () => ipcRenderer.invoke('state'),
  logs: () => ipcRenderer.invoke('logs'),
  start: (network) => ipcRenderer.invoke('start', network),
  stop: (pin) => ipcRenderer.invoke('stop', pin),
  retry: (part) => ipcRenderer.invoke('retry', part),
  quit: (pin) => ipcRenderer.invoke('quit', pin),
  unlock: (pin) => ipcRenderer.invoke('unlock', pin),
  pinCreate: (pin) => ipcRenderer.invoke('pinCreate', pin),
  pinChange: (current, pin) => ipcRenderer.invoke('pinChange', current, pin),
  setLang: (lang) => ipcRenderer.invoke('lang', lang),
  settings: () => ipcRenderer.invoke('settings'),
  saveSettings: (data, pin) => ipcRenderer.invoke('saveSettings', data, pin),
  testDb: (db) => ipcRenderer.invoke('testDb', db),
  openSystem: () => ipcRenderer.invoke('openSystem'),
  openUrl: (url) => ipcRenderer.invoke('openUrl', url),
  openLogs: () => ipcRenderer.invoke('openLogs'),
  openStation: () => ipcRenderer.invoke('openStation'),
  pickRoot: (pin) => ipcRenderer.invoke('pickRoot', pin),
  networks: () => ipcRenderer.invoke('networks'),
  hotspot: () => ipcRenderer.invoke('hotspot'),
  hotspotSet: (on, pin) => ipcRenderer.invoke('hotspotSet', on, pin),
  deviceCheck: () => ipcRenderer.invoke('deviceCheck'),
  deviceLid: () => ipcRenderer.invoke('deviceLid'),
  updateCheck: () => ipcRenderer.invoke('updateCheck'),
  updateInstall: (pin) => ipcRenderer.invoke('updateInstall', pin),
  setToken: (token, pin) => ipcRenderer.invoke('setToken', token, pin),
  backups: () => ipcRenderer.invoke('backups'),
  backupNow: () => ipcRenderer.invoke('backupNow'),
  restore: (file, pin) => ipcRenderer.invoke('restore', file, pin),
  restoreFile: (pin) => ipcRenderer.invoke('restoreFile', pin),
  openFolder: (folder) => ipcRenderer.invoke('openFolder', folder),
  printers: () => ipcRenderer.invoke('printers'),
  testPrint: (printer) => ipcRenderer.invoke('testPrint', printer),
  setup: (db) => ipcRenderer.invoke('setup', db),
  onState: on('state'),
  onLogs: on('logs'),
  onAsk: on('ask'),
})
