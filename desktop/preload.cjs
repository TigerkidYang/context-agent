const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  getConnection: () => ipcRenderer.invoke('unus:get-connection'),
  pickFolder: () => ipcRenderer.invoke('unus:pick-folder'),
  copyText: text => ipcRenderer.invoke('unus:copy-text', text),
  reconnect: () => ipcRenderer.invoke('unus:reconnect'),
});
