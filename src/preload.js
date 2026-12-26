const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
	init: () => ipcRenderer.invoke('init'),
	tool: (engine, browse) => ipcRenderer.invoke('tool', engine, browse),
	folder: file => ipcRenderer.invoke('folder', file ? webUtils.getPathForFile(file) : null),
	refresh: () => ipcRenderer.invoke('folder', null, true),
	merge: selection => ipcRenderer.invoke('merge', selection),
	cancel: () => ipcRenderer.invoke('cancel'),
	openOutput: () => ipcRenderer.invoke('open-output'),
	onScan: callback => { ipcRenderer.on('scan-progress', (_, data) => callback(data)); },
	onProgress: callback => { ipcRenderer.on('progress', (_, data) => callback(data)); }
});
