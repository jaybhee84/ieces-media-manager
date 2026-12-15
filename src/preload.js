const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electron', {
  pickImages: () => ipcRenderer.invoke('pick-images'),
  pickVideos: () => ipcRenderer.invoke('pick-videos'),
  onVideoProgress: (cb) => {
    const listener = (_, info) => cb(info)
    ipcRenderer.on('video-progress', listener)
    return () => ipcRenderer.removeListener('video-progress', listener)
  },
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onUpdateAvailable: (cb) => {
    ipcRenderer.removeAllListeners('update-available')
    ipcRenderer.on('update-available', cb)
  },
  onUpdateDownloaded: (cb) => {
    ipcRenderer.removeAllListeners('update-downloaded')
    ipcRenderer.on('update-downloaded', cb)
  },
})