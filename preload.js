const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getDefaultDownloadDir: () => ipcRenderer.invoke('get-default-download-dir'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  openFolder: (dirPath) => ipcRenderer.invoke('open-folder', dirPath),
  openFile: (filePath) => ipcRenderer.invoke('open-file', filePath),
  getVideoInfo: (url) => ipcRenderer.invoke('get-video-info', url),
  startDownload: (options) => ipcRenderer.invoke('start-download', options),
  cancelDownload: (downloadId) => ipcRenderer.invoke('cancel-download', downloadId),
  
  onDownloadProgress: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('download-progress', listener);
    return () => ipcRenderer.removeListener('download-progress', listener);
  },
  onDownloadSuccess: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('download-success', listener);
    return () => ipcRenderer.removeListener('download-success', listener);
  },
  onDownloadError: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('download-error', listener);
    return () => ipcRenderer.removeListener('download-error', listener);
  }
});
