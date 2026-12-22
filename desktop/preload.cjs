const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  getConnection: () => ipcRenderer.invoke('desktop:get-connection'),
  pickFolder: () => ipcRenderer.invoke('desktop:pick-folder'),
  copyText: text => ipcRenderer.invoke('desktop:copy-text', text),
  reconnect: () => ipcRenderer.invoke('desktop:reconnect'),
});
